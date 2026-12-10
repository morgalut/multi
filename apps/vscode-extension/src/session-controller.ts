/**
 * Session controller (pure: no vscode import). Owns the extension's view of ONE session:
 * resume-or-create on start, full event replay (paged by last seq), live event.appended notifications
 * deduplicated by seq, and gap repair by replay. The runtime remains the single writer; this class
 * only issues typed requests.
 */
import type { Event, ExecutionPolicy, Mode, RuntimeMethod, RuntimeParams, RuntimeResult, Session } from "@agent-studio/contracts";
import { RpcRequestError, type RuntimeNotification } from "./rpc-client.js";
import type { TranscriptEntry, ViewState } from "./webview/messages.js";

/** Subset of RpcClient used here (injected; tests use a fake). */
export interface RuntimeRpc {
  request<M extends RuntimeMethod>(method: M, params: RuntimeParams<M>): Promise<RuntimeResult<M>>;
  onNotification(listener: (n: RuntimeNotification) => void): () => void;
}

export const REPLAY_PAGE_LIMIT = 1000;
export const DEFAULT_MODE: Mode = "PLAN";
export const DEFAULT_POLICY: ExecutionPolicy = "MANUAL";

export type EventSource = "replay" | "live";

export interface SessionControllerOptions {
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /** Called once per newly applied (deduplicated) event, in seq order. */
  readonly onEvent?: (event: Event, source: EventSource) => void;
}

export interface ActiveRun {
  readonly runId: string;
  readonly mode: Mode;
  readonly policyVersion: number;
}

/** Picks the session to resume: the most recently created one that is not closed. */
/**
 * session.list returns resumable (non-closed) sessions first, newest first, with timestamp ties broken by
 * insertion order (review R-04). The client therefore takes the first non-closed entry and must NOT re-sort:
 * createdAt has millisecond resolution and session ids are random, so a client-side tie-break is wrong.
 */
export function pickLatestSession(sessions: readonly Session[]): Session | undefined {
  return sessions.find((s) => s.status !== "closed");
}

/** Applies one event to a session snapshot (mode/policy/status), mirroring the runtime's domain. */
export function applyEventToSession(session: Session, event: Event): Session {
  const p = event.payload;
  switch (p.kind) {
    case "session.created":
      return p.session;
    case "session.mode_changed":
      return p.policyVersion >= session.policyVersion ? { ...session, mode: p.to, policyVersion: p.policyVersion } : session;
    case "session.policy_changed":
      return p.policyVersion >= session.policyVersion ? { ...session, policy: p.to, policyVersion: p.policyVersion } : session;
    case "model.stream_started":
      return { ...session, status: "running" };
    case "model.stream_finished":
    case "model.stream_cancelled":
    case "model.stream_failed":
      return session.status === "running" ? { ...session, status: "active" } : session;
    default:
      return session;
  }
}

/** The run that has started but not ended, if any. */
export function findActiveRun(events: readonly Event[]): ActiveRun | null {
  const open = new Map<string, ActiveRun>();
  for (const e of events) {
    const p = e.payload;
    if (p.kind === "model.stream_started") open.set(p.runId, { runId: p.runId, mode: p.mode, policyVersion: p.policyVersion });
    else if (p.kind === "model.stream_finished" || p.kind === "model.stream_cancelled" || p.kind === "model.stream_failed") open.delete(p.runId);
  }
  let last: ActiveRun | null = null;
  for (const r of open.values()) last = r;
  return last;
}

/** Builds the chat transcript from committed events. Text is data; the view renders it as text only. */
export function buildTranscript(events: readonly Event[]): TranscriptEntry[] {
  const out: TranscriptEntry[] = [];
  const assistant = new Map<string, Extract<TranscriptEntry, { kind: "assistant" }>>();
  for (const e of events) {
    const p = e.payload;
    switch (p.kind) {
      case "chat.user_message":
        out.push({ kind: "user", key: `u-${p.runId}`, text: p.text });
        break;
      case "model.stream_started": {
        const entry: Extract<TranscriptEntry, { kind: "assistant" }> = { kind: "assistant", key: `a-${p.runId}`, mode: p.mode, policyVersion: p.policyVersion, text: "", state: "streaming" };
        assistant.set(p.runId, entry);
        out.push(entry);
        break;
      }
      case "model.text_delta": {
        const a = assistant.get(p.runId);
        if (a) a.text += p.text;
        break;
      }
      case "model.stream_finished": {
        const a = assistant.get(p.runId);
        if (a) a.state = "finished";
        break;
      }
      case "model.stream_cancelled": {
        const a = assistant.get(p.runId);
        if (a) a.state = "cancelled";
        break;
      }
      case "model.stream_failed": {
        const a = assistant.get(p.runId);
        if (a) {
          a.state = "failed";
          a.error = `${p.code}: ${p.message}`.slice(0, 4096);
        }
        break;
      }
      case "session.mode_changed":
        out.push({ kind: "notice", key: `n-${e.seq}`, text: `Mode ${p.from} → ${p.to} (policy v${p.policyVersion})` });
        break;
      case "session.policy_changed":
        out.push({ kind: "notice", key: `n-${e.seq}`, text: `Policy ${p.from} → ${p.to} (policy v${p.policyVersion})` });
        break;
      default:
        break;
    }
  }
  return out;
}

export class SessionController {
  private current: Session | null = null;
  private readonly applied: Event[] = [];
  private lastSeq = 0;
  private replaying: Promise<void> = Promise.resolve();
  private gapReplayQueued = false;
  private readonly changeListeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly log: NonNullable<SessionControllerOptions["log"]>;
  private disposed = false;

  constructor(
    private readonly rpc: RuntimeRpc,
    private readonly workspaceId: string,
    private readonly opts: SessionControllerOptions = {},
  ) {
    this.log = opts.log ?? (() => {});
    this.unsubscribe = rpc.onNotification((n) => this.onNotification(n));
  }

  get session(): Session | null {
    return this.current;
  }

  get events(): readonly Event[] {
    return this.applied;
  }

  get activeRun(): ActiveRun | null {
    return findActiveRun(this.applied);
  }

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Resume the latest open session of this workspace, or create one; then restore its events. */
  async start(): Promise<Session> {
    const sessions = await this.rpc.request("session.list", { workspaceId: this.workspaceId });
    const latest = pickLatestSession(sessions);
    const session = latest ?? (await this.rpc.request("session.create", { workspaceId: this.workspaceId, mode: DEFAULT_MODE, policy: DEFAULT_POLICY }));
    this.log("info", latest ? `resuming session ${session.id}` : `created session ${session.id}`);
    await this.switchTo(session);
    return session;
  }

  /** Create a fresh session for this workspace and switch to it. Refused while a run is active. */
  async newSession(): Promise<Session> {
    if (this.activeRun) throw new RpcRequestError("remote", "INVALID_TRANSITION", "cancel the active run before starting a new session", "session.create");
    const mode = this.current?.mode ?? DEFAULT_MODE;
    const policy = this.current?.policy ?? DEFAULT_POLICY;
    const session = await this.rpc.request("session.create", { workspaceId: this.workspaceId, mode, policy });
    await this.switchTo(session);
    return session;
  }

  async setMode(mode: Mode): Promise<Session> {
    return this.mutate((s) => (s.mode === mode ? null : this.rpc.request("session.setMode", { sessionId: s.id, mode, expectedPolicyVersion: s.policyVersion })));
  }

  async setPolicy(policy: ExecutionPolicy): Promise<Session> {
    return this.mutate((s) => (s.policy === policy ? null : this.rpc.request("session.setPolicy", { sessionId: s.id, policy, expectedPolicyVersion: s.policyVersion })));
  }

  async togglePolicy(): Promise<Session> {
    const s = this.require();
    return this.setPolicy(s.policy === "MANUAL" ? "AUTO" : "MANUAL");
  }

  async send(text: string): Promise<{ runId: string }> {
    const s = this.require();
    return this.rpc.request("chat.send", { sessionId: s.id, text });
  }

  async cancel(): Promise<boolean> {
    const s = this.require();
    const run = this.activeRun;
    if (!run) return false;
    const r = await this.rpc.request("chat.cancel", { sessionId: s.id, runId: run.runId });
    return r.cancelled;
  }

  /** Fetch every committed event after the last applied seq (paged; pages are size-capped by the runtime). */
  replay(): Promise<void> {
    const next = this.replaying.then(() => this.replayNow());
    this.replaying = next.catch(() => {});
    return next;
  }

  viewState(base: Pick<ViewState, "runtime" | "modelLabel">): ViewState {
    const s = this.current;
    return {
      runtime: base.runtime,
      modelLabel: base.modelLabel,
      session: s ? { id: s.id, mode: s.mode, policy: s.policy, policyVersion: s.policyVersion, status: s.status } : null,
      transcript: buildTranscript(this.applied),
      activeRun: this.activeRun,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.changeListeners.clear();
  }

  // ---- internals ----

  private require(): Session {
    if (!this.current) throw new RpcRequestError("closed", "NOT_FOUND", "no active session", "session.get");
    return this.current;
  }

  private async mutate(call: (s: Session) => Promise<Session> | null): Promise<Session> {
    for (let attempt = 0; ; attempt++) {
      const s = this.require();
      const pending = call(s);
      if (!pending) return s;
      try {
        const updated = await pending;
        this.setSession(updated);
        return updated;
      } catch (e) {
        // Optimistic concurrency: refresh once on CONFLICT, then retry against the new version.
        if (attempt === 0 && e instanceof RpcRequestError && e.kind === "remote" && e.code === "CONFLICT") {
          this.setSession(await this.rpc.request("session.get", { sessionId: s.id }));
          continue;
        }
        throw e;
      }
    }
  }

  private async switchTo(session: Session): Promise<void> {
    this.current = session;
    this.applied.length = 0;
    this.lastSeq = 0;
    this.emitChange();
    await this.replay();
  }

  private setSession(s: Session): void {
    if (!this.current || s.id !== this.current.id) return;
    // Never move backwards: a notification may already have advanced the snapshot.
    if (s.policyVersion < this.current.policyVersion) return;
    this.current = s;
    this.emitChange();
  }

  private async replayNow(): Promise<void> {
    this.gapReplayQueued = false;
    for (;;) {
      if (this.disposed) return;
      const s = this.current;
      if (!s) return;
      const afterSeq = this.lastSeq;
      const page = await this.rpc.request("events.replay", { sessionId: s.id, afterSeq, limit: REPLAY_PAGE_LIMIT });
      if (this.current?.id !== s.id) return; // switched session meanwhile
      let progressed = false;
      for (const e of page) if (this.apply(e, "replay")) progressed = true;
      if (page.length === 0 || !progressed) return;
    }
  }

  /** Applies an event if it is the next seq of the current session. Returns true if applied. */
  private apply(event: Event, source: EventSource): boolean {
    const s = this.current;
    if (!s || event.sessionId !== s.id) return false;
    if (event.seq <= this.lastSeq) return false; // duplicate
    if (event.seq !== this.lastSeq + 1) return false; // gap: caller repairs by replay
    this.applied.push(event);
    this.lastSeq = event.seq;
    this.current = applyEventToSession(s, event);
    this.opts.onEvent?.(event, source);
    this.emitChange();
    return true;
  }

  private onNotification(n: RuntimeNotification): void {
    if (this.disposed || n.method !== "event.appended") return;
    const e = n.event;
    if (!this.current || e.sessionId !== this.current.id) return;
    if (e.seq <= this.lastSeq) return;
    if (e.seq === this.lastSeq + 1) {
      this.apply(e, "live");
      return;
    }
    if (this.gapReplayQueued) return; // a queued replay will fetch it
    this.gapReplayQueued = true;
    this.log("warn", `event gap: have seq ${this.lastSeq}, got ${e.seq}; replaying`);
    this.replay().catch((err: unknown) => this.log("error", `gap replay failed: ${err instanceof Error ? err.message : String(err)}`));
  }

  private emitChange(): void {
    for (const l of [...this.changeListeners]) {
      try {
        l();
      } catch (e) {
        this.log("warn", `change listener threw: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
}
