import {
  MAX_FRAME_BYTES,
  RuntimeMethods,
  type Event,
  type EventPayload,
  type RpcError,
  type RuntimeMethod,
  type RuntimeParams,
  type RuntimeResult,
  type Session,
} from "@agent-studio/contracts";
import { DomainError, isDomainError } from "../domain/errors.js";
import * as domain from "../domain/session.js";
import type { RunOutcome, RunPin } from "../domain/session.js";
import type { AppendMeta, Clock, EventListener, IdGenerator, ModelProvider, TxContext, UnitOfWork } from "../ports/index.js";

/**
 * Responses must fit one frame (MAX_FRAME_BYTES = 64 KiB). List-type results are truncated to this
 * serialized budget; callers page with events.replay(afterSeq = last seq received).
 */
export const RESPONSE_BUDGET_BYTES = 56 * 1024;
/** Deltas longer than this (UTF-16 code units) are split into several text_delta events. */
export const MAX_DELTA_CHARS = 4096;

export type LogFn = (level: "debug" | "info" | "warn" | "error", message: string) => void;

export interface RuntimeServiceDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly model: ModelProvider;
  readonly log?: LogFn;
}

interface ActiveRun {
  readonly pin: RunPin;
  readonly controller: AbortController;
  done: Promise<void>;
}

type Emit = (sessionId: string, payload: EventPayload, meta: AppendMeta) => Event;

export function toRpcError(e: unknown): RpcError {
  if (isDomainError(e)) return { code: e.code, message: e.message.slice(0, 4096) };
  return { code: "INTERNAL", message: "internal error" };
}

function splitDelta(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + MAX_DELTA_CHARS);
    // Do not split a UTF-16 surrogate pair.
    if (end < text.length) {
      const c = text.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end -= 1;
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

const utf8 = new TextEncoder();

/**
 * Truncates a list result to the response budget. The first item is ALWAYS included: every stored event is
 * guaranteed (assertEventFitsOneFrame) to fit a single-item response frame, so paging always makes forward
 * progress and an empty page means "no more data" (review R-02).
 */
function fitBudget<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  let bytes = 2;
  for (const item of items) {
    bytes += utf8.encode(JSON.stringify(item)).byteLength + 1;
    if (bytes > RESPONSE_BUDGET_BYTES && out.length > 0) break;
    out.push(item);
  }
  return out;
}

class EventFrameError extends DomainError {
  constructor(bytes: number) {
    super("INVALID_MESSAGE", `content too large to store: event would need ${bytes} bytes (frame limit ${MAX_FRAME_BYTES})`);
  }
}

/**
 * Invariant checked inside the write transaction before commit: an event must be deliverable both as an
 * `event.appended` notification and as a single-item `events.replay` response within one frame. Otherwise
 * the transaction is rolled back with INVALID_MESSAGE, so unrepresentable input is never committed.
 */
export function assertEventFitsOneFrame(event: Event): void {
  const asNotification = { type: "notification", method: "event.appended", params: { event } };
  const asReplay = { type: "response", id: Number.MAX_SAFE_INTEGER, result: [event] };
  const bytes = Math.max(utf8.encode(JSON.stringify(asNotification)).byteLength, utf8.encode(JSON.stringify(asReplay)).byteLength);
  if (bytes > MAX_FRAME_BYTES) {
    throw new EventFrameError(bytes);
  }
}

/**
 * Application service: implements every RuntimeMethods method. All state changes and their events
 * are written in ONE transaction; listeners are notified only after the commit returns.
 */
export class RuntimeService {
  private readonly listeners = new Set<EventListener>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly log: LogFn;
  private disposed = false;

  constructor(private readonly deps: RuntimeServiceDeps) {
    this.log = deps.log ?? (() => {});
  }

  /** Subscribe to committed events. Returns an unsubscribe function. */
  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Validates params against the frozen contract, dispatches, validates the result. Throws DomainError. */
  async handle(method: string, params: unknown): Promise<unknown> {
    if (!Object.hasOwn(RuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", `unknown method: ${method.slice(0, 64)}`);
    const m = method as RuntimeMethod;
    const spec = RuntimeMethods[m];
    const parsed = spec.params.safeParse(params);
    if (!parsed.success) {
      const msg = parsed.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
        .join("; ");
      throw new DomainError("INVALID_MESSAGE", `invalid params for ${m}: ${msg}`.slice(0, 4096));
    }
    const result = await this.dispatch(m, parsed.data);
    const checked = spec.result.safeParse(result);
    if (!checked.success) {
      this.log("error", `result of ${m} failed contract validation`);
      throw new DomainError("INTERNAL", `result of ${m} failed contract validation`);
    }
    return checked.data;
  }

  private dispatch(m: RuntimeMethod, p: unknown): Promise<unknown> | unknown {
    switch (m) {
      case "session.create":
        return this.createSession(p as RuntimeParams<"session.create">);
      case "session.get":
        return this.getSession((p as RuntimeParams<"session.get">).sessionId);
      case "session.list":
        return this.listSessions((p as RuntimeParams<"session.list">).workspaceId);
      case "session.setMode": {
        const q = p as RuntimeParams<"session.setMode">;
        return this.mutateSession(q.sessionId, (s) => domain.setMode(s, q.mode, q.expectedPolicyVersion));
      }
      case "session.setPolicy": {
        const q = p as RuntimeParams<"session.setPolicy">;
        return this.mutateSession(q.sessionId, (s) => domain.setPolicy(s, q.policy, q.expectedPolicyVersion));
      }
      case "chat.send":
        return this.chatSend(p as RuntimeParams<"chat.send">);
      case "chat.cancel":
        return this.chatCancel(p as RuntimeParams<"chat.cancel">);
      case "events.replay":
        return this.replay(p as RuntimeParams<"events.replay">);
    }
  }

  // ---- commands ----

  createSession(p: RuntimeParams<"session.create">): RuntimeResult<"session.create"> {
    const id = this.deps.ids.uuid();
    const d = domain.createSession({ id, workspaceId: p.workspaceId, mode: p.mode, policy: p.policy, createdAt: this.deps.clock.nowIso() });
    return this.commit((tx, emit) => {
      tx.sessions.insert(d.session);
      const traceId = this.deps.ids.uuid();
      for (const ev of d.events) emit(id, ev, { traceId });
      return d.session;
    });
  }

  getSession(sessionId: string): Session {
    return this.deps.uow.read((tx) => this.load(tx, sessionId));
  }

  listSessions(workspaceId: string): Session[] {
    return fitBudget(this.deps.uow.read((tx) => tx.sessions.listByWorkspace(workspaceId, 1000)));
  }

  private mutateSession(sessionId: string, decide: (s: Session) => domain.Decision): Session {
    return this.commit((tx, emit) => {
      const d = decide(this.load(tx, sessionId));
      if (d.events.length === 0) return d.session;
      tx.sessions.update(d.session);
      const traceId = this.deps.ids.uuid();
      for (const ev of d.events) emit(sessionId, ev, { traceId });
      return d.session;
    });
  }

  chatSend(p: RuntimeParams<"chat.send">): RuntimeResult<"chat.send"> {
    if (this.disposed) throw new DomainError("INVALID_TRANSITION", "runtime is shutting down");
    const runId = this.deps.ids.uuid();
    const traceId = this.deps.ids.uuid();
    const { pin, startedId } = this.commit((tx, emit) => {
      const d = domain.startRun(this.load(tx, p.sessionId), {
        runId,
        text: p.text,
        providerId: this.deps.model.providerId,
        modelId: this.deps.model.modelId,
      });
      tx.sessions.update(d.session);
      let parent: string | undefined;
      let started = "";
      for (const ev of d.events) {
        const e = emit(p.sessionId, ev, parent === undefined ? { traceId } : { traceId, parentEventId: parent });
        parent = e.id;
        if (ev.kind === "model.stream_started") started = e.id;
      }
      return { pin: d.run, startedId: started };
    });
    const controller = new AbortController();
    const run: ActiveRun = { pin, controller, done: Promise.resolve() };
    this.runs.set(runId, run);
    run.done = this.drive(pin, p.text, traceId, startedId, controller.signal).finally(() => this.runs.delete(runId));
    return { runId };
  }

  chatCancel(p: RuntimeParams<"chat.cancel">): RuntimeResult<"chat.cancel"> {
    this.getSession(p.sessionId); // NOT_FOUND if absent
    const run = this.runs.get(p.runId);
    if (!run || run.pin.sessionId !== p.sessionId || run.controller.signal.aborted) return { cancelled: false };
    run.controller.abort();
    return { cancelled: true };
  }

  replay(p: RuntimeParams<"events.replay">): Event[] {
    return this.deps.uow.read((tx) => {
      this.load(tx, p.sessionId);
      return fitBudget(tx.events.replay(p.sessionId, p.afterSeq, p.limit));
    });
  }

  /** Resolves when the run's terminal event has been committed (or immediately if unknown). */
  async settled(runId: string): Promise<void> {
    await this.runs.get(runId)?.done;
  }

  get activeRunCount(): number {
    return this.runs.size;
  }

  /**
   * Restart reconstruction: runs that were active when the previous process died are NOT resumed or
   * replayed; they are closed with model.stream_failed and the session returns to `active`.
   */
  recover(): number {
    const stuck = this.deps.uow.read((tx) => tx.sessions.listByStatus("running"));
    let recovered = 0;
    for (const s of stuck) {
      this.commit((tx, emit) => {
        const cur = this.load(tx, s.id);
        if (cur.status !== "running") return;
        const runId = this.findOpenRun(tx, s.id);
        const traceId = this.deps.ids.uuid();
        if (runId) {
          const d = domain.endRun(cur, runId, { kind: "failed", code: "INTERNAL", message: "run interrupted by runtime restart; not resumed" });
          tx.sessions.update(d.session);
          for (const ev of d.events) emit(s.id, ev, { traceId });
        } else {
          tx.sessions.update({ ...cur, status: "active" });
          emit(s.id, { kind: "log", level: "warn", message: "session was running without an open run; reset to active" }, { traceId });
        }
        recovered++;
      });
    }
    return recovered;
  }

  /** Aborts active runs and waits until their terminal events are committed. */
  async dispose(): Promise<void> {
    this.disposed = true;
    const runs = [...this.runs.values()];
    for (const r of runs) r.controller.abort();
    await Promise.allSettled(runs.map((r) => r.done));
    this.listeners.clear();
  }

  // ---- internals ----

  private async drive(pin: RunPin, text: string, traceId: string, startedId: string, signal: AbortSignal): Promise<void> {
    let index = 0;
    let chars = 0;
    let outcome: RunOutcome;
    try {
      for await (const delta of this.deps.model.stream({ text, mode: pin.mode, policyVersion: pin.policyVersion }, signal)) {
        if (signal.aborted) throw new DomainError("CANCELLED", "cancelled");
        for (const part of splitDelta(delta)) {
          this.commit((_tx, emit) =>
            emit(pin.sessionId, { kind: "model.text_delta", runId: pin.runId, index: index++, text: part }, { traceId, parentEventId: startedId }),
          );
          chars += part.length;
        }
      }
      outcome = signal.aborted ? { kind: "cancelled" } : { kind: "finished", outputChars: chars };
    } catch (e) {
      if (signal.aborted || (isDomainError(e) && e.code === "CANCELLED")) {
        outcome = { kind: "cancelled" };
      } else {
        if (isDomainError(e)) {
          outcome = { kind: "failed", code: e.code, message: e.message };
        } else {
          this.log("error", `run ${pin.runId} failed: ${e instanceof Error ? e.message : String(e)}`);
          outcome = { kind: "failed", code: "PROVIDER_UNAVAILABLE", message: "model stream failed" };
        }
      }
    }
    const finish = (finalOutcome: RunOutcome) =>
      this.commit((tx, emit) => {
        const d = domain.endRun(this.load(tx, pin.sessionId), pin.runId, finalOutcome);
        tx.sessions.update(d.session);
        for (const ev of d.events) emit(pin.sessionId, ev, { traceId, parentEventId: startedId });
      });
    try {
      try {
        finish(outcome);
      } catch (e) {
        if (!(e instanceof EventFrameError) || outcome.kind !== "failed") throw e;
        // The frame guard rolled back the terminal transaction. Keep the provider's error code.
        finish({ ...outcome, message: "model error details exceed frame size cap" });
      }
    } catch (e) {
      this.log("error", `could not record end of run ${pin.runId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private findOpenRun(tx: TxContext, sessionId: string): string | undefined {
    const started: string[] = [];
    const ended = new Set<string>();
    let after = 0;
    for (;;) {
      const page = tx.events.replay(sessionId, after, 1000);
      for (const e of page) {
        const k = e.payload.kind;
        if (k === "model.stream_started") started.push(e.payload.runId);
        else if (k === "model.stream_finished" || k === "model.stream_cancelled" || k === "model.stream_failed") ended.add(e.payload.runId);
      }
      if (page.length < 1000) break;
      after = page[page.length - 1]?.seq ?? after;
    }
    return started.filter((r) => !ended.has(r)).pop();
  }

  private load(tx: TxContext, sessionId: string): Session {
    const s = tx.sessions.get(sessionId);
    if (!s) throw new DomainError("NOT_FOUND", `session ${sessionId} not found`);
    return s;
  }

  /** One transaction; events appended through `emit` are published only after COMMIT, in seq order. */
  private commit<T>(fn: (tx: TxContext, emit: Emit) => T): T {
    const appended: Event[] = [];
    const result = this.deps.uow.write((tx) =>
      fn(tx, (sessionId, payload, meta) => {
        const e = tx.events.append(sessionId, payload, meta);
        assertEventFitsOneFrame(e);
        appended.push(e);
        return e;
      }),
    );
    for (const e of appended) {
      for (const l of this.listeners) {
        try {
          l(e);
        } catch (err) {
          this.log("warn", `event listener threw: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    return result;
  }
}
