/** SDK transport over the broker relay, with bounded newline-delimited JSON and no process spawn. */
import { parseJSONRPCMessage, type Transport } from "@modelcontextprotocol/client";
import type { StdioChannel } from "./ports.js";
import { DomainError } from "../domain/errors.js";
export class BrokerStdioTransport implements Transport {
  onclose?: Transport["onclose"];
  onerror?: Transport["onerror"];
  onmessage?: Transport["onmessage"];
  private closed = false;
  private started = false;
  private buffer = Buffer.alloc(0);
  constructor(private readonly channel: StdioChannel) {}
  async start(): Promise<void> {
    if (this.started || this.closed) throw new DomainError("CONFLICT", "MCP transport cannot start twice");
    this.started = true;
    this.channel.onData(bytes => {
      if (this.closed) return;
      try {
        if (bytes.byteLength > 64 * 1024) throw new Error("MCP frame exceeds budget");
        this.buffer = Buffer.concat([this.buffer, bytes]);
        let end: number;
        while ((end = this.buffer.indexOf(10)) >= 0) {
          if (end + 1 > 64 * 1024) throw new Error("MCP frame exceeds budget");
          const text = new TextDecoder("utf-8", { fatal: true }).decode(this.buffer.subarray(0, end));
          this.buffer = this.buffer.subarray(end + 1);
          this.onmessage?.(parseJSONRPCMessage(JSON.parse(text)));
        }
        if (this.buffer.byteLength > 64 * 1024) throw new Error("MCP frame exceeds budget");
      } catch { this.onerror?.(new Error("MCP relay received malformed or oversized protocol data")); void this.close().catch(() => {}); }
    });
    this.channel.onExit(() => { if (!this.closed && this.buffer.length) this.onerror?.(new Error("MCP relay ended during a frame")); void this.close().catch(() => {}); });
  }
  async send(message: Parameters<Transport["send"]>[0]): Promise<void> {
    if (this.closed || !this.started) throw new DomainError("CANCELLED", "MCP transport unavailable");
    const bytes = new TextEncoder().encode(`${JSON.stringify(message)}\n`);
    if (bytes.byteLength > 64 * 1024) throw new DomainError("BUDGET_EXCEEDED", "MCP STDIO message exceeds budget");
    await this.channel.write(bytes);
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.buffer = Buffer.alloc(0);
    try { await this.channel.close(); } finally { this.onclose?.(); }
  }
}
