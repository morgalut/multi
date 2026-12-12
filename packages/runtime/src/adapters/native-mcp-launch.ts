/** Launch/relay through the existing verified private broker connection. No child process API. */
import { createHash } from "node:crypto";
import { canonicalJson, McpNativeMethods, type McpNativeMethod, type McpNativeParams, type McpNativeResult, type McpLaunchRequest } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { NativeSafetyConnection } from "./native-safety.js";
import type { McpLaunchAuthority, StdioChannel } from "../mcp/ports.js";

type Native = Pick<NativeSafetyConnection, "request" | "close">;
async function invoke<M extends McpNativeMethod>(native: Native, method: M, params: McpNativeParams<M>): Promise<McpNativeResult<M>> {
  const spec = McpNativeMethods[method];
  const p = spec.params.safeParse(params);
  if (!p.success) throw new DomainError("INVALID_MESSAGE", "invalid native MCP relay request");
  const result = spec.result.safeParse(await native.request(method, p.data));
  if (!result.success) { native.close(); throw new DomainError("UNKNOWN_OUTCOME", "invalid native MCP relay response; not retried"); }
  return result.data as McpNativeResult<M>;
}

class NativeChannel implements StdioChannel {
  private closed = false;
  private running = false;
  private data: ((bytes: Uint8Array) => void) | undefined;
  private exit: ((info: { code: number | null; signal: string | null; stderrTail: string }) => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private writes = Promise.resolve();
  private queued = 0;
  private closing: Promise<void> | undefined;
  constructor(private readonly native: Native, private readonly channelId: string) {}
  onData(listener: (bytes: Uint8Array) => void): void { this.data = listener; this.start(); }
  onExit(listener: NonNullable<NativeChannel["exit"]>): void { this.exit = listener; this.start(); }
  private start(): void {
    if (this.running || this.closed || !this.data || !this.exit) return;
    this.running = true; void this.poll();
  }
  private async poll(): Promise<void> {
    if (this.closed) return;
    try {
      const result = await invoke(this.native, "mcp.stdio.poll", { channelId: this.channelId });
      if (this.closed) return;
      if (result.hex) this.data?.(Uint8Array.from(Buffer.from(result.hex, "hex")));
      if (result.done) {
        const exit = this.exit;
        await this.close(); exit?.({ code: result.code, signal: null, stderrTail: "" }); return;
      }
      this.timer = setTimeout(() => { void this.poll(); }, result.hex ? 0 : 10);
    } catch { const exit = this.exit; await this.close().catch(() => {}); exit?.({ code: null, signal: null, stderrTail: "" }); }
  }
  write(bytes: Uint8Array): Promise<void> {
    if (this.closed) return Promise.reject(new DomainError("CANCELLED", "MCP channel closed"));
    if (bytes.byteLength > 64 * 1024 || this.queued + bytes.byteLength > 64 * 1024) return Promise.reject(new DomainError("BUDGET_EXCEEDED", "MCP relay queue exceeded"));
    const copy = Uint8Array.from(bytes); this.queued += copy.byteLength;
    const write = this.writes.then(async () => {
      for (let i = 0; i < copy.byteLength; i += 16384) {
        if (this.closed) throw new DomainError("CANCELLED", "MCP channel closed");
        await invoke(this.native, "mcp.stdio.write", { channelId: this.channelId, hex: Buffer.from(copy.subarray(i, i + 16384)).toString("hex") });
      }
    }).finally(() => { this.queued -= copy.byteLength; });
    this.writes = write.catch(() => {}); // failed writes are not retried
    return write;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true; clearTimeout(this.timer);
    this.closing = invoke(this.native, "mcp.stdio.close", { channelId: this.channelId }).then(() => {});
    return this.closing;
  }
}

export class NativeMcpLaunchAuthority implements McpLaunchAuthority {
  constructor(private readonly native: Native) {}
  async assessLaunch(request: McpLaunchRequest): Promise<{ requestDigest: string }> {
    const result = await invoke(this.native, "mcp.launch.assess", { request });
    if (result.requestDigest !== createHash("sha256").update(canonicalJson(request)).digest("hex")) {
      this.native.close(); throw new DomainError("PROTOCOL_ERROR", "MCP launch digest mismatch");
    }
    return result;
  }
  async decideLaunch(request: McpLaunchRequest, shownDigest: string, decision: "approve" | "deny") {
    return (await invoke(this.native, "mcp.launch.decide", { request, shownDigest, decision })).receipt;
  }
  async launch(request: McpLaunchRequest, token: string, secretEnv: Readonly<Record<string, string>>): Promise<StdioChannel> {
    const result = await invoke(this.native, "mcp.launch.start", { request, token, secretEnv });
    return new NativeChannel(this.native, result.channelId);
  }
}
