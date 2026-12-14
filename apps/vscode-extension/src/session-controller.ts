import { contextNotice } from "./context/format.js";
import { updateActivity } from "./activity.js";
/**
 * Session controller (pure: no vscode import). Owns the extension's view of ONE session:
 * resume-or-create on start, full event replay (paged by last seq), live event.appended notifications
 * deduplicated by seq, and gap repair by replay. The runtime remains the single writer; this class
 * only issues typed requests.
 */
import type { Event, ExecutionPolicy, Mode, ModelBinding, ModelParams, ModelRef, ModelResult, ModelRuntimeMethod, RuntimeMethod, RuntimeParams, RuntimeResult, Session } from "@agent-studio/contracts";
import { RpcRequestError, type RuntimeNotification } from "./rpc-client.js";
import type { ActivityItem, TranscriptEntry, ViewState } from "./webview/messages.js";
import {setTimeout as yieldReplay} from "node:timers/promises";
import {performance} from "node:perf_hooks";

/** Subset of RpcClient used here (injected; tests use a fake). */
export interface RuntimeRpc {
  request<M extends RuntimeMethod>(method: M, params: RuntimeParams<M>): Promise<RuntimeResult<M>>;
  onNotification(listener: (n: RuntimeNotification) => void): () => void;
}

/** Model gateway requests (protocol v3). Absent when the worker negotiated v1/v2. */
export interface ModelRpc {
  request<M extends ModelRuntimeMethod>(method: M, params: ModelParams<M>): Promise<ModelResult<M>>;
}

export const REPLAY_PAGE_LIMIT = 1000;
export const REPLAY_MAX_PAGES=1024,REPLAY_MAX_BYTES=64*1024*1024,REPLAY_TIMEOUT_MS=30000,REPLAY_BATCH_PAGES=16;
export class SessionReplayBudgetError extends RpcRequestError {
  constructor(readonly afterSeq:number){super("timeout","UNKNOWN_OUTCOME",`Saved replay budget exhausted at committed sequence ${afterSeq}; explicit replay resumes from this cursor.`,"events.replay");}
}
export const TRANSCRIPT_EVENT_LIMIT = 512;
export const TRANSCRIPT_EVENT_BYTES = 1024 * 1024;
export const TRANSCRIPT_DISPLAY_CHARS = 256_000;
export const DEFAULT_MODE: Mode = "PLAN";
export const DEFAULT_POLICY: ExecutionPolicy = "MANUAL";

export type EventSource = "replay" | "live";

export interface SessionControllerOptions {
  /** Registered-secret redaction for metadata before any display truncation. */
  readonly redact?: (text: string) => string;
  /** May lower fixed production limits for constrained callers/tests; never raises them. */
  readonly replayBudget?:{readonly maxPages?:number;readonly maxBytes?:number;readonly timeoutMs?:number;readonly batchPages?:number};
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
  /** Called once per newly applied (deduplicated) event, in seq order. */
  readonly onEvent?: (event: Event, source: EventSource) => void;
  /** Present only when protocol v3 was negotiated: enables session.getModel / session.setModel. */
  readonly models?: ModelRpc;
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
  type Assistant = Extract<TranscriptEntry, { kind: "assistant" }>;
  type RunExtras = Partial<Pick<Assistant, "model" | "billing" | "usedFallback" | "usage" | "finishReason">>;
  const assistant = new Map<string, Assistant>();
  // Stage 03 run facts may be committed before model.stream_started; they are merged when the entry appears.
  const early = new Map<string, RunExtras>();
  const extend = (runId: string, extras: RunExtras) => {
    const a = assistant.get(runId);
    if (a) Object.assign(a, extras);
    else early.set(runId, { ...early.get(runId), ...extras });
  };
  for (const e of events) {
    const p = e.payload;
    const notice = contextNotice(p);
    if (notice !== undefined) { out.push({ kind: "notice", key: `n-${e.seq}`, text: notice }); continue; }
    switch (p.kind) {
      case "chat.user_message":
        out.push({ kind: "user", key: `u-${p.runId}`, text: p.text });
        break;
      case "model.stream_started": {
        const entry: Assistant = { kind: "assistant", key: `a-${p.runId}`, mode: p.mode, policyVersion: p.policyVersion, text: "", state: "streaming", ...early.get(p.runId) };
        early.delete(p.runId);
        assistant.set(p.runId, entry);
        out.push(entry);
        break;
      }
      case "model.run_bound": {
        const b = p.binding;
        extend(p.runId, { model: `${b.modelId} (${b.providerKind})`, billing: b.billing, usedFallback: p.usedFallback });
        if (p.usedFallback) {
          out.push({ kind: "notice", key: `n-${e.seq}`, text: `Fallback used: this run used your configured fallback ${b.modelId} (${b.providerKind}, ${b.billing}, ${b.dataPolicy})${p.fallbackReason ? ` because the primary model failed with ${p.fallbackReason}` : ""}.` });
        }
        break;
      }
      case "model.usage":
        extend(p.runId, { usage: p.usage });
        break;
      case "model.finish_reason":
        extend(p.runId, { finishReason: p.reason });
        break;
      case "model.retry":
        out.push({ kind: "notice", key: `n-${e.seq}`, text: `Retrying (attempt ${p.attempt}) in ${(p.delayMs / 1000).toFixed(1)} s after ${p.code}; no output had been produced yet.` });
        break;
      case "model.tool_request":
        out.push({
          kind: "tool_request",
          key: `t-${e.seq}`,
          name: p.name,
          argumentsPreview: p.argumentsJson.length > 4096 ? `${p.argumentsJson.slice(0, 4095)}…` : p.argumentsJson,
          valid: p.valid,
          error: p.error,
        });
        break;
      case "session.model_changed":
        out.push({ kind: "notice", key: `n-${e.seq}`, text: `Model ${p.from ? `${p.from.modelId} (${p.from.billing})` : "default"} → ${p.to.modelId} (${p.to.providerKind}, ${p.to.billing}, ${p.to.dataPolicy}). Applies to the next run.` });
        break;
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
  private readonly appliedSizes: number[] = [];
  private appliedBytes = 0;
  /** Private display projection only: coalescing never modifies durable/raw evidence. */
  private readonly displayEvents: Event[] = [];
  /** Bounded, redacted metadata cache derived only from committed events; no writer or raw tool content. */
  private activityItems: ActivityItem[] = [];
  private displayChars = 0;
  private displayWindowed = false;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private firstRetainedSeq = 1;
  private lastSeq = 0;
  private replaying: Promise<void> = Promise.resolve();
  private gapReplayQueued = false;
  private readonly changeListeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly log: NonNullable<SessionControllerOptions["log"]>;
  private disposed = false;
  private bound: ModelBinding | null = null;
  /** Invalidates reads superseded by a selection, committed event or newer read. */
  private bindingReadGeneration = 0;
  private replayIncomplete=false;
  private replayNeedsResume=false;
  private replayBudgetExceeded=false;
  private replayEpoch=0;
  private readonly replayBudget:{maxPages:number;maxBytes:number;timeoutMs:number;batchPages:number};

  constructor(
    private readonly rpc: RuntimeRpc,
    private readonly workspaceId: string,
    private readonly opts: SessionControllerOptions = {},
  ) {
    const maxima={maxPages:REPLAY_MAX_PAGES,maxBytes:REPLAY_MAX_BYTES,timeoutMs:REPLAY_TIMEOUT_MS,batchPages:REPLAY_BATCH_PAGES};
    this.replayBudget={...maxima,...opts.replayBudget};
    for(const key of Object.keys(maxima) as (keyof typeof maxima)[])if(!Number.isSafeInteger(this.replayBudget[key])||this.replayBudget[key]<1||this.replayBudget[key]>maxima[key])throw new Error("Replay limits may only lower the fixed production budget.");
    this.log = opts.log ?? (() => {});
    this.unsubscribe = rpc.onNotification((n) => this.onNotification(n));
  }

  get session(): Session | null {
    return this.disposed||this.replayIncomplete?null:this.current;
  }
  /** Pins a displayed control to its session, replay epoch and lifecycle. */
  captureSessionScope(): {session: Session; assertCurrent: () => void} {
    const session = this.require(), epoch = this.replayEpoch;
    return {session: {...session}, assertCurrent: () => this.assertSameSession(session, epoch, "session.selection")};
  }
  get historyReplayCanResume():boolean{return !this.disposed&&this.replayIncomplete&&this.replayBudgetExceeded;}

  get events(): readonly Event[] {
    return this.applied;
  }

  get activeRun(): ActiveRun | null {
    if(this.replayIncomplete)return null;
    let last: ActiveRun | null = null;
    for (const run of this.activeRuns.values()) last = run;
    return last;
  }

  /** The session's model binding for future runs (null: runtime default / no protocol v3). */
  get binding(): ModelBinding | null {
    return this.replayIncomplete?null:this.bound;
  }

  get modelsSupported(): boolean {
    return this.opts.models !== undefined;
  }

  /** Binds the session's model for future runs; running runs keep their pinned binding. */
  async setModel(model: ModelRef, fallback: ModelRef | null): Promise<ModelBinding> {
    const s = this.require(),epoch=this.replayEpoch;
    if (!this.opts.models) throw new RpcRequestError("remote", "VERSION_MISMATCH", "The runtime does not support model selection (protocol v3 required).", "session.setModel");
    this.bindingReadGeneration++;
    const binding = await this.opts.models.request("session.setModel", { sessionId: s.id, model, fallback });
    this.assertSameSession(s,epoch,"session.setModel");this.bindingReadGeneration++;this.bound=binding;this.emitChange();
    return binding;
  }

  /** Re-reads the binding from the runtime (after start, session switch or reconnect). */
  async refreshBinding(): Promise<ModelBinding | null> {
    const s = this.current;
    if (!s || !this.opts.models) return null;
    const epoch = this.replayEpoch, generation = ++this.bindingReadGeneration;
    const binding = await this.opts.models.request("session.getModel", { sessionId: s.id });
    this.assertSameSession(s, epoch, "session.getModel");
    if (generation !== this.bindingReadGeneration) throw new RpcRequestError("remote", "STALE_BASE", "Model binding refresh was superseded; the current selection was retained.", "session.getModel");
    this.bound = binding;
    this.emitChange();
    return binding;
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
    if(this.replayIncomplete)this.require();
    if (this.activeRun) throw new RpcRequestError("remote", "INVALID_TRANSITION", "cancel the active run before starting a new session", "session.create");
    const mode = this.current?.mode ?? DEFAULT_MODE;
    const policy = this.current?.policy ?? DEFAULT_POLICY;
    const previous = this.binding;
    const session = await this.rpc.request("session.create", { workspaceId: this.workspaceId, mode, policy });
    await this.switchTo(session);
    if(this.current?.id!==session.id)throw new RpcRequestError("closed","UNKNOWN_OUTCOME","New session was superseded; inspect the current session before choosing a model.","session.create");
    if(previous&&previous.providerKind!=="fake"){
      try{await this.setModel({connectionId:previous.connectionId,modelId:previous.modelId},previous.fallback);}
      catch(error){this.log("warn","New session created, but its previous model is no longer available. Use Change model; no substitute was selected.");throw error;}
    }
    return session;
  }

  /** Read the existing runtime-owned session index; no new history store. */
  async savedSessions(): Promise<Session[]> {
    const current = this.require(), epoch = this.replayEpoch;
    if (this.activeRun) throw new RpcRequestError("remote", "INVALID_TRANSITION", "Cancel the active run before opening history.", "session.list");
    const sessions = await this.rpc.request("session.list", { workspaceId: this.workspaceId });
    this.assertSameSession(current, epoch, "session.list");
    return sessions.filter(session => session.workspaceId === this.workspaceId && session.status !== "closed");
  }

  async openSavedSession(sessionId: string): Promise<void> {
    const current = this.require(), epoch = this.replayEpoch;
    if (this.activeRun) throw new RpcRequestError("remote", "INVALID_TRANSITION", "Cancel the active run before opening history.", "session.get");
    const session = await this.rpc.request("session.get", { sessionId });
    this.assertSameSession(current, epoch, "session.get");
    if (this.activeRun || session.workspaceId !== this.workspaceId || session.status === "closed") {
      throw new RpcRequestError("remote", "POLICY_DENIED", "The saved session is unavailable in this workspace or a run became active.", "session.get");
    }
    await this.switchTo(session);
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
    const epoch=this.replayEpoch;this.replayNeedsResume=false;this.replayBudgetExceeded=false;
    const next = this.replaying.then(() => epoch===this.replayEpoch?this.replayNow():undefined);
    this.replaying = next.catch(() => {});
    return next;
  }

  viewState(base: Pick<ViewState, "runtime" | "modelLabel" | "model">): ViewState {
    const s = this.session;
    return {
      runtime: base.runtime,
      modelLabel: base.modelLabel,
      model: base.model,
      session: s ? { id: s.id, mode: s.mode, policy: s.policy, policyVersion: s.policyVersion, status: s.status } : null,
      transcript: [...buildTranscript(this.displayEvents),...(this.replayIncomplete&&!this.disposed?[{kind:"notice" as const,key:"history-replay-pending",text:"Saved history replay is incomplete. Session actions are blocked until replay resumes and catches up."}]:[])],
      activity: this.activityItems.map(row=>({...row})),
      historyWindowed: this.firstRetainedSeq > 1 || this.displayWindowed,
      activeRun: this.activeRun,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.changeListeners.clear();
    this.applied.length = 0; this.appliedSizes.length = 0; this.displayEvents.length = 0; this.activityItems.length = 0;
    this.activeRuns.clear(); this.appliedBytes = 0; this.displayChars = 0;
  }

  // ---- internals ----

  private require(): Session {
    if(this.disposed)throw new RpcRequestError("closed","UNKNOWN_OUTCOME","Session controller was disposed; no action was replayed.","session.get");
    if(this.replayIncomplete)throw new RpcRequestError("remote","UNKNOWN_OUTCOME","Saved event replay is incomplete; resume replay before another session action.","events.replay");
    if (!this.current) throw new RpcRequestError("closed", "NOT_FOUND", "no active session", "session.get");
    return this.current;
  }

  private async mutate(call: (s: Session) => Promise<Session> | null): Promise<Session> {
    const original=this.require(),epoch=this.replayEpoch;
    for (let attempt = 0; attempt<2; attempt++) {
      this.assertSameSession(original,epoch,"session decision");
      const s = this.require();
      const pending = call(s);
      if (!pending) return s;
      try {
        const updated = await pending;
        this.assertSameSession(original,epoch,"session decision");
        if(updated.id!==original.id||updated.workspaceId!==original.workspaceId)throw new RpcRequestError("invalid_result","UNKNOWN_OUTCOME","Session decision returned a different subject; inspect persisted state.","session decision");
        this.setSession(updated);
        return updated;
      } catch (e) {
        this.assertSameSession(original,epoch,"session decision");
        // Optimistic concurrency: refresh once on CONFLICT, then retry against the new version.
        if (attempt === 0 && e instanceof RpcRequestError && e.kind === "remote" && e.code === "CONFLICT") {
          const refreshed=await this.rpc.request("session.get",{sessionId:original.id});this.assertSameSession(original,epoch,"session decision");
          if(refreshed.id!==original.id||refreshed.workspaceId!==original.workspaceId)throw new RpcRequestError("invalid_result","UNKNOWN_OUTCOME","Session refresh returned a different subject; no decision was retried.","session.get");
          this.setSession(refreshed);
          continue;
        }
        throw e;
      }
    }
    throw new RpcRequestError("remote","CONFLICT","Session decision retry budget exhausted.","session decision");
  }
  private assertSameSession(session:Pick<Session,"id"|"workspaceId">,epoch:number,method:string):void{
    if(this.disposed||this.replayIncomplete||epoch!==this.replayEpoch||this.current?.id!==session.id||this.current.workspaceId!==session.workspaceId)throw new RpcRequestError("closed","UNKNOWN_OUTCOME","Session scope changed while a decision was pending. Inspect its persisted outcome; reopen the control for the current session.",method);
  }

  private async switchTo(session: Session): Promise<void> {
    this.replayEpoch++;this.replayIncomplete=true;this.replayNeedsResume=false;this.replayBudgetExceeded=false;
    this.current = session;
    this.applied.length = 0;
    this.appliedSizes.length = 0; this.appliedBytes = 0;
    this.displayEvents.length = 0; this.activityItems.length = 0; this.displayChars = 0; this.displayWindowed = false;
    this.activeRuns.clear();
    this.firstRetainedSeq = 1;
    this.lastSeq = 0;
    this.bound = null;
    this.emitChange();
    await this.replay();
    if (this.opts.models) {
      try {
        await this.refreshBinding();
      } catch (e) {
        // Model state is advisory for the view; the runtime pins the binding per run.
        this.log("warn", `session.getModel failed: ${e instanceof RpcRequestError ? e.code : "INTERNAL"}`);
      }
    }
  }

  private setSession(s: Session): void {
    if (!this.current || s.id !== this.current.id) return;
    // Never move backwards: a notification may already have advanced the snapshot.
    if (s.policyVersion < this.current.policyVersion) return;
    this.current = s;
    this.emitChange();
  }

  private async replayNow(): Promise<void> {
    this.gapReplayQueued=false;
    const s=this.current,epoch=this.replayEpoch;if(!s||this.disposed)return;
    this.replayIncomplete=true;this.emitChange();
    const deadline=performance.now()+this.replayBudget.timeoutMs;let totalBytes=0,batchPages=0,batchBytes=0,complete=false;
    const uncertain=()=>new SessionReplayBudgetError(this.lastSeq);
    try {
      for(let pages=0;pages<this.replayBudget.maxPages;pages++) {
        if(this.disposed||epoch!==this.replayEpoch)return;
        if(performance.now()>=deadline)throw uncertain();
        if(batchPages>=this.replayBudget.batchPages||batchBytes>=4*1024*1024){await yieldReplay(0);batchPages=0;batchBytes=0;if(this.disposed||epoch!==this.replayEpoch)return;if(performance.now()>=deadline)throw uncertain();}
        const page=await this.rpc.request("events.replay",{sessionId:s.id,afterSeq:this.lastSeq,limit:REPLAY_PAGE_LIMIT});
        if(this.disposed||epoch!==this.replayEpoch||this.current?.id!==s.id)return;
        const bytes=Buffer.byteLength(JSON.stringify(page));totalBytes+=bytes;batchBytes+=bytes;batchPages++;
        if(performance.now()>=deadline||totalBytes>this.replayBudget.maxBytes||page.length>REPLAY_PAGE_LIMIT)throw uncertain();
        if(page.some(event=>event.sessionId!==s.id))throw new RpcRequestError("remote","UNKNOWN_OUTCOME","Replay returned another session's events; cursor retained.","events.replay");
        let progressed=false;for(const event of page)if(this.apply(event,"replay"))progressed=true;
        if(page.length===0||!progressed){if(page.some(event=>event.seq>this.lastSeq))throw new RpcRequestError("remote","UNKNOWN_OUTCOME","Replay did not provide contiguous persisted events; cursor retained.","events.replay");complete=true;return;}
      }
      throw uncertain();
    } catch(error) {if(epoch===this.replayEpoch){this.replayNeedsResume=true;this.replayBudgetExceeded=error instanceof SessionReplayBudgetError;this.log("warn",`Saved replay incomplete at sequence ${this.lastSeq}; UNKNOWN_OUTCOME, explicit resume required.`);}throw error;}
    finally {if(epoch===this.replayEpoch){this.replayIncomplete=!complete||this.gapReplayQueued;this.emitChange();}}
  }

  /** Applies an event if it is the next seq of the current session. Returns true if applied. */
  private apply(event: Event, source: EventSource): boolean {
    if (this.disposed) return false;
    const s = this.current;
    if (!s || event.sessionId !== s.id) return false;
    if (event.seq <= this.lastSeq) return false; // duplicate
    if (event.seq !== this.lastSeq + 1) return false; // gap: caller repairs by replay
    this.applied.push(event);
    const size = Buffer.byteLength(JSON.stringify(event));
    this.appliedSizes.push(size); this.appliedBytes += size;
    this.lastSeq = event.seq;
    while (this.applied.length > TRANSCRIPT_EVENT_LIMIT || this.appliedBytes > TRANSCRIPT_EVENT_BYTES) {
      const removed = this.applied.shift();
      this.appliedBytes -= this.appliedSizes.shift() ?? 0;
      if (removed) this.firstRetainedSeq = removed.seq + 1;
    }
    this.current = applyEventToSession(s, event);
    if (event.payload.kind === "model.stream_started") this.activeRuns.set(event.payload.runId, { runId: event.payload.runId, mode: event.payload.mode, policyVersion: event.payload.policyVersion });
    else if (event.payload.kind === "model.stream_finished" || event.payload.kind === "model.stream_cancelled" || event.payload.kind === "model.stream_failed") this.activeRuns.delete(event.payload.runId);
    this.projectForDisplay(event);
    this.activityItems = updateActivity(this.activityItems, event, this.opts.redact);
    if (event.payload.kind === "session.model_changed") { this.bindingReadGeneration++; this.bound = event.payload.to; }
    this.opts.onEvent?.(event, source);
    this.emitChange();
    return true;
  }

  private projectForDisplay(event: Event): void {
    const p = event.payload;
    if (!(p.kind.startsWith("model.") || p.kind.startsWith("context.") || p.kind.startsWith("harness.") || ["chat.user_message", "session.model_changed", "session.mode_changed", "session.policy_changed"].includes(p.kind))) return;
    const measure = (e: Event) => e.payload.kind === "model.text_delta" ? e.payload.text.length + 256 : JSON.stringify(e).length;
    const runId = (e: Event) => "runId" in e.payload ? e.payload.runId : undefined;
    if (p.kind === "model.text_delta") {
      const index = this.displayEvents.findIndex(e => e.payload.kind === "model.text_delta" && e.payload.runId === p.runId);
      const previous = index < 0 ? undefined : this.displayEvents[index];
      const oldText = previous?.payload.kind === "model.text_delta" ? previous.payload.text : "";
      const combined = oldText + p.text;
      if (combined.length > 200_000) this.displayWindowed = true;
      const projected: Event = { ...event, payload: { ...p, text: combined.slice(0, 200_000) } };
      if (previous) { this.displayChars -= measure(previous); this.displayEvents[index] = projected; }
      else this.displayEvents.push(projected);
      this.displayChars += measure(projected);
    } else { this.displayEvents.push(event); this.displayChars += measure(event); }
    const sticky = (e: Event) => {
      const id = runId(e);
      return id !== undefined && this.activeRuns.has(id) && ["chat.user_message", "model.stream_started", "model.text_delta", "model.run_bound"].includes(e.payload.kind);
    };
    while (this.displayEvents.length > TRANSCRIPT_EVENT_LIMIT || this.displayChars > TRANSCRIPT_DISPLAY_CHARS) {
      const index = this.displayEvents.findIndex(e => !sticky(e));
      if (index < 0) break; // One bounded active answer is retained independently of raw-event eviction.
      const id = runId(this.displayEvents[index]!);
      const wholeTurn = id !== undefined && !this.activeRuns.has(id);
      for (let i = this.displayEvents.length - 1; i >= 0; i--) {
        if (wholeTurn ? runId(this.displayEvents[i]!) === id : i === index) {
          this.displayChars -= measure(this.displayEvents[i]!); this.displayEvents.splice(i, 1);
        }
      }
      this.displayWindowed = true;
    }
  }

  private onNotification(n: RuntimeNotification): void {
    if (this.disposed || n.method !== "event.appended") return;
    if(this.replayNeedsResume)return; // Durable events remain in the runtime for explicit replay.
    const e = n.event;
    if (!this.current || e.sessionId !== this.current.id) return;
    if (e.seq <= this.lastSeq) return;
    if (e.seq === this.lastSeq + 1) {
      this.apply(e, "live");
      return;
    }
    if (this.gapReplayQueued) return; // a queued replay will fetch it
    this.gapReplayQueued = true;
    this.replayIncomplete=true;this.emitChange();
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
