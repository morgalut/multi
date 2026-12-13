/** Existing private broker only. No process API, provider credentials or capability-based authorization. */
import { createHash } from "node:crypto";
import { canonicalJson, HarnessNativeMethods, type HarnessNativeMethod, type HarnessNativeParams, type HarnessNativeResult, type HarnessRelayLaunchRequest } from "@agent-studio/contracts";
import type { NativeSafetyConnection } from "./native-safety.js";
import type { HarnessChannel } from "../models/harnesses/rpc.js";
import { DomainError } from "../domain/errors.js";

type Native = Pick<NativeSafetyConnection, "request" | "close">;
export function harnessRelayDigest(request: HarnessRelayLaunchRequest): string {
  const parsed = HarnessNativeMethods["harness.launch.assess"].params.shape.request.parse(request);
  return createHash("sha256").update("agentstudio-harness-relay-launch-v2\0").update(canonicalJson(parsed)).digest("hex");
}
async function invoke<M extends HarnessNativeMethod>(native: Native, method: M, params: HarnessNativeParams<M>): Promise<HarnessNativeResult<M>> {
  const spec = HarnessNativeMethods[method], checked = spec.params.safeParse(params);
  if (!checked.success) throw new DomainError("INVALID_MESSAGE", "invalid private harness request");
  const result = spec.result.safeParse(await native.request(method, checked.data));
  if (!result.success) { native.close(); throw new DomainError("UNKNOWN_OUTCOME", "invalid native harness response; never retried"); }
  return result.data as HarnessNativeResult<M>;
}
export class NativeHarnessChannel implements HarnessChannel {
  private closed = false; private polling = false; private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly data = new Set<(bytes: Uint8Array) => void>(); private readonly ended = new Set<() => void>();
  private queued = 0; private writes = Promise.resolve(); private closing: Promise<void> | undefined;
  private exitInfo: { code: number | null; failureKind: string | null } | null = null;
  get termination() { return this.exitInfo; }
  constructor(private readonly native: Native, private readonly channelId: string) {}
  onData(callback: (bytes: Uint8Array) => void): () => void { if (this.data.size >= 4) throw new DomainError("BUDGET_EXCEEDED", "harness subscriber bound exceeded"); this.data.add(callback); this.start(); return () => this.data.delete(callback); }
  onClose(callback: () => void): () => void { if (this.ended.size >= 4) throw new DomainError("BUDGET_EXCEEDED", "harness subscriber bound exceeded"); this.ended.add(callback); this.start(); return () => this.ended.delete(callback); }
  private start(): void { if (!this.polling && !this.closed && this.data.size && this.ended.size) { this.polling = true; void this.poll(); } }
  private async poll(): Promise<void> {
    if (this.closed) return;
    try {
      const result = await invoke(this.native, "harness.stdio.poll", { channelId: this.channelId });
      if (this.closed) return;
      if (result.hex) { const bytes = Uint8Array.from(Buffer.from(result.hex, "hex")); for (const listener of this.data) listener(bytes); }
      if (result.done) { this.exitInfo = { code: result.code, failureKind: result.failureKind ?? null }; await this.closeAsync(); return; }
      this.timer = setTimeout(() => { void this.poll(); }, result.hex ? 0 : 10);
    } catch { await this.closeAsync().catch(() => {}); }
  }
  send(bytes: Uint8Array): void {
    if (this.closed) throw new DomainError("CANCELLED", "harness channel ended");
    if (bytes.byteLength > 32768 || this.queued + bytes.byteLength > 32768) throw new DomainError("BUDGET_EXCEEDED", "native harness write queue exceeded");
    const copy = Uint8Array.from(bytes); this.queued += copy.byteLength;
    this.writes = this.writes.then(async () => {
      for (let at = 0; at < copy.byteLength; at += 16384) {
        if (this.closed) throw new DomainError("CANCELLED", "native harness closed before write");
        await invoke(this.native, "harness.stdio.write", { channelId: this.channelId, hex: Buffer.from(copy.subarray(at, at + 16384)).toString("hex") });
      }
    }).catch(() => { void this.closeAsync().catch(() => {}); }).finally(() => { this.queued -= copy.byteLength; });
  }
  close(): void { void this.closeAsync().catch(() => {}); }
  closeAsync(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true; clearTimeout(this.timer);
    const callbacks = [...this.ended]; this.data.clear(); this.ended.clear();
    this.closing = invoke(this.native, "harness.stdio.close", { channelId: this.channelId }).then(() => {});
    for (const callback of callbacks) callback();
    return this.closing;
  }
}
export class NativeHarnessAuthority {
  constructor(private readonly native: Native) {}
  async prepare(scope: { path: string; sha256: string }[]) {
    const result = await invoke(this.native, "harness.context.prepare", { scope });
    if (result.contextBytes !== Buffer.byteLength(result.input) || createHash("sha256").update(result.input).digest("hex") !== result.bundleDigest) { this.native.close(); throw new DomainError("PROTOCOL_ERROR", "native harness context bytes/digest mismatch"); }
    return result;
  }
  async release(contextId: string): Promise<void> { await invoke(this.native, "harness.context.close", { contextId }); }
  async assess(contextId: string, request: HarnessRelayLaunchRequest): Promise<string> {
    const result = await invoke(this.native, "harness.launch.assess", { contextId, request });
    if (result.requestDigest !== harnessRelayDigest(request)) { this.native.close(); throw new DomainError("PROTOCOL_ERROR", "native harness purpose digest mismatch"); }
    return result.requestDigest;
  }
  async decide(contextId: string, request: HarnessRelayLaunchRequest, shownDigest: string, decision: "approve" | "deny") { return (await invoke(this.native, "harness.launch.decide", { contextId, request, shownDigest, decision })).receipt; }
  async launch(contextId: string, request: HarnessRelayLaunchRequest, token: string, relayToken: string): Promise<NativeHarnessChannel> {
    const result = await invoke(this.native, "harness.launch.start", { contextId, request, token, relayToken });
    return new NativeHarnessChannel(this.native, result.channelId);
  }
}
