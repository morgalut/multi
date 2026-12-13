/** Offline conformance adapter for the pinned App Server subset. Never starts a process/account. */
import { createHash } from "node:crypto";
import { canonicalJson, HarnessTurnBinding as Binding, CodexReadOnlyThreadResponse, type HarnessTurnBinding, type ErrorCode } from "@agent-studio/contracts";
import type { ProviderEvent } from "../types.js";
import { DomainError, isDomainError } from "../../domain/errors.js";
import type { HarnessMessage } from "./jsonl.js";
export type HarnessBinding = Omit<HarnessTurnBinding, "usageBaseline"> & { usageBaseline?: HarnessTurnBinding["usageBaseline"] };
export const harnessPin = (binding: HarnessBinding) => createHash("sha256").update(canonicalJson(Binding.parse(binding))).digest("hex");
export function codexThreadParams(raw: HarnessBinding) { const b = Binding.parse(raw); return { model: b.modelId, cwd: b.scratchRoot, sandbox: "read-only" as const, approvalPolicy: "on-request" as const, approvalsReviewer: "user" as const, ephemeral: true }; }
/** Only for verified native v2: journal stays on fresh private tmpfs and dies with the sandbox (ADR0020). */
export function codexNativeThreadParams(raw: HarnessBinding) { return { ...codexThreadParams(raw), ephemeral: false }; }
export function codexTurnParams(raw: HarnessBinding, input: string) {
  const b = Binding.parse(raw);
  if (Buffer.byteLength(input) > 49152) throw new DomainError("BUDGET_EXCEEDED", "harness context exceeds explicit text bound");
  if (createHash("sha256").update(input).digest("hex") !== b.contextDigest) throw new DomainError("STALE_BASE", "complete harness context bytes differ from the pinned digest");
  return { threadId: b.threadId, model: b.modelId, cwd: b.scratchRoot, approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly", networkAccess: false }, input: [{ type: "text", text: input }] };
}
export function verifyCodexThread(value: unknown, raw: HarnessBinding): string {
  const b = Binding.parse(raw), v = CodexReadOnlyThreadResponse.safeParse(value);
  if (!v.success || v.data.thread.id !== b.threadId || v.data.model !== b.modelId || v.data.cwd !== b.scratchRoot) throw new DomainError("POLICY_DENIED", "harness response changed the pinned thread/model/scope/permissions");
  return b.threadId;
}
export function classifyCodexFailure(info: unknown): ErrorCode {
  if (info === "unauthorized") return "CREDENTIAL_MISSING";
  if (["contextWindowExceeded", "sessionBudgetExceeded", "usageLimitExceeded", "apiKeySpendLimitExceeded", "projectSpendLimitExceeded", "organizationSpendLimitExceeded"].includes(String(info))) return "BUDGET_EXCEEDED";
  if (info === "rateLimitExceeded") return "RATE_LIMITED";
  if (info === "modelNotFound") return "CAPABILITY_UNSUPPORTED";
  if (["sandboxError", "inferenceHookDenied", "tooManyDenials", "misalignmentPolicyViolation"].includes(String(info))) return "POLICY_DENIED";
  return "PROVIDER_UNAVAILABLE";
}
/** Resolve display-only terminal metadata with one explicitly scoped complete history page. */
export function reconcileCodexTerminal(summary: HarnessMessage, page: unknown, raw: HarnessBinding): HarnessMessage {
  const binding = Binding.parse(raw);
  if (!("method" in summary) || summary.method !== "turn/completed" || summary.id !== undefined) throw new DomainError("PROTOCOL_ERROR", "expected one terminal summary");
  const params = record(summary.params), terminal = record(params["turn"]), snapshot = record(page);
  if (params["threadId"] !== binding.threadId || terminal["id"] !== binding.turnId || terminal["itemsView"] !== "summary" || !Array.isArray(terminal["items"]) || snapshot["nextCursor"] !== null || !Array.isArray(snapshot["data"]) || snapshot["data"].length !== 1) throw new DomainError("POLICY_DENIED", "incomplete or unscoped terminal history");
  const full = record(snapshot["data"][0]);
  if (full["id"] !== binding.turnId || full["status"] !== terminal["status"] || full["itemsView"] !== "full" || !Array.isArray(full["items"]) || full["rootTurnId"] != null && full["rootTurnId"] !== binding.turnId || (full["error"] == null) !== (terminal["error"] == null)) throw new DomainError("POLICY_DENIED", "terminal history changed the approved turn/status");
  const items = full["items"].map(record), ids = new Set(items.map(item => text(item["id"])));
  if (ids.size !== items.length || items.length > 256) throw new DomainError("PROTOCOL_ERROR", "terminal history duplicated or exceeded item bounds");
  const summaryIds = new Set<string>();
  for (const value of terminal["items"]) {
    const item = record(value), id = text(item["id"]), actual = items.find(candidate => candidate["id"] === id);
    if (summaryIds.has(id) || !actual || item["type"] !== actual["type"] || item["type"] === "agentMessage" && item["text"] !== actual["text"]) throw new DomainError("POLICY_DENIED", "terminal summary differs from complete public evidence");
    summaryIds.add(id);
  }
  // This does not accept actions: CodexTranscript must still reconcile every full item against
  // its observed stream, refusing hidden, incomplete, unknown or changed items before finish.
  return { method: "turn/completed", params: { threadId: binding.threadId, turn: full } };
}
/** Known pinned startup/status metadata, never permission evidence or a reason to relax isolation. */
export function inspectCodexAuxiliary(message: HarnessMessage, nativeSandboxVerified: boolean, threadId?: string): { kind: "native_sandbox_already_enforced" | "native_tools_unavailable" | "remote_control_disabled" | "reported_limits_unverified" | "thread_created" | "thread_status" } | null {
  if (!("method" in message) || message.id !== undefined) return null;
  if (!["configWarning", "warning", "remoteControl/status/changed", "account/rateLimits/updated", "thread/started", "thread/status/changed"].includes(message.method)) return null;
  const params = record(message.params);
  if (message.method === "account/rateLimits/updated") {
    if (!nativeSandboxVerified || !Object.hasOwn(params, "rateLimits") || params["rateLimits"] !== null && (typeof params["rateLimits"] !== "object" || Array.isArray(params["rateLimits"]))) throw new DomainError("PROTOCOL_ERROR", "invalid unverified harness limits metadata");
    return { kind: "reported_limits_unverified" }; // Never a budget, billing, account or authorization decision.
  }
  if (message.method === "configWarning") {
    const expected = "Codex could not find bubblewrap on PATH. Install bubblewrap with your OS package manager. See the sandbox prerequisites: https://developers.openai.com/codex/concepts/sandboxing#prerequisites. Codex will use the bundled bubblewrap in the meantime.";
    if (!nativeSandboxVerified || params["summary"] !== expected || params["details"] !== null) throw new DomainError("POLICY_DENIED", "unreviewed harness configuration warning");
    return { kind: "native_sandbox_already_enforced" };
  }
  if (message.method === "remoteControl/status/changed") {
    if (params["status"] !== "disabled" || params["environmentId"] != null) throw new DomainError("POLICY_DENIED", "remote harness control must remain disabled");
    return { kind: "remote_control_disabled" };
  }
  if (message.method === "warning") {
    const expected = "Code Mode is unavailable because failed to spawn code-mode host /tools/codex-code-mode-host: host executable was not found. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.";
    const disabled = "Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.";
    const observed = text(params["threadId"]);
    if (!nativeSandboxVerified || ![expected, disabled].includes(String(params["message"])) || threadId !== undefined && observed !== threadId) throw new DomainError("POLICY_DENIED", "unreviewed harness warning or scope");
    return { kind: "native_tools_unavailable" };
  }
  const observed = message.method === "thread/started" ? text(record(params["thread"])["id"]) : text(params["threadId"]);
  if (threadId !== undefined && observed !== threadId) throw new DomainError("STALE_BASE", "harness metadata belongs to another thread");
  if (message.method === "thread/status/changed" && !["notLoaded", "idle", "systemError", "active"].includes(text(record(params["status"])["type"]))) throw new DomainError("PROTOCOL_ERROR", "unknown harness thread status");
  return { kind: message.method === "thread/started" ? "thread_created" : "thread_status" };
}
type Result = { events: ProviderEvent[]; reply?: HarnessMessage; metadata?: "request_denied" | "reasoning_omitted" };
type Item = { type: string; text: string; completed: boolean };
const record = (value: unknown): Record<string, unknown> => { if (!value || typeof value !== "object" || Array.isArray(value)) throw new DomainError("PROTOCOL_ERROR", "invalid harness object"); return value as Record<string, unknown>; };
const text = (value: unknown, max = 128): string => { if (typeof value !== "string" || !value.length || value.length > max) throw new DomainError("PROTOCOL_ERROR", "invalid harness identifier/text"); return value; };
/** Observable events alone cannot prove containment. Production launch remains disabled independently. */
export class CodexTranscript {
  private readonly binding: HarnessTurnBinding;
  private readonly pin: string;
  private state: "waiting" | "running" | "cancelling" | "completed" | "cancelled" | "failed" = "waiting";
  private readonly items = new Map<string, Item>();
  private count = 0;
  private wireBytes = 0;
  private outputBytes = 0;
  private usage: { inputTokens: number | null; outputTokens: number | null } = { inputTokens: null, outputTokens: null };
  constructor(binding: HarnessBinding, private readonly currentPin: () => string) { this.binding = Object.freeze(Binding.parse(binding)); this.pin = harnessPin(this.binding); }
  summary() { return { state: this.state, billing: this.binding.billing, costMicroUsd: null, ...this.usage }; }
  private guard(): void {
    if (this.currentPin() !== this.pin) throw new DomainError("STALE_BASE", "harness session/model/context/policy changed");
    if (["completed", "cancelled", "failed"].includes(this.state)) throw new DomainError("INVALID_TRANSITION", "harness turn already terminal; no replay");
  }
  private scope(p: Record<string, unknown>, turn = true) {
    if (p["threadId"] !== this.binding.threadId || turn && p["turnId"] !== this.binding.turnId) throw new DomainError("STALE_BASE", "harness event belongs to another thread/turn");
  }
  private output(value: string): void { this.outputBytes += Buffer.byteLength(value); if (this.outputBytes > 64 * 1024) throw new DomainError("BUDGET_EXCEEDED", "harness public output exceeds64KiB"); }
  interrupt(): { method: "turn/interrupt"; params: { threadId: string; turnId: string } } {
    this.guard(); if (this.state !== "running") throw new DomainError("CONFLICT", "no active harness turn to interrupt"); this.state = "cancelling";
    return { method: "turn/interrupt", params: { threadId: this.binding.threadId, turnId: this.binding.turnId } };
  }
  accept(message: HarnessMessage): Result {
    try {
      this.guard(); this.wireBytes += Buffer.byteLength(JSON.stringify(message));
      if (++this.count > 1024 || this.wireBytes > 2 * 1024 * 1024) throw new DomainError("BUDGET_EXCEEDED", "harness event/work budget exceeded");
      if (!("method" in message)) throw new DomainError("PROTOCOL_ERROR", "unexpected harness response in turn event stream");
      const p = record(message.params), method = message.method;
      if (message.id !== undefined) {
        const reply: HarnessMessage = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(method)
          ? { id: message.id, result: { decision: "cancel" } }
          : { id: message.id, error: { code: -32601, message: "Unsupported request; no credentials, execution or permission escalation granted" } };
        this.state = "failed"; return { reply, metadata: "request_denied", events: [{ type: "error", code: "POLICY_DENIED", message: "harness request denied; no permission granted", retryable: false, retryAfterMs: null }] };
      }
      if (method === "account/updated") throw new DomainError(p["authMode"] == null ? "CREDENTIAL_MISSING" : "STALE_BASE", "harness account changed; no automatic login or billing fallback");
      this.scope(p, !method.startsWith("turn/"));
      if (method === "turn/started") {
        const turn = record(p["turn"]);
        if (this.state !== "waiting" || turn["id"] !== this.binding.turnId || turn["status"] !== "inProgress" || !Array.isArray(turn["items"]) || turn["items"].length) throw new DomainError("PROTOCOL_ERROR", "unexpected harness turn start");
        this.state = "running"; return { events: [] };
      }
      if (!["running", "cancelling"].includes(this.state)) throw new DomainError("PROTOCOL_ERROR", "harness event before turn start");
      if (method === "item/started" || method === "item/completed") {
        const item = record(p["item"]), id = text(item["id"]), kind = text(item["type"]);
        if (!["agentMessage", "userMessage", "reasoning"].includes(kind)) throw new DomainError("POLICY_DENIED", "harness action/unknown item is unsupported and cannot authorize execution");
        if (method === "item/started") {
          if (this.items.has(id) || this.items.size >= 32 || kind === "agentMessage" && item["text"] !== "") throw new DomainError("PROTOCOL_ERROR", "duplicate, unbounded or hidden initial harness item");
          this.items.set(id, { type: kind, text: "", completed: false }); return { events: [], ...(kind === "reasoning" ? { metadata: "reasoning_omitted" as const } : {}) };
        }
        const previous = this.items.get(id);
        if (!previous || previous.completed || previous.type !== kind) throw new DomainError("PROTOCOL_ERROR", "unannounced/duplicate harness completion");
        const events: ProviderEvent[] = [];
        if (kind === "agentMessage") {
          if (typeof item["text"] !== "string") throw new DomainError("PROTOCOL_ERROR", "invalid harness final text");
          if (!previous.text && item["text"]) { this.output(item["text"]); events.push({ type: "text_delta", text: item["text"] }); previous.text = item["text"]; }
          else if (previous.text !== item["text"]) throw new DomainError("PROTOCOL_ERROR", "harness final text differs from observed deltas");
        }
        previous.completed = true; return { events };
      }
      if (method === "item/agentMessage/delta") {
        const item = this.items.get(text(p["itemId"]));
        if (!item || item.type !== "agentMessage" || item.completed || typeof p["delta"] !== "string" || p["delta"].length > 16384) throw new DomainError("PROTOCOL_ERROR", "unbound harness text delta");
        this.output(p["delta"]); item.text += p["delta"]; return { events: [{ type: "text_delta", text: p["delta"] }] };
      }
      if (["item/reasoning/summaryTextDelta", "item/reasoning/textDelta", "item/reasoning/summaryPartAdded"].includes(method)) {
        if (this.items.get(text(p["itemId"]))?.type !== "reasoning") throw new DomainError("PROTOCOL_ERROR", "unbound harness reasoning item");
        return { events: [], metadata: "reasoning_omitted" };
      }
      if (method === "thread/tokenUsage/updated") {
        const last = record(record(p["tokenUsage"])["last"]);
        const parse = (n: unknown) => { if (!Number.isSafeInteger(n) || Number(n) < 0) throw new DomainError("PROTOCOL_ERROR", "invalid harness usage"); return Number(n); };
        parse(last["inputTokens"]); parse(last["outputTokens"]);
        const total = record(record(p["tokenUsage"])["total"]), inputTokens = parse(total["inputTokens"]), outputTokens = parse(total["outputTokens"]), baseline = this.binding.usageBaseline;
        if (baseline) {
          if (inputTokens < baseline.inputTokens + (this.usage.inputTokens ?? 0) || outputTokens < baseline.outputTokens + (this.usage.outputTokens ?? 0)) throw new DomainError("PROTOCOL_ERROR", "harness cumulative usage decreased or crossed the pinned baseline");
          this.usage = { inputTokens: inputTokens - baseline.inputTokens, outputTokens: outputTokens - baseline.outputTokens };
        }
        return { events: [] };
      }
      if (method === "error") {
        const code = classifyCodexFailure(record(p["error"])["codexErrorInfo"]); this.state = "failed";
        return { events: [{ type: "error", code, message: "harness inference failed; no retry or fallback performed", retryable: false, retryAfterMs: null }] };
      }
      if (method === "turn/completed") {
        const turn = record(p["turn"]);
        if (turn["id"] !== this.binding.turnId || !Array.isArray(turn["items"]) || turn["itemsView"] !== undefined && turn["itemsView"] !== "full") throw new DomainError("PROTOCOL_ERROR", "invalid/incomplete terminal harness evidence");
        const ids = new Set<string>();
        for (const raw of turn["items"]) {
          const item = record(raw), id = text(item["id"]), previous = this.items.get(id); ids.add(id);
          if (!previous?.completed || previous.type !== item["type"] || previous.type === "agentMessage" && previous.text !== item["text"]) throw new DomainError("POLICY_DENIED", "hidden/unobserved action or altered final harness item");
        }
        if (ids.size !== turn["items"].length || ids.size !== this.items.size) throw new DomainError("PROTOCOL_ERROR", "harness terminal evidence omitted or duplicated observed items");
        if (turn["status"] === "completed" && turn["error"] == null) { this.state = "completed"; return { events: [{ type: "usage", ...this.usage }, { type: "finish", reason: "stop" }] }; }
        const code = turn["status"] === "interrupted" ? "CANCELLED" : turn["status"] === "failed" ? classifyCodexFailure(record(turn["error"])["codexErrorInfo"]) : null;
        if (!code) throw new DomainError("PROTOCOL_ERROR", "unknown harness terminal state");
        this.state = code === "CANCELLED" ? "cancelled" : "failed"; return { events: [{ type: "error", code, message: "harness turn did not complete; no fallback performed", retryable: false, retryAfterMs: null }] };
      }
      throw new DomainError("PROTOCOL_ERROR", "unknown harness notification; no silent event loss");
    } catch (error) { if (!["completed", "cancelled", "failed"].includes(this.state)) this.state = "failed"; if (isDomainError(error)) throw error; throw new DomainError("PROTOCOL_ERROR", "harness event validation failed"); }
  }
  end(): void { if (!["completed", "failed", "cancelled"].includes(this.state)) { this.state = "failed"; throw new DomainError("UNKNOWN_OUTCOME", "harness disconnected without terminal evidence; not replayed"); } }
}
