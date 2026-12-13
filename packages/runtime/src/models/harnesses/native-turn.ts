/** Prepared private native text turn. No automatic approval, credentials, process or public enable surface. */
import { createHash } from "node:crypto";
import { canonicalJson, HarnessRelayLaunchRequest, HarnessTurnBinding, type McpLaunchRequest, type Mode, type ExecutionPolicy, type BillingClass, type SessionStatus } from "@agent-studio/contracts";
import type { NativeHarnessAuthority } from "../../adapters/native-harness.js";
import { DomainError } from "../../domain/errors.js";
import type { ProviderEvent } from "../types.js";
import { HarnessProviderRelay } from "./provider-relay.js";
import { BoundedHarnessRpc, type HarnessChannel } from "./rpc.js";
import { CodexTranscript, codexNativeThreadParams, codexTurnParams, harnessPin, verifyCodexThread, inspectCodexAuxiliary, reconcileCodexTerminal } from "./codex.js";
import { encodeHarnessMessage, type HarnessMessage } from "./jsonl.js";

export interface NativeCodexTurnPins {
  sessionId: string; workspaceId: string; sessionStatus: SessionStatus; mode: Mode; policy: ExecutionPolicy; policyVersion: number;
  agentId: string; taskId: string; providerId: string; instructionDigest: string; modelId: string; modelDigest: string; billing: BillingClass;
  baseCommit: string; snapshotDigest: string; harnessVersion: "0.175.0"; schemaDigest: string; executableDigest: string;
  scope: { path: string; sha256: string }[];
}
type Channel = HarnessChannel & { closeAsync(): Promise<void>; readonly termination?: { code: number | null; failureKind: string | null } | null };
type Authority = Pick<NativeHarnessAuthority, "prepare" | "release" | "assess"> & { launch(contextId: string, request: HarnessRelayLaunchRequest, token: string, relayToken: string): Promise<Channel> };
type RelayOptions = Parameters<typeof HarnessProviderRelay.open>[0];
type Relay = Pick<HarnessProviderRelay, "socketPath" | "token" | "tokenDigest" | "close">;
export interface NativeCodexTurnOptions {
  authority: Authority; pins: NativeCodexTurnPins; currentPins(): NativeCodexTurnPins;
  instruction: string; launch: McpLaunchRequest; timeoutMs?: number; maxOutputBytes?: number; addressSpaceBytes?: 536870912 | 1073741824;
  infer: RelayOptions["infer"];
  /** Trusted injected relay for tests; the production default is the existing private UDS relay. */
  openRelay?: (options: RelayOptions) => Promise<Relay>;
}
const sha = (input: string) => createHash("sha256").update(input).digest("hex");
export const nativeCodexTurnPin = (pins: NativeCodexTurnPins) => sha(canonicalJson(pins));
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DomainError("PROTOCOL_ERROR", "invalid harness metadata");
  return value as Record<string, unknown>;
};
const identifier = (value: unknown): string => { if (typeof value !== "string" || !value.length || value.length > 128) throw new DomainError("PROTOCOL_ERROR", "invalid harness identity"); return value; };
export class PreparedNativeCodexTurn {
  private state: "prepared" | "running" | "closed" = "prepared";
  private channel: Channel | undefined; private rpc: BoundedHarnessRpc | undefined; private transcript: CodexTranscript | undefined;
  private relayClosing: Promise<void> | undefined;
  private closing: Promise<void> | undefined; private expiry: ReturnType<typeof setTimeout> | undefined;
  private cancelRequested = false; private interruptSent = false; private failRun: ((error: DomainError) => void) | undefined;
  private cleanupFailed = false;
  private constructor(private readonly options: NativeCodexTurnOptions, private readonly pins: NativeCodexTurnPins, private readonly pin: string,
    private readonly contextId: string, private readonly input: string, private readonly relay: Relay,
    private readonly request: HarnessRelayLaunchRequest, private readonly requestDigest: string) {
    this.expiry = setTimeout(() => { void this.close().catch(() => {}); }, Math.max(1, request.harness.launch.expiresAt - Date.now()));
  }
  static async prepare(options: NativeCodexTurnOptions): Promise<PreparedNativeCodexTurn> {
    const pins = structuredClone(options.pins), pin = nativeCodexTurnPin(pins), launch = structuredClone(options.launch);
    const guard = () => { if (nativeCodexTurnPin(options.currentPins()) !== pin) throw new DomainError("STALE_BASE", "native harness model/session/context/policy binding changed"); };
    guard();
    if (options.addressSpaceBytes !== undefined && ![536870912, 1073741824].includes(options.addressSpaceBytes)) throw new DomainError("INVALID_MESSAGE", "unsupported native harness address-space tier");
    if (!["active", "running"].includes(pins.sessionStatus)) throw new DomainError("POLICY_DENIED", "closed sessions cannot prepare a native harness turn");
    if (pins.instructionDigest !== sha(options.instruction) || !options.instruction.trim() || Buffer.byteLength(options.instruction) > 8192 || !pins.scope.length || pins.scope.length > 8 || new Set(pins.scope.map(s => s.path)).size !== pins.scope.length || pins.scope.some(s => !/^[a-f0-9]{64}$/.test(s.sha256))) throw new DomainError("INVALID_MESSAGE", "invalid bounded native harness instruction/scope");
    if (launch.sessionId !== pins.sessionId || launch.workspaceId !== pins.workspaceId || launch.mode !== pins.mode || launch.policyVersion !== pins.policyVersion || launch.workspaceAccess !== "snapshot_read_only" || launch.network !== "denied" || launch.secretEnvNames.length || launch.expiresAt <= Date.now() || launch.expiresAt > Date.now() + 60000) throw new DomainError("POLICY_DENIED", "native harness launch does not match the exact session/read-only scope");
    let context: Awaited<ReturnType<Authority["prepare"]>> | undefined, relay: Relay | undefined;
    try {
      context = await options.authority.prepare(structuredClone(pins.scope)); guard();
      if (context.baseCommit !== pins.baseCommit || context.snapshotDigest !== pins.snapshotDigest || context.contextBytes !== Buffer.byteLength(context.input) || context.bundleDigest !== sha(context.input)) throw new DomainError("STALE_BASE", "native scoped context does not match the approved base/snapshot bytes");
      if (!context.aggregateLimits) throw new DomainError("UNSUPPORTED_ISOLATION", "native harness aggregate memory/process limits are required; no fallback");
      const input = `${options.instruction}\n\nScoped source:\n${context.input}`;
      if (Buffer.byteLength(input) > 49152) throw new DomainError("BUDGET_EXCEEDED", "complete native harness turn exceeds text bound; no truncation");
      const frameSeed = HarnessTurnBinding.parse({ sessionId: pins.sessionId, workspaceId: pins.workspaceId, mode: pins.mode, policy: pins.policy, policyVersion: pins.policyVersion, modelId: pins.modelId, modelDigest: pins.modelDigest, scopeDigest: sha(canonicalJson(pins.scope)), contextDigest: sha(input), usageBaseline: { inputTokens: 0, outputTokens: 0 }, scratchRoot: "/work", threadId: String.fromCharCode(1).repeat(128), turnId: "pending", billing: pins.billing });
      // Reserve worst-case JSON escaping for every allowed thread-ID code unit and the largest RPC ID.
      const frame = encodeHarnessMessage({ id: Number.MAX_SAFE_INTEGER, method: "turn/start", params: codexTurnParams(frameSeed, input) });
      if (frame.byteLength > 32768) throw new DomainError("BUDGET_EXCEEDED", "complete encoded native harness turn exceeds32KiB; no truncation or queue expansion");
      relay = await (options.openRelay ?? HarnessProviderRelay.open)({ input, modelId: pins.modelId, pin, currentPin: () => nativeCodexTurnPin(options.currentPins()), infer: options.infer }); guard();
      const request = HarnessRelayLaunchRequest.parse({ harness: { agentId: pins.agentId, taskId: pins.taskId, modelId: pins.modelId, providerId: pins.providerId, harnessVersion: pins.harnessVersion, schemaDigest: pins.schemaDigest, baseCommit: pins.baseCommit, snapshotDigest: pins.snapshotDigest, contextDigest: context.bundleDigest, executableDigest: pins.executableDigest, profileVersion: 1, timeoutMs: options.timeoutMs ?? 60000, maxOutputBytes: options.maxOutputBytes ?? 1048576, launch }, relaySocketPath: relay.socketPath, syntheticTokenDigest: relay.tokenDigest, turnInputDigest: sha(input), addressSpaceBytes: options.addressSpaceBytes ?? 536870912 });
      const requestDigest = await options.authority.assess(context.contextId, request); guard();
      if (!/^[a-f0-9]{64}$/.test(requestDigest)) throw new DomainError("PROTOCOL_ERROR", "invalid native assessment digest");
      return new PreparedNativeCodexTurn({ ...options, launch }, pins, pin, context.contextId, input, relay, request, requestDigest);
    } catch (error) {
      try { await relay?.close(); } finally { if (context) await options.authority.release(context.contextId); }
      throw error;
    }
  }
  assessment() { return structuredClone({ contextId: this.contextId, request: this.request, requestDigest: this.requestDigest, pin: this.pin, turnInputDigest: this.request.turnInputDigest }); }
  stats() { return { state: this.state, cleanupFailed: this.cleanupFailed, transcript: this.transcript?.summary() ?? null }; }
  private guard(): void { if (nativeCodexTurnPin(this.options.currentPins()) !== this.pin) throw new DomainError("STALE_BASE", "native harness model/session/context/policy binding changed"); }
  private validateMetadata(message: Extract<HarnessMessage, { method: string }>, threadId: string): boolean {
    if (message.method === "thread/status/changed") {
      const p = object(message.params), status = object(p["status"]);
      if (Object.keys(p).some(k => !["threadId", "status"].includes(k)) || p["threadId"] !== threadId || !["notLoaded", "idle", "active", "systemError"].includes(String(status["type"])) || Object.keys(status).some(k => !["type", "activeFlags"].includes(k)) || status["type"] === "active" && (!Array.isArray(status["activeFlags"]) || status["activeFlags"].length > 2 || status["activeFlags"].some(f => !["waitingOnApproval", "waitingOnUserInput"].includes(String(f)))) || status["type"] !== "active" && status["activeFlags"] !== undefined) throw new DomainError("PROTOCOL_ERROR", "unexpected harness thread status metadata");
      return true;
    }
    if (message.method !== "thread/started") return false;
    const p = object(message.params), thread = object(p["thread"]);
    const allowed = ["id", "cwd", "ephemeral", "turns", "cliVersion", "modelProvider", "model", "status", "source", "createdAt", "updatedAt", "preview", "sessionId", "projectId", "agentNickname", "agentRole", "forkedFromId", "gitInfo", "historyMode", "name", "originator", "parentThreadId", "path", "reasoningEffort", "recencyAt", "section", "sectionEnteredAt", "threadSource", "environments", "extra", "attachedToThreadId", "canAcceptDirectInput", "daybreakEnabled", "daybreakProgramPropagationEnrolled"];
    if (thread["environments"] !== undefined && (!Array.isArray(thread["environments"]) || thread["environments"].length !== 0) || thread["extra"] != null || thread["attachedToThreadId"] != null || thread["canAcceptDirectInput"] !== undefined && thread["canAcceptDirectInput"] !== true || thread["daybreakEnabled"] != null && thread["daybreakEnabled"] !== false || thread["daybreakProgramPropagationEnrolled"] !== undefined && thread["daybreakProgramPropagationEnrolled"] !== false) throw new DomainError("POLICY_DENIED", "harness thread metadata expanded environment, attachment or autonomous capabilities");
    if (Object.keys(p).some(k => k !== "thread") || Object.keys(thread).some(k => !allowed.includes(k)) || thread["id"] !== threadId || thread["cwd"] !== "/work" || thread["ephemeral"] !== false || thread["cliVersion"] !== this.pins.harnessVersion || thread["modelProvider"] !== "agentstudio_relay" || thread["model"] != null && thread["model"] !== this.pins.modelId || !Array.isArray(thread["turns"]) || thread["turns"].length || ["agentNickname", "agentRole", "forkedFromId", "parentThreadId", "gitInfo", "section", "threadSource"].some(k => thread[k] != null)) throw new DomainError("POLICY_DENIED", "harness thread metadata changed identity, scope or history");
    for (const key of ["preview", "sessionId", "projectId", "name", "originator", "path", "reasoningEffort"]) { const value = thread[key]; if (value !== undefined && value !== null && (typeof value !== "string" || value.length > 4096)) throw new DomainError("PROTOCOL_ERROR", "invalid scalar harness metadata"); }
    for (const key of ["createdAt", "updatedAt", "recencyAt", "sectionEnteredAt"]) { const value = thread[key]; if (value != null && (!Number.isSafeInteger(value) || Number(value) < 0)) throw new DomainError("PROTOCOL_ERROR", "invalid timestamp harness metadata"); }
    if (thread["historyMode"] !== undefined && !["legacy", "paginated"].includes(String(thread["historyMode"]))) throw new DomainError("PROTOCOL_ERROR", "unknown harness history metadata");
    if (thread["status"] !== undefined) this.validateMetadata({ method: "thread/status/changed", params: { threadId, status: thread["status"] } }, threadId);
    if (thread["source"] !== undefined && !["cli", "vscode", "exec", "appServer", "unknown"].includes(String(thread["source"]))) throw new DomainError("POLICY_DENIED", "unsupported harness thread origin metadata");
    if (Buffer.byteLength(JSON.stringify(thread)) > 8192) throw new DomainError("BUDGET_EXCEEDED", "harness thread metadata exceeds bound");
    return true;
  }
  async start(receiptToken: string, emit: (event: ProviderEvent) => void, signal?: AbortSignal): Promise<{ text: string; summary: ReturnType<CodexTranscript["summary"]> }> {
    if (this.state !== "prepared") throw new DomainError("CONFLICT", "prepared native harness turn is single-use");
    this.state = "running"; clearTimeout(this.expiry);
    let timer: ReturnType<typeof setTimeout> | undefined, stopClose: (() => void) | undefined, text = "", threadId = "", binding: HarnessTurnBinding | undefined;
    const pending: Extract<HarnessMessage, { method: string }>[] = []; let pendingBytes = 0, eventCount = 0, terminalReadStarted = false, terminalReadPending = false, failed = false;
    let firstFailure: DomainError | undefined, finishEvent: Extract<ProviderEvent, { type: "finish" }> | undefined;
    let operationFailed = false, operationError: unknown;
    let completedResult: { text: string; summary: ReturnType<CodexTranscript["summary"]> } | undefined;
    let finish!: () => void, reject!: (error: DomainError) => void;
    const terminal = new Promise<void>((resolve, fail) => { finish = resolve; reject = fail; }); void terminal.catch(() => {});
    const rejectRun = (error: DomainError) => { firstFailure ??= error; failed = true; reject(firstFailure); };
    this.failRun = rejectRun;
    const fail = (error: unknown) => { rejectRun(error instanceof DomainError ? error : new DomainError("PROTOCOL_ERROR", "native harness turn validation failed")); this.rpc?.close(); };
    const accept = (message: Extract<HarnessMessage, { method: string }>, reconciled = false): void => {
      this.guard(); if (++eventCount > 1024) throw new DomainError("BUDGET_EXCEEDED", "native harness event budget exceeded");
      const auxiliary = inspectCodexAuxiliary(message, this.channel !== undefined, threadId || undefined);
      if (auxiliary?.kind === "native_sandbox_already_enforced" || auxiliary?.kind === "remote_control_disabled" || auxiliary?.kind === "native_tools_unavailable" || auxiliary?.kind === "reported_limits_unverified") return;

      if (!threadId || !this.transcript) { pendingBytes += Buffer.byteLength(JSON.stringify(message)); if (pending.length >= 64 || pendingBytes > 65536) throw new DomainError("BUDGET_EXCEEDED", "native harness early event budget exceeded"); pending.push(message); return; }
      if (this.validateMetadata(message, threadId)) return;
      if (terminalReadPending && !reconciled) throw new DomainError("PROTOCOL_ERROR", "unexpected turn event during terminal reconciliation");
      if (message.method === "turn/completed" && object(object(message.params)["turn"])["itemsView"] === "summary") {
        if (terminalReadStarted || !binding || !this.rpc) throw new DomainError("PROTOCOL_ERROR", "terminal history reconciliation is single-use and scoped");
        terminalReadStarted = true; terminalReadPending = true;
        const summary = structuredClone(message);
        void this.rpc.request("thread/turns/list", { threadId, limit: 1, itemsView: "full" }).then(page => {
          this.guard(); if (failed || this.state !== "running") throw new DomainError("UNKNOWN_OUTCOME", "terminal history arrived after turn failure or cleanup");
          const complete = reconcileCodexTerminal(summary, page, binding!);
          if (!("method" in complete)) throw new DomainError("PROTOCOL_ERROR", "terminal reconciliation did not return scoped evidence");
          terminalReadPending = false; accept(complete, true);
        }).catch(fail);
        return;
      }
      const output = this.transcript.accept(message);
      if (output.reply) throw new DomainError("POLICY_DENIED", "native harness cannot request permissions");
      for (const event of output.events) { if (event.type === "finish") { finishEvent = event; finish(); continue; } if (event.type === "text_delta") text += event.text; emit(event); if (event.type === "error") rejectRun(new DomainError(event.code, "native harness turn terminated without success")); }
      this.maybeInterrupt();
    };
    const abort = () => this.cancel();
    const beforeDispatch = () => {
      if (firstFailure) throw firstFailure;
      this.guard();
      if (this.cancelRequested || signal?.aborted) throw new DomainError("CANCELLED", "native harness cancelled before turn dispatch");
    };
    try {
      this.guard(); if (!/^[a-f0-9]{64}$/.test(receiptToken)) throw new DomainError("INVALID_MESSAGE", "invalid exact native receipt token");
      if (signal?.aborted) throw new DomainError("CANCELLED", "native harness cancelled before launch");
      if (this.request.harness.launch.expiresAt <= Date.now()) throw new DomainError("APPROVAL_REQUIRED", "native harness approval preparation expired");
      timer = setTimeout(() => fail(new DomainError("UNKNOWN_OUTCOME", "native harness terminal deadline expired; no retry")), this.request.harness.timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      const work = async () => {
        beforeDispatch();
        const launched = await this.options.authority.launch(this.contextId, this.request, receiptToken, this.relay.token);
        if (this.state === "closed") { await launched.closeAsync(); throw new DomainError("CANCELLED", "native harness closed during launch"); }
        this.channel = launched; beforeDispatch();
        stopClose = launched.onClose(() => { if (!["completed", "cancelled", "failed"].includes(this.transcript?.summary().state ?? "")) { const kind = launched.termination?.failureKind; rejectRun(new DomainError(this.rpc?.failureCode ?? "UNKNOWN_OUTCOME", kind && ["ADDRESS_LIMIT", "THREAD_LIMIT", "CONFIG_INVALID", "EXECUTION_FAILED", "TIMEOUT", "OUTPUT_LIMIT", "UNKNOWN"].includes(kind) ? `Native harness ended before terminal evidence: ${kind}` : "Native harness ended before verified terminal evidence")); } });
        this.rpc = new BoundedHarnessRpc(launched, message => { try { accept(message); } catch (error) { fail(error); } }, Math.min(30000, this.request.harness.timeoutMs));
        await this.rpc.initialize(); beforeDispatch();
        const seed: HarnessTurnBinding = { sessionId: this.pins.sessionId, workspaceId: this.pins.workspaceId, mode: this.pins.mode, policy: this.pins.policy, policyVersion: this.pins.policyVersion, modelId: this.pins.modelId, modelDigest: this.pins.modelDigest, scopeDigest: sha(canonicalJson(this.pins.scope)), contextDigest: this.request.turnInputDigest, usageBaseline: { inputTokens: 0, outputTokens: 0 }, scratchRoot: "/work", threadId: "pending", turnId: "pending", billing: this.pins.billing };
        const thread = await this.rpc.request("thread/start", codexNativeThreadParams(seed)); beforeDispatch();
        threadId = identifier(object(object(thread)["thread"])["id"]); verifyCodexThread(thread, { ...seed, threadId }); this.validateMetadata({ method: "thread/started", params: { thread: object(thread)["thread"] } }, threadId);
        for (const message of pending.splice(0)) if (!this.validateMetadata(message, threadId)) throw new DomainError("PROTOCOL_ERROR", "native harness emitted turn events before dispatch"); pendingBytes = 0;
        beforeDispatch();
        const turn = object(await this.rpc.request("turn/start", codexTurnParams({ ...seed, threadId }, this.input))); this.guard();
        const turnData = object(turn["turn"]); if (Object.keys(turn).some(k => k !== "turn") || turnData["status"] !== "inProgress" || !Array.isArray(turnData["items"]) || turnData["items"].length || turnData["error"] != null) throw new DomainError("PROTOCOL_ERROR", "invalid initial native harness turn response");
        binding = { ...seed, threadId, turnId: identifier(turnData["id"]) };
        this.transcript = new CodexTranscript(binding, () => { this.guard(); return harnessPin(binding!); });
        for (const message of pending.splice(0)) accept(message); this.maybeInterrupt();
        await terminal;
      };
      await Promise.race([work(), terminal]);
      this.guard(); if (firstFailure) throw firstFailure;
      if (this.transcript?.summary().state !== "completed" || !finishEvent) throw new DomainError("UNKNOWN_OUTCOME", "native harness lacks verified completion");
      completedResult = { text, summary: this.transcript.summary() };
    } catch (error) { operationFailed = true; if (error instanceof DomainError) firstFailure ??= error; operationError = firstFailure ?? error; }
    finally {
      clearTimeout(timer); signal?.removeEventListener("abort", abort); stopClose?.(); this.failRun = undefined;
      try { await this.close(); } catch (error) { if (!operationFailed) { operationFailed = true; operationError = error; } }
    }
    if (operationFailed) throw operationError;
    this.guard(); if (firstFailure) throw firstFailure;
    if (!completedResult || !finishEvent) throw new DomainError("UNKNOWN_OUTCOME", "native harness completion/cleanup was not verified");
    // Publish only after the decoder batch and confirmed cleanup, so neither can invalidate a visible finish.
    emit(finishEvent);
    return completedResult;
  }
  cancel(): void { if (this.state === "closed") return; this.cancelRequested = true; void this.revokeRelay(); if (this.state === "prepared") { void this.close().catch(() => {}); return; } this.maybeInterrupt(); }
  private maybeInterrupt(): void {
    if (!this.cancelRequested || this.interruptSent || this.transcript?.summary().state !== "running" || !this.rpc) return;
    this.interruptSent = true;
    try { this.guard(); const interrupt = this.transcript.interrupt(); void this.rpc.request(interrupt.method, interrupt.params).catch(() => this.failRun?.(new DomainError("UNKNOWN_OUTCOME", "native harness interrupt outcome unverified"))); }
    catch { this.failRun?.(new DomainError("STALE_BASE", "native harness changed before interruption")); }
  }
  private revokeRelay(): Promise<void> {
    if (!this.relayClosing) {
      try { this.relayClosing = Promise.resolve(this.relay.close()); }
      catch (error) { this.relayClosing = Promise.reject(error); }
      // Cancellation revokes synchronously; consume rejection now even if channel cleanup must wait.
      void this.relayClosing.catch(() => { this.cleanupFailed = true; });
    }
    return this.relayClosing;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.state = "closed"; clearTimeout(this.expiry); const relayClosing = this.revokeRelay(); this.failRun?.(new DomainError("UNKNOWN_OUTCOME", "native harness closed without verified terminal evidence")); this.rpc?.close();
    this.closing = (async () => {
      const failures: unknown[] = [];
      try { await this.channel?.closeAsync(); } catch (error) { failures.push(error); }
      try { await relayClosing; } catch (error) { failures.push(error); }
      try { await this.options.authority.release(this.contextId); } catch (error) { failures.push(error); }
      this.cleanupFailed = failures.length > 0;
      if (this.cleanupFailed) throw new DomainError("UNKNOWN_OUTCOME", "native harness resource cleanup was not fully confirmed");
    })(); return this.closing;
  }
}
