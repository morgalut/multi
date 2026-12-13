/** Bounded Codex JSONL codec only; no IO, command, network, credential or authorization capability. */
import { DomainError } from "../../domain/errors.js";
export type HarnessId = number | string;
export type HarnessMessage = { id: HarnessId; result: unknown } | { id: HarnessId; error: { code: number; message: string; data?: unknown } } | { method: string; params: unknown; id?: HarnessId };
const fail = (): never => { throw new DomainError("PROTOCOL_ERROR", "external harness frame failed bounded protocol validation"); };
function validate(value: unknown): HarnessMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }]; let nodes = 0, stringBytes = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (++nodes > 8192 || item.depth > 32) return fail();
    if (typeof item.value === "string") stringBytes += Buffer.byteLength(item.value);
    if (stringBytes > 256 * 1024) return fail();
    if (Array.isArray(item.value)) {
      if (item.value.length + nodes + stack.length > 8192) return fail();
      for (const child of item.value) stack.push({ value: child, depth: item.depth + 1 });
    } else if (item.value && typeof item.value === "object") for (const key in item.value) {
      if (!Object.hasOwn(item.value, key)) continue;
      stringBytes += Buffer.byteLength(key);
      if (stringBytes > 256 * 1024 || nodes + stack.length >= 8192) return fail();
      stack.push({ value: (item.value as Record<string, unknown>)[key], depth: item.depth + 1 });
    }
  }
  const m = value as Record<string, unknown>, hasId = Object.hasOwn(m, "id");
  if (hasId && !(typeof m["id"] === "string" && m["id"].length > 0 && m["id"].length <= 128 || typeof m["id"] === "number" && Number.isSafeInteger(m["id"]) && m["id"] >= 0)) return fail();
  const allowed = new Set(["id", "method", "params", "result", "error", "emittedAtMs"]);
  if (Object.keys(m).some(k => !allowed.has(k))) return fail();
  if (Object.hasOwn(m, "emittedAtMs") && (hasId || !Object.hasOwn(m, "method") || m["emittedAtMs"] !== null && (!Number.isSafeInteger(m["emittedAtMs"]) || Number(m["emittedAtMs"]) < 0))) return fail();
  if (Object.hasOwn(m, "method")) {
    if (typeof m["method"] !== "string" || !/^[A-Za-z][A-Za-z0-9_./-]{0,127}$/.test(m["method"]) || Object.hasOwn(m, "result") || Object.hasOwn(m, "error")) return fail();
    return { ...(hasId ? { id: m["id"] as HarnessId } : {}), method: m["method"], params: m["params"] ?? {} };
  }
  if (!hasId || Object.hasOwn(m, "params") || Object.hasOwn(m, "result") === Object.hasOwn(m, "error")) return fail();
  if (Object.hasOwn(m, "error")) {
    const error = m["error"] as Record<string, unknown> | null;
    if (!error || typeof error !== "object" || Array.isArray(error) || !Number.isSafeInteger(error["code"]) || typeof error["message"] !== "string" || error["message"].length > 4096) return fail();
  }
  return m as HarnessMessage;
}
export class HarnessJsonlDecoder {
  private readonly bytes: Uint8Array;
  private used = 0;
  private stopped = false;
  constructor(private readonly limits = { maxFrameBytes: 256 * 1024, maxFramesPerPush: 256 }) {
    if (!Number.isSafeInteger(limits.maxFrameBytes) || limits.maxFrameBytes < 1 || limits.maxFrameBytes > 256 * 1024 || !Number.isSafeInteger(limits.maxFramesPerPush) || limits.maxFramesPerPush < 1 || limits.maxFramesPerPush > 256) throw new DomainError("INVALID_MESSAGE", "invalid harness decoder limits");
    this.bytes = new Uint8Array(limits.maxFrameBytes);
  }
  push(chunk: Uint8Array): HarnessMessage[] {
    if (this.stopped) return fail();
    if (chunk.byteLength > 1024 * 1024) { this.close(); return fail(); }
    const result: HarnessMessage[] = [];
    try {
      for (const byte of chunk) {
        if (byte === 10) {
          if (!this.used || result.length >= this.limits.maxFramesPerPush) return fail();
          const text = new TextDecoder("utf-8", { fatal: true }).decode(this.bytes.subarray(0, this.used)); this.used = 0;
          result.push(validate(JSON.parse(text)));
        } else { if (this.used >= this.bytes.length) return fail(); this.bytes[this.used++] = byte; }
      }
      return result;
    } catch { this.close(); return fail(); }
  }
  end(): void { const partial = this.used; this.close(); if (partial) fail(); }
  close(): void { this.stopped = true; this.used = 0; this.bytes.fill(0); }
}
export function encodeHarnessMessage(value: HarnessMessage): Uint8Array {
  validate(value); const bytes = new TextEncoder().encode(JSON.stringify(value) + "\n");
  if (bytes.length > 256 * 1024) throw new DomainError("BUDGET_EXCEEDED", "external harness outbound frame exceeds256KiB");
  return bytes;
}
