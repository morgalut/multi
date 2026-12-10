import { FRAME_HEADER_BYTES, MAX_FRAME_BYTES } from "./protocol.js";

export type FrameErrorReason = "OVERSIZE" | "INVALID_UTF8" | "INVALID_JSON";

export class FrameError extends Error {
  constructor(public readonly reason: FrameErrorReason, message: string) {
    super(message);
    this.name = "FrameError";
  }
}

/** Encode one JSON value as a length-prefixed frame (uint32 BE + UTF-8 JSON). */
export function encodeFrame(value: unknown, maxBytes: number = MAX_FRAME_BYTES): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  if (body.byteLength > maxBytes) throw new FrameError("OVERSIZE", `frame ${body.byteLength} > ${maxBytes}`);
  const out = new Uint8Array(FRAME_HEADER_BYTES + body.byteLength);
  new DataView(out.buffer).setUint32(0, body.byteLength, false);
  out.set(body, FRAME_HEADER_BYTES);
  return out;
}

/**
 * Incremental decoder. The size cap is checked on the header BEFORE any body bytes are buffered.
 * After any FrameError the decoder is poisoned: callers must close the transport (no resync).
 */
export class FrameDecoder {
  private buf: Uint8Array = new Uint8Array(0);
  private poisoned: FrameErrorReason | null = null;
  constructor(private readonly maxBytes: number = MAX_FRAME_BYTES) {}

  push(chunk: Uint8Array): unknown[] {
    if (this.poisoned) throw new FrameError(this.poisoned, "decoder poisoned after previous error; close the transport");
    const merged = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.byteLength);
    this.buf = merged;
    const out: unknown[] = [];
    for (;;) {
      if (this.buf.byteLength < FRAME_HEADER_BYTES) break;
      const len = new DataView(this.buf.buffer, this.buf.byteOffset, FRAME_HEADER_BYTES).getUint32(0, false);
      if (len > this.maxBytes) {
        this.poisoned = "OVERSIZE";
        throw new FrameError("OVERSIZE", `announced frame ${len} > ${this.maxBytes}`);
      }
      if (this.buf.byteLength < FRAME_HEADER_BYTES + len) break;
      const body = this.buf.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + len);
      this.buf = this.buf.slice(FRAME_HEADER_BYTES + len);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(body);
      } catch {
        this.poisoned = "INVALID_UTF8";
        throw new FrameError("INVALID_UTF8", "frame body is not valid UTF-8");
      }
      try {
        out.push(JSON.parse(text));
      } catch {
        this.poisoned = "INVALID_JSON";
        throw new FrameError("INVALID_JSON", "frame body is not valid JSON");
      }
    }
    return out;
  }

  /** Bytes buffered but not yet forming a complete frame. */
  get pending(): number {
    return this.buf.byteLength;
  }
}
