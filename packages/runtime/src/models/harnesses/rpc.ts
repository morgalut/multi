/** Injected-channel JSONL correlation only. No process launch or connection discovery exists here. */
import { DomainError } from "../../domain/errors.js";
import { HarnessJsonlDecoder, encodeHarnessMessage, type HarnessMessage, type HarnessId } from "./jsonl.js";
import { classifyCodexFailure } from "./codex.js";
import type { ErrorCode } from "@agent-studio/contracts";
export interface HarnessChannel { send(bytes: Uint8Array): void; onData(callback: (bytes: Uint8Array) => void): () => void; onClose(callback: () => void): () => void; close(): void }
type Method = "thread/start" | "thread/read" | "thread/turns/list" | "turn/start" | "turn/interrupt" | "account/read" | "account/login/start" | "account/login/cancel";
const methods = new Set<Method>(["thread/start", "thread/read", "thread/turns/list", "turn/start", "turn/interrupt", "account/read", "account/login/start", "account/login/cancel"]);
type Pending = { resolve: (value: unknown) => void; reject: (error: DomainError) => void; cleanup: () => void; initialize: boolean };
export class BoundedHarnessRpc {
  private state: "new" | "initializing" | "ready" | "closed" = "new";
  private failure: ErrorCode | null = null;
  get failureCode(): ErrorCode | null { return this.failure; }
  private nextId = 1;
  private readonly pending = new Map<HarnessId, Pending>();
  private readonly decoder = new HarnessJsonlDecoder();
  private readonly unsubscribe: (() => void)[];
  constructor(private readonly channel: HarnessChannel, private readonly notification: (message: Extract<HarnessMessage, { method: string }>) => void, private readonly timeoutMs = 30000) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new DomainError("INVALID_MESSAGE", "invalid harness request timeout");
    this.unsubscribe = [channel.onData(bytes => {
      try { for (const message of this.decoder.push(bytes)) this.receive(message); }
      catch { this.close(new DomainError("PROTOCOL_ERROR", "harness message invalid; no request retried")); }
    }), channel.onClose(() => this.close())];
  }
  initialize(): Promise<unknown> {
    if (this.state !== "new") return Promise.reject(new DomainError("CONFLICT", "harness initialization is single-use"));
    this.state = "initializing";
    return this.issue("initialize", { clientInfo: { name: "agent_studio_conformance", version: "0.1.0" }, capabilities: { experimentalApi: false } }, true);
  }
  request(method: Method, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.state !== "ready") return Promise.reject(new DomainError("CONFLICT", "harness initialization is incomplete or transport closed"));
    if (!methods.has(method)) return Promise.reject(new DomainError("POLICY_DENIED", "harness method not supported"));
    if (method === "account/login/start" && (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length !== 1 || (params as Record<string, unknown>)["type"] !== "chatgpt")) return Promise.reject(new DomainError("POLICY_DENIED", "only the native-owned browser login protocol is supported; no supplied keys or tokens"));
    return this.issue(method, params, false, signal);
  }
  private issue(method: string, params: unknown, initialize: boolean, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new DomainError("CANCELLED", "harness request cancelled before dispatch"));
    if (this.pending.size >= 8) return Promise.reject(new DomainError("BUDGET_EXCEEDED", "harness pending request quota exceeded"));
    const id = this.nextId++;
    let frame: Uint8Array; try { frame = encodeHarnessMessage({ id, method, params }); } catch { return Promise.reject(new DomainError("BUDGET_EXCEEDED", "harness outbound frame invalid or exceeds budget")); }
    return new Promise((resolve, reject) => {
      const abort = () => this.close(new DomainError("UNKNOWN_OUTCOME", "dispatched harness request cancelled; terminal outcome unverified, not replayed"));
      const timer = setTimeout(() => this.close(new DomainError("UNKNOWN_OUTCOME", "harness request timed out; no retry or fallback")), this.timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      this.pending.set(id, { resolve, reject, cleanup, initialize }); signal?.addEventListener("abort", abort, { once: true });
      try { this.channel.send(frame); } catch { this.close(); }
    });
  }
  private receive(message: HarnessMessage): void {
    if (this.state === "closed") return;
    if ("method" in message) {
      if (message.id !== undefined) {
        const reply: HarnessMessage = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(message.method)
          ? { id: message.id, result: { decision: "cancel" } }
          : { id: message.id, error: { code: -32601, message: "Unsupported server request; no credentials or permissions granted" } };
        this.channel.send(encodeHarnessMessage(reply));
        this.close(new DomainError("POLICY_DENIED", "harness server requested an unsupported privileged operation")); return;
      }
      if (this.state !== "ready") throw new DomainError("PROTOCOL_ERROR", "harness notification before initialization");
      this.notification(message); return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) throw new DomainError("PROTOCOL_ERROR", "duplicate or uncorrelated harness response");
    this.pending.delete(message.id); pending.cleanup();
    if ("error" in message) {
      const data = message.error.data, info = data && typeof data === "object" ? (data as Record<string, unknown>)["codexErrorInfo"] : undefined;
      pending.reject(new DomainError(message.error.code === -32601 ? "CAPABILITY_UNSUPPORTED" : classifyCodexFailure(info), "harness request rejected; provider details suppressed, no retry/fallback"));
      if (pending.initialize) this.close(); return;
    }
    if (pending.initialize) {
      this.state = "ready";
      try {
        this.channel.send(encodeHarnessMessage({ method: "initialized", params: {} }));
        if (this.stats().state === "closed") { pending.reject(new DomainError("UNKNOWN_OUTCOME", "harness closed during initialization")); return; }
      } catch {
        const error = new DomainError("UNKNOWN_OUTCOME", "harness initialization write failed; no retry"); pending.reject(error); this.close(error); return;
      }
    }
    pending.resolve(message.result);
  }
  close(error = new DomainError("UNKNOWN_OUTCOME", "harness disconnected; pending operations not replayed")): void {
    if (this.state === "closed") return; this.state = "closed";
    this.failure = error.code;
    this.decoder.close(); for (const stop of this.unsubscribe) stop();
    for (const job of this.pending.values()) { job.cleanup(); job.reject(error); }
    this.pending.clear(); this.channel.close();
  }
  stats() { return { state: this.state, pending: this.pending.size }; }
}
