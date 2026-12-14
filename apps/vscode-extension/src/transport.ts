import type { Readable, Writable } from "node:stream";
import { FrameDecoder, FrameError, encodeFrame } from "@agent-studio/contracts";

/** Why a transport closed. `framing` means the peer violated the frame codec (no resync, ADR 0003). */
export type CloseReason =
  | { readonly kind: "local"; readonly message: string }
  | { readonly kind: "remote"; readonly message: string }
  | { readonly kind: "framing"; readonly message: string }
  | { readonly kind: "protocol"; readonly message: string };

/**
 * Message-level transport. Decoded JSON values are delivered to exactly one handler; while no handler
 * is set (e.g. between handshake and RPC client attach) inbound messages are buffered in order.
 */
export interface MessageTransport {
  send(message: unknown): void;
  setHandler(handler: ((message: unknown) => void) | null): void;
  onClose(listener: (reason: CloseReason) => void): () => void;
  close(reason: CloseReason): void;
  readonly closed: boolean;
}

/** Length-prefixed JSON frames (contracts codec) over a byte stream, e.g. the worker's fd 3 socket. */
export class FrameTransport implements MessageTransport {
  private readonly decoder = new FrameDecoder();
  private handler: ((message: unknown) => void) | null = null;
  private readonly buffered: unknown[] = [];
  private readonly closeListeners = new Set<(reason: CloseReason) => void>();
  private closeReason: CloseReason | null = null;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {
    input.on("data", this.onData);
    input.on("end", this.onEnd);
    input.on("close", this.onEnd);
    input.on("error", this.onError);
    output.on("error", this.onError);
  }

  get closed(): boolean {
    return this.closeReason !== null;
  }

  send(message: unknown): void {
    if (this.closeReason) throw new Error(`transport closed: ${this.closeReason.message}`);
    // encodeFrame throws FrameError("OVERSIZE") before anything is written.
    this.output.write(encodeFrame(message));
  }

  setHandler(handler: ((message: unknown) => void) | null): void {
    this.handler = handler;
    while (this.handler && this.buffered.length > 0 && !this.closeReason) this.handler(this.buffered.shift());
  }

  onClose(listener: (reason: CloseReason) => void): () => void {
    if (this.closeReason) {
      const r = this.closeReason;
      queueMicrotask(() => listener(r));
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(reason: CloseReason): void {
    if (this.closeReason) return;
    this.closeReason = reason;
    this.input.off("data", this.onData);
    this.input.off("end", this.onEnd);
    this.input.off("close", this.onEnd);
    this.buffered.length = 0;
    // Half-close our side; the worker treats end-of-input as a clean shutdown (exit 0).
    this.output.end();
    const listeners = [...this.closeListeners];
    this.closeListeners.clear();
    for (const l of listeners) l(reason);
  }

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.closeReason) return;
    let messages: unknown[];
    try {
      const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      messages = this.decoder.push(bytes);
    } catch (e) {
      const message = e instanceof FrameError ? `${e.reason}: ${e.message}` : String(e);
      this.close({ kind: "framing", message });
      return;
    }
    for (const m of messages) {
      if (this.closeReason) return;
      if (this.handler) this.handler(m);
      else {
        if (this.buffered.length >= 64) {
          this.close({ kind: "protocol", message: "Inbound message buffer reached its memory bound before a handler was ready." });
          return;
        }
        this.buffered.push(m);
      }
    }
  };

  private readonly onEnd = (): void => {
    this.close({ kind: "remote", message: "peer closed the transport" });
  };

  private readonly onError = (e: Error): void => {
    this.close({ kind: "remote", message: `transport error: ${e.message}` });
  };
}
