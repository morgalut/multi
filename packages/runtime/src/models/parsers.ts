import { ModelId, type ErrorCode, type ModelCapabilities } from "@agent-studio/contracts";
import { DomainError, isDomainError } from "../domain/errors.js";
import type { DiscoveredModel, HttpResponse, ProviderEvent } from "./types.js";

/**
 * Bounded wire parsers and shared helpers for provider adapters (ADR 0012). Everything here treats provider
 * bytes as untrusted: every buffer is capped, every message is bounded and redacted, nothing is echoed raw.
 */

/** A provider failure that retrying cannot fix: wire-format/bound violations, missing configuration. */
export class PermanentProviderError extends DomainError {
  constructor(message: string) {
    super("PROVIDER_UNAVAILABLE", message);
    this.name = "PermanentProviderError";
  }
}

export interface StreamLimits {
  /** Max characters in one line (SSE or NDJSON). */
  readonly maxLineChars?: number;
  /** Max characters of accumulated `data:` in one SSE event. */
  readonly maxEventChars?: number;
}
const DEFAULT_MAX_LINE = 1024 * 1024;
const DEFAULT_MAX_EVENT = 4 * 1024 * 1024;

/**
 * Splits UTF-8 bytes into lines at LF, CRLF or CR. Chunk boundaries may fall anywhere, including between CR
 * and LF and inside a multibyte sequence (TextDecoder streaming mode). A leading BOM is dropped.
 */
class LineSplitter {
  private readonly decoder = new TextDecoder("utf-8");
  private pending = "";
  private skipLf = false;
  constructor(private readonly maxLine: number) {}

  push(bytes: Uint8Array): string[] {
    return this.split(this.decoder.decode(bytes, { stream: true }));
  }

  end(): string[] {
    const lines = this.split(this.decoder.decode());
    if (this.pending.length > 0) lines.push(this.pending);
    this.pending = "";
    return lines;
  }

  private split(text: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 10 && this.skipLf && i === start && this.pending.length === 0) {
        // LF completing a CRLF whose CR ended the previous segment.
        this.skipLf = false;
        start = i + 1;
        continue;
      }
      this.skipLf = false;
      if (ch === 10 || ch === 13) {
        lines.push(this.pending + text.slice(start, i));
        this.pending = "";
        if (ch === 13) {
          if (i + 1 < text.length) {
            if (text.charCodeAt(i + 1) === 10) i++;
          } else {
            this.skipLf = true;
          }
        }
        start = i + 1;
      }
    }
    this.pending += text.slice(start);
    if (this.pending.length > this.maxLine) throw new PermanentProviderError("provider stream line exceeds the size limit");
    return lines;
  }
}

export interface SseEvent {
  /** Event name; "message" when the server sent no `event:` field. */
  readonly event: string;
  readonly data: string;
}

/** Incremental, bounded Server-Sent Events parser (WHATWG event-stream format). */
export class SseParser {
  private readonly lines: LineSplitter;
  private readonly maxEvent: number;
  private eventName = "";
  private data: string[] = [];
  private dataChars = 0;

  constructor(limits: StreamLimits = {}) {
    this.lines = new LineSplitter(limits.maxLineChars ?? DEFAULT_MAX_LINE);
    this.maxEvent = limits.maxEventChars ?? DEFAULT_MAX_EVENT;
  }

  push(bytes: Uint8Array): SseEvent[] {
    return this.handle(this.lines.push(bytes), false);
  }

  /** Flushes the decoder; a final event lacking its blank-line terminator is still dispatched (lenient). */
  end(): SseEvent[] {
    return this.handle(this.lines.end(), true);
  }

  private handle(lines: string[], final: boolean): SseEvent[] {
    const out: SseEvent[] = [];
    for (const line of lines) {
      if (line === "") {
        this.dispatch(out);
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") {
        this.dataChars += value.length + 1;
        if (this.dataChars > this.maxEvent) throw new PermanentProviderError("provider stream event exceeds the size limit");
        this.data.push(value);
      } else if (field === "event") {
        this.eventName = value;
      }
      // `id`, `retry` and unknown fields are ignored: adapters never reconnect.
    }
    if (final) this.dispatch(out);
    return out;
  }

  private dispatch(out: SseEvent[]): void {
    if (this.data.length > 0) out.push({ event: this.eventName || "message", data: this.data.join("\n") });
    this.eventName = "";
    this.data = [];
    this.dataChars = 0;
  }
}

/** Incremental, bounded newline-delimited JSON line splitter; blank lines are skipped. */
export class NdjsonParser {
  private readonly lines: LineSplitter;
  constructor(limits: StreamLimits = {}) {
    this.lines = new LineSplitter(limits.maxLineChars ?? DEFAULT_MAX_LINE);
  }
  push(bytes: Uint8Array): string[] {
    return this.lines.push(bytes).filter((l) => l.trim() !== "");
  }
  end(): string[] {
    return this.lines.end().filter((l) => l.trim() !== "");
  }
}

export async function* sseEvents(body: AsyncIterable<Uint8Array>, limits?: StreamLimits): AsyncGenerator<SseEvent> {
  const p = new SseParser(limits);
  for await (const chunk of body) yield* p.push(chunk);
  yield* p.end();
}

export async function* ndjsonLines(body: AsyncIterable<Uint8Array>, limits?: StreamLimits): AsyncGenerator<string> {
  const p = new NdjsonParser(limits);
  for await (const chunk of body) yield* p.push(chunk);
  yield* p.end();
}

/** Parses one JSON stream record; malformed provider JSON is a protocol error (not retryable). */
export function parseJsonRecord(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PermanentProviderError("provider sent a malformed stream record");
  }
}

// ---------------------------------------------------------------------------------------------------------
// Untrusted-JSON accessors
// ---------------------------------------------------------------------------------------------------------

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const obj = (v: unknown): Json | undefined => (isObject(v) ? v : undefined);
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Non-negative safe integer or null. */
export function count(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}
/** Positive token limit within a sane bound, else undefined (absent => unknown). */
export function tokenLimit(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= 1_000_000_000 ? v : undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Messages, errors and retry hints
// ---------------------------------------------------------------------------------------------------------

export const MAX_MESSAGE_CHARS = 512;
const REDACTIONS: readonly RegExp[] = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_*-]+/g, // OpenAI/Anthropic/OpenRouter-style keys (incl. masked echoes)
  /\bAIza[A-Za-z0-9_-]+/g, // Google API keys
  /\bBearer\s+\S+/gi,
  /[A-Za-z0-9_+/=-]{32,}/g, // any other long opaque token
];

/** Strips control characters, redacts key-like tokens and caps length. Used for every provider-derived string. */
export function boundedProviderMessage(raw: string): string {
  let s = stripControls(raw.slice(0, 4096));
  for (const re of REDACTIONS) s = s.replace(re, "[redacted]");
  s = s.replace(/\s+/g, " ").trim();
  return s.length > MAX_MESSAGE_CHARS ? `${s.slice(0, MAX_MESSAGE_CHARS - 1)}…` : s;
}

/** Replaces C0/C1 control characters (incl. ESC, NUL, CR/LF) with spaces. */
function stripControls(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 0x20 || (c >= 0x7f && c <= 0x9f) ? " " : ch;
  }
  return out;
}

const MAX_RETRY_AFTER_MS = 86_400_000;

/** Retry-After as delta-seconds or HTTP-date (RFC 9110 §10.2.3) → ms from `nowMs`; invalid → null. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Math.min(Number(v) * 1000, MAX_RETRY_AFTER_MS);
  if (!/[A-Za-z]/.test(v)) return null;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(at - nowMs, 0), MAX_RETRY_AFTER_MS);
}

/** Extracts `type: message` from the common provider error envelopes; null if none. */
export function providerErrorDetail(body: unknown): string | null {
  if (!isObject(body)) return null;
  const e = body["error"];
  if (typeof e === "string") return e;
  if (!isObject(e)) return null;
  const type = str(e["type"]) ?? str(e["status"]) ?? str(e["code"]);
  const message = str(e["message"]);
  if (type && message) return `${type}: ${message}`;
  return message ?? type ?? null;
}

/** Classifies a provider error `type`/`status` string found in a body or stream. */
export function classifyProviderError(type: string | undefined): { code: ErrorCode; transient: boolean } {
  switch (type) {
    case "rate_limit_error":
    case "rate_limit_exceeded":
    case "RESOURCE_EXHAUSTED":
      return { code: "RATE_LIMITED", transient: true };
    case "authentication_error":
    case "permission_error":
    case "invalid_api_key":
    case "UNAUTHENTICATED":
    case "PERMISSION_DENIED":
      return { code: "CREDENTIAL_MISSING", transient: false };
    case "overloaded_error":
    case "api_error":
    case "server_error":
    case "INTERNAL":
    case "UNAVAILABLE":
    case "DEADLINE_EXCEEDED":
      return { code: "PROVIDER_UNAVAILABLE", transient: true };
    default:
      return { code: "PROVIDER_UNAVAILABLE", transient: false };
  }
}

/** In-stream error record → error event (the stream guard clears `retryable` once output has started). */
export function inStreamError(body: unknown): ProviderEvent & { type: "error" } {
  const e = isObject(body) ? body["error"] : undefined;
  const type = isObject(e) ? (str(e["type"]) ?? str(e["status"]) ?? str(e["code"])) : undefined;
  const { code, transient } = classifyProviderError(type);
  const detail = providerErrorDetail(body);
  return { type: "error", code, message: boundedProviderMessage(detail ?? "provider reported a stream error"), retryable: transient, retryAfterMs: null };
}

const ERROR_BODY_MAX_BYTES = 16 * 1024;

export interface HttpErrorInfo {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;
}

/**
 * Maps a non-2xx response: 429 → RATE_LIMITED (retryable, Retry-After honoured); 5xx/529 → PROVIDER_UNAVAILABLE
 * (retryable); 401/403 → CREDENTIAL_MISSING; other 4xx → PROVIDER_UNAVAILABLE (not retryable). The message
 * carries only the status and the provider's error type/message, never a raw body or any header.
 * `credentialHint` lets an adapter recognise provider-specific invalid-key responses (e.g. Gemini 400).
 */
export async function httpError(res: HttpResponse, credentialHint?: (body: unknown) => boolean): Promise<HttpErrorInfo> {
  let body: unknown;
  try {
    body = JSON.parse(await res.text(ERROR_BODY_MAX_BYTES)) as unknown;
  } catch (e) {
    if (isDomainError(e) && e.code === "CANCELLED") throw e;
    body = null; // non-JSON or oversized bodies are never echoed
  }
  const detail = providerErrorDetail(body);
  const message = boundedProviderMessage(detail ? `HTTP ${res.status}: ${detail}` : `HTTP ${res.status}`);
  const s = res.status;
  let code: ErrorCode;
  let retryable = false;
  if (s === 429) {
    code = "RATE_LIMITED";
    retryable = true;
  } else if (s >= 500) {
    code = "PROVIDER_UNAVAILABLE";
    retryable = true;
  } else if (s === 401 || s === 403 || (credentialHint?.(body) ?? false)) {
    code = "CREDENTIAL_MISSING";
  } else {
    code = "PROVIDER_UNAVAILABLE";
  }
  const retryAfterMs = retryable ? (parseRetryAfter(res.header("retry-after"), Date.now()) ?? googleRetryDelay(body)) : null;
  return { code, message, retryable, retryAfterMs };
}

/** google.rpc.RetryInfo `retryDelay` ("17s", "1.5s") in an error body's details, as ms. */
function googleRetryDelay(body: unknown): number | null {
  const e = isObject(body) ? obj(body["error"]) : undefined;
  for (const d of arr(e?.["details"])) {
    const delay = isObject(d) && str(d["@type"])?.endsWith("google.rpc.RetryInfo") ? str(d["retryDelay"]) : undefined;
    const m = delay ? /^(\d{1,7})(?:\.(\d{1,9}))?s$/.exec(delay) : null;
    if (m) return Math.min(Math.round(Number(`${m[1]}.${m[2] ?? "0"}`) * 1000), MAX_RETRY_AFTER_MS);
  }
  return null;
}

export const isOk = (status: number): boolean => status >= 200 && status < 300;

// ---------------------------------------------------------------------------------------------------------
// Tool requests
// ---------------------------------------------------------------------------------------------------------

export const MAX_TOOL_ARGUMENT_CHARS = 256 * 1024;
const MAX_TOOL_FIELD_CHARS = 256;

/** Builds a tool_request; argument text is kept (bounded) even when it is not a valid JSON object. */
export function toolRequestEvent(id: string, name: string, argumentsJson: string): ProviderEvent & { type: "tool_request" } {
  const safeId = id.slice(0, MAX_TOOL_FIELD_CHARS);
  const safeName = name.slice(0, MAX_TOOL_FIELD_CHARS);
  if (argumentsJson.length > MAX_TOOL_ARGUMENT_CHARS) {
    return { type: "tool_request", id: safeId, name: safeName, argumentsJson: argumentsJson.slice(0, MAX_TOOL_ARGUMENT_CHARS), valid: false, error: "arguments exceed size limit" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson) as unknown;
  } catch {
    return { type: "tool_request", id: safeId, name: safeName, argumentsJson, valid: false, error: "arguments are not valid JSON" };
  }
  if (!isObject(parsed)) return { type: "tool_request", id: safeId, name: safeName, argumentsJson, valid: false, error: "arguments must be a JSON object" };
  if (safeName === "") return { type: "tool_request", id: safeId, name: safeName, argumentsJson, valid: false, error: "tool call has no name" };
  return { type: "tool_request", id: safeId, name: safeName, argumentsJson, valid: true, error: null };
}

/** Appends a streamed fragment without growing past the bound (the overflow marker keeps it invalid). */
export function appendBounded(current: string, fragment: string): string {
  if (current.length > MAX_TOOL_ARGUMENT_CHARS) return current;
  return (current + fragment).slice(0, MAX_TOOL_ARGUMENT_CHARS + 1);
}

// ---------------------------------------------------------------------------------------------------------
// Stream guard
// ---------------------------------------------------------------------------------------------------------

export const cancelled = (): DomainError => new DomainError("CANCELLED", "model request cancelled");

/**
 * Enforces the ProviderAdapter stream contract around an adapter's raw event generator:
 *  - exactly one terminal (`finish` | `error`) event, always last; anything after it is dropped;
 *  - abort => throws CANCELLED (no terminal event);
 *  - thrown DomainErrors become one error event; other exceptions a generic, non-echoing one;
 *  - an error is retryable only if no text/tool output was emitted yet;
 *  - a stream that ends without a terminal event yields PROVIDER_UNAVAILABLE.
 */
export async function* guardStream(signal: AbortSignal, inner: () => AsyncIterable<ProviderEvent>): AsyncGenerator<ProviderEvent> {
  if (signal.aborted) throw cancelled();
  let output = false;
  const iterator = inner()[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      let step: IteratorResult<ProviderEvent>;
      try {
        step = await iterator.next();
      } catch (e) {
        finished = true;
        if (signal.aborted || (isDomainError(e) && e.code === "CANCELLED")) throw cancelled();
        yield failureEvent(e, output);
        return;
      }
      if (signal.aborted) throw cancelled();
      if (step.done) {
        finished = true;
        yield { type: "error", code: "PROVIDER_UNAVAILABLE", message: "provider stream ended without a finish event", retryable: !output, retryAfterMs: null };
        return;
      }
      const ev = step.value;
      if (ev.type === "error") {
        yield output ? { ...ev, retryable: false, retryAfterMs: null } : ev;
        return;
      }
      if (ev.type === "finish") {
        yield ev;
        return;
      }
      if (ev.type === "text_delta" || ev.type === "tool_request") output = true;
      yield ev;
    }
  } finally {
    // Releases the response body (closes the connection) on early return, error or consumer break.
    if (!finished) await iterator.return?.();
  }
}

function failureEvent(e: unknown, output: boolean): ProviderEvent {
  if (isDomainError(e)) {
    const transient = !(e instanceof PermanentProviderError) && (e.code === "PROVIDER_UNAVAILABLE" || e.code === "RATE_LIMITED");
    return { type: "error", code: e.code, message: boundedProviderMessage(e.message), retryable: transient && !output, retryAfterMs: null };
  }
  return { type: "error", code: "PROVIDER_UNAVAILABLE", message: "provider stream failed", retryable: false, retryAfterMs: null };
}

// ---------------------------------------------------------------------------------------------------------
// URLs, timeouts, listing helpers
// ---------------------------------------------------------------------------------------------------------

export const LIST_TIMEOUT_MS = 30_000;
export const STREAM_TIMEOUT_MS = 10 * 60_000;
export const LIST_MAX_BYTES = 8 * 1024 * 1024;
export const MAX_LIST_PAGES = 20;
export const MAX_MODELS = 500;

/** Joins the connection base URL (trailing slashes ignored) with an absolute path. Null base fails closed. */
export function endpoint(baseUrl: string | null, path: string): string {
  if (baseUrl === null || baseUrl.trim() === "") throw new PermanentProviderError("connection has no base URL");
  return baseUrl.replace(/\/+$/, "") + path;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

/** Reads a bounded JSON listing body; non-2xx maps to a DomainError with the same codes as streams. */
export async function readListing(res: HttpResponse, credentialHint?: (body: unknown) => boolean): Promise<unknown> {
  if (!isOk(res.status)) {
    const info = await httpError(res, credentialHint);
    throw new DomainError(info.code, info.message);
  }
  const text = await res.text(LIST_MAX_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PermanentProviderError("provider returned a malformed model listing");
  }
}

/** Validates an untrusted listing entry; returns null if the id is unusable. */
export function discovered(modelId: unknown, displayName: unknown, capabilities: Partial<ModelCapabilities>): DiscoveredModel | null {
  const id = str(modelId);
  if (id === undefined || !ModelId.safeParse(id).success) return null;
  const name = boundedProviderLabel(str(displayName) ?? "") || id.slice(0, 128);
  return { modelId: id, displayName: name, capabilities };
}

function boundedProviderLabel(raw: string): string {
  return stripControls(raw).replace(/\s+/g, " ").trim().slice(0, 128).trim();
}

/** Dedupes by id and caps the count (contract: ≤ 500 models per probe). */
export function capModels(models: Iterable<DiscoveredModel | null>): DiscoveredModel[] {
  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];
  for (const m of models) {
    if (m === null || seen.has(m.modelId)) continue;
    seen.add(m.modelId);
    out.push(m);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}
