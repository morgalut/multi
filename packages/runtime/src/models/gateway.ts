import { createHash } from "node:crypto";
import {
  CapabilityState,
  ModelId,
  type ErrorCode,
  type FinishReason,
  type ModelBinding,
  type ModelCapabilities,
  type ModelConnection,
  type ModelInfo,
  type Pricing,
  type Usage,
} from "@agent-studio/contracts";
import { DomainError, isDomainError } from "../domain/errors.js";
import { BoundedWait, UnsettledResponseError } from "../domain/bounded-wait.js";
import type { CredentialVault } from "./credentials.js";
import { isRetryable } from "./errors.js";
import type { AdapterRegistry } from "./registry.js";
import { createHttpTransport, denyAllTransport } from "./transport.js";
import type { AdapterContext, ChatMessage, DiscoveredModel, HttpTransport, ProviderEvent, ProviderToolContext, ToolSpec } from "./types.js";

/**
 * Model gateway (DESIGN §5, ADR 0012). Orchestrates one run against a pinned binding: bounded output,
 * bounded retries of safe failures before any output, explicit fallback only, usage/cost accounting and
 * tool-request validation (never execution). It has no database access: the RuntimeService persists every
 * GatewayEvent it emits in its own transactions (single writer).
 */
export const GATEWAY_LIMITS = Object.freeze({
  /** Upper bound requested from every provider (lowered to the model's reported max when known). */
  maxOutputTokens: 4096,
  /** Hard cap on output characters per run; beyond it the stream is stopped with finish reason "length". */
  maxOutputChars: 200_000,
  /** Tool-call argument JSON is truncated (and marked invalid) above this many characters. */
  maxToolArgumentsChars: 8192,
  /** Retries after the first attempt, per target (ADR 0012: at most 2). */
  maxRetries: 2,
  /** Full-jitter exponential backoff: delay = random() * min(maxMs, baseMs * 2^(n-1)). */
  retryBaseMs: 500,
  retryMaxMs: 8000,
  /** A provider Retry-After above this is not waited for: the failure is surfaced instead. */
  retryAfterCapMs: 30_000,
  /** Wall-clock cap for a capability probe (model listing). */
  probeTimeoutMs: 30_000,
  /** Hard completion bound, matching the existing remote adapter10-minute request cap; only lowerable. */
  streamTimeoutMs: 600_000,
  /** Includes empty/usage/ignored events and EOF reads; above4096-token limits with ample framing margin. */
  maxProviderEvents: 65_536,
  /** Model-list inspection is bounded even when every entry is invalid or a duplicate. */
  maxProbeEntries: 4096,
  /** Provider diagnostics are redacted and cut to this many characters. */
  maxMessageChars: 2048,
});
export type GatewayLimits = { -readonly [K in keyof typeof GATEWAY_LIMITS]: number };

/** Failures for which an explicitly configured fallback may be tried (availability only; never policy). */
const FALLBACK_CODES: ReadonlySet<ErrorCode> = new Set(["PROVIDER_UNAVAILABLE", "RATE_LIMITED"]);

export interface RunTarget {
  readonly connection: ModelConnection;
  readonly binding: ModelBinding;
  readonly info: ModelInfo | null;
}

export interface GatewayRunInput {
  readonly responseFormat?: "json" | Readonly<Record<string, unknown>>;
  readonly primary: RunTarget;
  readonly fallback: RunTarget | null;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ToolSpec[];
  /** Lower per-completion allowance supplied by the bounded application tool loop. */
  readonly maxOutputTokens?: number;
  /** Application scheduler may lower retries so every attempt has its own reservation. */
  readonly maxRetries?: number;
}

export interface ValidatedToolRequest {
  readonly toolCallId: string;
  readonly name: string;
  readonly argumentsJson: string;
  readonly valid: boolean;
  readonly error: string | null;
  /** Ephemeral provider replay data; omitted from persisted/displayed tool-request events. */
  readonly providerContext?: ProviderToolContext;
}

export type GatewayEvent =
  | { readonly type: "text"; readonly text: string }
  | ({ readonly type: "tool_request" } & ValidatedToolRequest)
  | { readonly type: "retry"; readonly attempt: number; readonly delayMs: number; readonly code: ErrorCode }
  | { readonly type: "fallback"; readonly target: RunTarget; readonly reason: ErrorCode };

export interface GatewayOutcome {
  readonly kind: "finished" | "cancelled" | "failed";
  readonly code: ErrorCode | null;
  readonly message: string | null;
  readonly finishReason: FinishReason;
  readonly usage: Usage;
  readonly outputChars: number;
  readonly target: RunTarget;
  readonly usedFallback: boolean;
}

export interface GatewayDeps {
  readonly registry: AdapterRegistry;
  readonly vault: CredentialVault;
  /** Transport factory; defaults to createHttpTransport. The fake kind always gets a deny-all transport. */
  readonly transport?: (connection: ModelConnection) => HttpTransport;
  /** Uniform [0, 1). Injected for deterministic backoff tests. */
  readonly random?: () => number;
  /** Abortable sleep (rejects on abort). Injected for tests. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly limits?: Partial<GatewayLimits>;
  /** Receives unexpected (non-DomainError) failures for diagnostics; messages are redacted first. */
  readonly onInternalError?: (message: string) => void;
}

type AttemptResult =
  | { readonly kind: "finished"; readonly reason: FinishReason }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly code: ErrorCode; readonly message: string; readonly retryable: boolean; readonly retryAfterMs: number | null; readonly produced: boolean };

interface RunState {
  chars: number;
  inputTokens: number | null;
  outputTokens: number | null;
  terminalVerified: boolean;
}

// ---------- pure helpers (exported for tests) ----------

/** JSON with recursively sorted object keys (stable hashing input). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Tri-state normalization: anything not a valid state is "unknown"; limits must be positive integers else null. */
export function normalizeCapabilities(c: Partial<ModelCapabilities> | undefined): ModelCapabilities {
  const st = (v: unknown) => CapabilityState.safeParse(v).data ?? "unknown";
  const lim = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
  return {
    streaming: st(c?.streaming),
    toolCalling: st(c?.toolCalling),
    structuredOutput: st(c?.structuredOutput),
    cancellation: st(c?.cancellation),
    contextTokens: lim(c?.contextTokens),
    maxOutputTokens: lim(c?.maxOutputTokens),
  };
}

export function capabilityVersion(modelId: string, capabilities: ModelCapabilities): string {
  return createHash("sha256").update(canonicalJson({ modelId, capabilities }), "utf8").digest("hex");
}

/** Cost from user-entered prices only. Unknown (no pricing or missing counts) is null, never 0. Rounded up. */
export function computeCostMicroUsd(pricing: Pricing | null, inputTokens: number | null, outputTokens: number | null): number | null {
  if (!pricing || inputTokens === null || outputTokens === null) return null;
  const micro = Math.ceil((inputTokens * pricing.inputPerMTok + outputTokens * pricing.outputPerMTok) / 1_000_000);
  return Number.isSafeInteger(micro) && micro >= 0 && micro <= 1_000_000_000 ? micro : null;
}

/** Full-jitter exponential backoff honoring Retry-After (null => do not retry: provider asked for too long). */
export function backoffDelayMs(retry: number, retryAfterMs: number | null, random: () => number, limits: Pick<GatewayLimits, "retryBaseMs" | "retryMaxMs" | "retryAfterCapMs">): number | null {
  const ceiling = Math.min(limits.retryMaxMs, limits.retryBaseMs * 2 ** Math.max(0, retry - 1));
  const r = Math.min(Math.max(random(), 0), 1);
  const jitter = Math.floor(r * ceiling);
  if (retryAfterMs === null) return jitter;
  if (retryAfterMs > limits.retryAfterCapMs) return null;
  return Math.max(Math.ceil(retryAfterMs), jitter);
}

/** Null if the fallback is allowed; otherwise the reason. Never widens egress (local_only -> cloud_allowed). */
export function fallbackRefusal(primary: Pick<ModelConnection, "dataPolicy">, fallback: Pick<ModelConnection, "dataPolicy">): string | null {
  if (primary.dataPolicy === "local_only" && fallback.dataPolicy !== "local_only") {
    return "a local_only model cannot fall back to a cloud_allowed connection";
  }
  return null;
}

/** Slices at a UTF-16 boundary (never splits a surrogate pair). */
export function safeSlice(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const c = text.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return text.slice(0, Math.max(0, end));
}

const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Validates (never executes) a provider tool request. valid <=> name ok AND arguments parse to a JSON object. */
export function validateToolRequest(
  ev: Extract<ProviderEvent, { type: "tool_request" }>,
  maxArgsChars: number,
  scrub: (s: string) => string = (s) => s,
): ValidatedToolRequest {
  const name = safeSlice(scrub(ev.name), 256);
  const toolCallId = safeSlice(scrub(ev.id), 256);
  const raw = scrub(ev.argumentsJson);
  let valid = true;
  let error: string | null = null;
  let argumentsJson = raw;
  if (raw.length > maxArgsChars) {
    argumentsJson = safeSlice(raw, maxArgsChars);
    valid = false;
    error = `arguments exceed ${maxArgsChars} characters (truncated)`;
  } else {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        valid = false;
        error = "arguments are not a JSON object";
      }
    } catch {
      valid = false;
      error = "arguments are not valid JSON";
    }
  }
  if (valid && !TOOL_NAME.test(ev.name)) {
    valid = false;
    error = "invalid tool name";
  }
  if (valid && !ev.valid) {
    // The adapter saw a problem we cannot (e.g. fragment assembly); stay conservative.
    valid = false;
    error = safeSlice(scrub(ev.error ?? "adapter marked the tool request invalid"), 1024);
  }
  const context = ev.providerContext;
  if (context && (context.kind !== "gemini" || !/^[\x21-\x7e]{1,8192}$/.test(context.thoughtSignature)
    || context.thoughtSignature !== scrub(context.thoughtSignature))) {
    valid = false; error = "unsupported provider replay context";
  }
  return { toolCallId, name, argumentsJson, valid, error, ...(context && valid ? { providerContext: context } : {}) };
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DomainError("CANCELLED", "cancelled"));
    const onAbort = () => {
      clearTimeout(t);
      reject(new DomainError("CANCELLED", "cancelled"));
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export class ModelGateway {
  readonly limits: GatewayLimits;
  private readonly random: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(private readonly deps: GatewayDeps) {
    this.limits = { ...GATEWAY_LIMITS, ...deps.limits };
    for (const key of ["streamTimeoutMs", "maxProviderEvents", "maxProbeEntries", "probeTimeoutMs"] as const) if (!Number.isSafeInteger(this.limits[key]) || this.limits[key] < 1 || this.limits[key] > GATEWAY_LIMITS[key]) throw new DomainError("INVALID_MESSAGE", "invalid bounded model stream/list limit");
    this.random = deps.random ?? Math.random;
    this.sleep = deps.sleep ?? defaultSleep;
  }

  get registry(): AdapterRegistry {
    return this.deps.registry;
  }

  get vault(): CredentialVault {
    return this.deps.vault;
  }

  /** Redacted, bounded diagnostic text. */
  scrub(message: string): string {
    return safeSlice(this.deps.vault.redact(message), this.limits.maxMessageChars);
  }

  /** Trusted human model-management port; shares the existing egress/credential transport. */
  managementTransport(connection: ModelConnection): HttpTransport { return this.context(connection).http; }

  private context(connection: ModelConnection): AdapterContext {
    const http =
      connection.kind === "fake" ? denyAllTransport : (this.deps.transport ?? ((c: ModelConnection) => createHttpTransport(c, this.deps.vault)))(connection);
    return { connection, http };
  }

  /** Lists models of one connection and normalizes capabilities (tri-state; missing => unknown). */
  async probe(connection: ModelConnection, probedAt: string, signal?: AbortSignal): Promise<ModelInfo[]> {
    const adapter = this.deps.registry.get(connection.kind);
    const deadline = Date.now() + this.limits.probeTimeoutMs;
    const timeout = AbortSignal.timeout(this.limits.probeTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let discovered: DiscoveredModel[];
    const wait = new BoundedWait(combined, 100, 1);
    try {
      if (combined.aborted) throw new DomainError("CANCELLED", "model listing cancelled before dispatch");
      discovered = await wait.run(() => { const context = this.context(connection); if (combined.aborted) throw new DomainError("CANCELLED", "model listing cancelled before dispatch"); return adapter.listModels(context, combined); });
      if (combined.aborted || Date.now() >= deadline) throw new DomainError(timeout.aborted || Date.now() >= deadline ? "UNKNOWN_OUTCOME" : "CANCELLED", "model listing ended after cancellation/deadline; results discarded");
    } catch (e) {
      if (isDomainError(e)) throw new DomainError(e.code, this.scrub(e.message));
      this.deps.onInternalError?.(this.scrub(`probe of ${connection.id} failed: ${e instanceof Error ? e.message : String(e)}`));
      throw new DomainError("PROVIDER_UNAVAILABLE", "model listing failed");
    } finally { wait.dispose(); }
    if (Array.isArray(discovered) && discovered.length > this.limits.maxProbeEntries) throw new DomainError("BUDGET_EXCEEDED", "model listing exceeds bounded inspection work");
    const seen = new Set<string>();
    const out: ModelInfo[] = [];
    for (const d of Array.isArray(discovered) ? discovered : []) {
      if (out.length >= 500) break;
      const id = ModelId.safeParse(d?.modelId);
      if (!id.success || seen.has(id.data)) continue;
      seen.add(id.data);
      const capabilities = normalizeCapabilities(d.capabilities);
      const label = typeof d.displayName === "string" && d.displayName.trim() !== "" ? d.displayName.trim() : id.data;
      out.push({
        connectionId: connection.id,
        modelId: id.data,
        displayName: safeSlice(this.deps.vault.redactKnown(label), 128) || "model",
        capabilities,
        capabilityVersion: capabilityVersion(id.data, capabilities),
        probedAt,
      });
    }
    return out;
  }

  /** Runs one completion with bounded retries and an explicit fallback. `emit` must persist synchronously. */
  async run(input: GatewayRunInput, signal: AbortSignal, emit: (e: GatewayEvent) => void): Promise<GatewayOutcome> {
    let target = input.primary;
    let usedFallback = false;
    let retries = 0;
    const state: RunState = { chars: 0, inputTokens: null, outputTokens: null, terminalVerified: false };
    const done = (kind: GatewayOutcome["kind"], finishReason: FinishReason, code: ErrorCode | null = null, message: string | null = null): GatewayOutcome => ({
      kind,
      code,
      message,
      finishReason,
      outputChars: state.chars,
      target,
      usedFallback,
      usage: {
        inputTokens: state.inputTokens,
        outputTokens: state.outputTokens,
        costMicroUsd: kind !== "finished" || !state.terminalVerified ? null : computeCostMicroUsd(target.connection.pricing, state.inputTokens, state.outputTokens),
        billing: target.connection.billing,
      },
    });
    for (;;) {
      if (signal.aborted) return done("cancelled", "cancelled");
      const r = await this.attempt(target, input, signal, emit, state);
      if (r.kind === "finished") return done("finished", r.reason);
      if (r.kind === "cancelled") return done("cancelled", "cancelled");
      if (!r.produced && r.retryable && retries < Math.max(0, Math.min(this.limits.maxRetries, input.maxRetries ?? this.limits.maxRetries))) {
        const delayMs = backoffDelayMs(retries + 1, r.retryAfterMs, this.random, this.limits);
        if (delayMs !== null) {
          retries++;
          emit({ type: "retry", attempt: retries, delayMs, code: r.code });
          try {
            await this.sleep(delayMs, signal);
          } catch {
            return done("cancelled", "cancelled");
          }
          continue;
        }
      }
      if (!r.produced && !usedFallback && input.fallback && FALLBACK_CODES.has(r.code) && fallbackRefusal(input.primary.connection, input.fallback.connection) === null) {
        usedFallback = true;
        retries = 0;
        target = input.fallback;
        state.inputTokens = null;
        state.outputTokens = null; state.terminalVerified = false;
        emit({ type: "fallback", target, reason: r.code });
        continue;
      }
      return done("failed", "error", r.code, r.message);
    }
  }

  private async attempt(target: RunTarget, input: GatewayRunInput, signal: AbortSignal, emit: (e: GatewayEvent) => void, state: RunState): Promise<AttemptResult> {
    const vault = this.deps.vault;
    let produced = false;
    const failed = (code: ErrorCode, message: string, retryable: boolean, retryAfterMs: number | null): AttemptResult => ({
      kind: "failed",
      code,
      message: this.scrub(message),
      retryable: retryable && !produced,
      retryAfterMs: retryAfterMs !== null && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : null,
      produced,
    });
    const reported = target.info?.capabilities.maxOutputTokens ?? null;
    if (input.tools?.length && target.info?.capabilities.toolCalling !== "supported") {
      return failed("CAPABILITY_UNSUPPORTED", "model tool calling is not verified for this capability version", false, null);
    }
    if (input.maxOutputTokens !== undefined && (!Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens < 1)) {
      return failed("INVALID_MESSAGE", "invalid completion token allowance", false, null);
    }
    const maxOutputTokens = Math.max(1, Math.min(this.limits.maxOutputTokens, reported ?? Number.MAX_SAFE_INTEGER, input.maxOutputTokens ?? this.limits.maxOutputTokens));
    const local = new AbortController();
    let timedOut = false, iterator: AsyncIterator<ProviderEvent> | undefined;
    const wait = new BoundedWait(local.signal, 100, this.limits.maxProviderEvents);
    const onAbort = () => local.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const deadline = Date.now() + this.limits.streamTimeoutMs;
    const timer = setTimeout(() => { timedOut = true; local.abort(); }, this.limits.streamTimeoutMs);
    const unknown = () => failed("UNKNOWN_OUTCOME", "Model response did not settle within its local bound; remote outcome/usage remain unverified. No retry or fallback.", false, null);
    const usage = (ev: Extract<ProviderEvent, { type: "usage" }>) => {
      const n = (v: number | null) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
      state.inputTokens = n(ev.inputTokens) ?? state.inputTokens; state.outputTokens = n(ev.outputTokens) ?? state.outputTokens;
    };
    try {
      if (signal.aborted) return { kind: "cancelled" };
      const adapter = this.deps.registry.get(target.connection.kind), context = this.context(target.connection);
      if (signal.aborted) return { kind: "cancelled" };
      const stream = adapter.stream(context, { modelId: target.binding.modelId, messages: input.messages, maxOutputTokens,
        ...(input.tools?.length ? { tools: input.tools } : {}), ...(input.responseFormat ? {responseFormat:input.responseFormat} : {}) }, local.signal);
      if (signal.aborted) return { kind: "cancelled" };
      iterator = stream[Symbol.asyncIterator]();
      let pulled = false;
      for (;;) {
        if (!local.signal.aborted && Date.now() >= deadline) { timedOut = true; local.abort(); }
        const next = await wait.run(() => { if (!pulled && local.signal.aborted) throw new DomainError(timedOut ? "UNKNOWN_OUTCOME" : "CANCELLED", "model stopped before initial stream dispatch"); pulled = true; return iterator!.next(); });
        if (!local.signal.aborted && Date.now() >= deadline) { timedOut = true; local.abort(); }
        if (next.done) {
          if (timedOut) return unknown();
          if (signal.aborted) return { kind: "cancelled" };
          return failed("UNKNOWN_OUTCOME", "provider stream ended without a verified finish event; no retry or fallback", false, null);
        }
        const ev = next.value;
        if (local.signal.aborted) {
          if (ev.type === "usage") usage(ev);
          if (ev.type === "finish" || ev.type === "error") return timedOut ? unknown() : { kind: "cancelled" };
          continue;
        }
        switch (ev.type) {
          case "text_delta": {
            produced = true;
            const text = vault.redactKnown(ev.text);
            const room = this.limits.maxOutputChars - state.chars;
            if (text.length > room) {
              const part = safeSlice(text, room);
              if (part.length > 0) emit({ type: "text", text: part });
              state.chars += part.length;
              return { kind: "finished", reason: "length" };
            }
            if (text.length > 0) emit({ type: "text", text });
            state.chars += text.length;
            break;
          }
          case "tool_request": {
            produced = true;
            const checked = validateToolRequest(ev, this.limits.maxToolArgumentsChars, (s) => vault.redactKnown(s));
            const context = checked.providerContext;
            if (context && (target.connection.kind !== context.kind || target.connection.id !== context.connectionId || target.binding.modelId !== context.modelId)) {
              emit({ type: "tool_request", toolCallId: checked.toolCallId, name: checked.name, argumentsJson: checked.argumentsJson,
                valid: false, error: "provider replay scope does not match the pinned model" });
            } else emit({ type: "tool_request", ...checked });
            break;
          }
          case "usage": {
            produced = true;
            usage(ev);
            break;
          }
          case "finish":
            state.terminalVerified = true; return { kind: "finished", reason: ev.reason };
          case "error":
            if (ev.code === "CANCELLED") return { kind: "cancelled" };
            return failed(ev.code, ev.message, ev.retryable, ev.retryAfterMs);
          default:
            break; // Unknown event shapes from an adapter are ignored (provider output is untrusted).
        }
      }
    } catch (e) {
      if (timedOut || e instanceof UnsettledResponseError) return unknown();
      if (isDomainError(e) && e.code === "BUDGET_EXCEEDED") return failed(e.code, e.message, false, null);
      if (signal.aborted || (isDomainError(e) && e.code === "CANCELLED")) return { kind: "cancelled" };
      if (isDomainError(e)) return failed(e.code, e.message, isRetryable(e), isRetryable(e) ? e.retryAfterMs : null);
      this.deps.onInternalError?.(this.scrub(`provider stream failed: ${e instanceof Error ? e.message : String(e)}`));
      return failed("PROVIDER_UNAVAILABLE", "model stream failed", false, null);
    } finally {
      clearTimeout(timer); signal.removeEventListener("abort", onAbort); wait.dispose(); local.abort();
      // return() can itself ignore abort forever. Invoke once, consume late rejection, never await it.
      try { const closing = iterator?.return?.(); if (closing) void Promise.resolve(closing).catch(() => {}); } catch { /* Remote cleanup is not confirmed by local termination. */ }
    }
  }
}
