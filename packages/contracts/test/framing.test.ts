import { describe, expect, it } from "vitest";
import { encodeFrame, FRAME_HEADER_BYTES, FrameDecoder, FrameError, MAX_FRAME_BYTES, type FrameErrorReason } from "../src/index.js";
import { hexToBytes, loadFixture, type FrameCase } from "./fixtures.js";

const frames = loadFixture<{ version: number; cases: FrameCase[] }>("frames.json");

const REASON: Record<string, FrameErrorReason> = {
  oversize: "OVERSIZE",
  invalid_utf8: "INVALID_UTF8",
  invalid_json: "INVALID_JSON",
};

function catchFrameError(fn: () => unknown): FrameError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(FrameError);
    return e as FrameError;
  }
  throw new Error("expected FrameError, nothing thrown");
}

/** Push every byte separately; returns decoded values or the first thrown error. */
function pushByteByByte(dec: FrameDecoder, bytes: Uint8Array): { values: unknown[]; error?: unknown } {
  const values: unknown[] = [];
  for (let i = 0; i < bytes.length; i++) {
    try {
      values.push(...dec.push(bytes.subarray(i, i + 1)));
    } catch (error) {
      return { values, error };
    }
  }
  return { values };
}

/** Decode the bodies the hex declares, independently of FrameDecoder. */
function expectedValues(bytes: Uint8Array): unknown[] {
  const out: unknown[] = [];
  let off = 0;
  while (off + FRAME_HEADER_BYTES <= bytes.length) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + off, FRAME_HEADER_BYTES).getUint32(0, false);
    out.push(JSON.parse(new TextDecoder().decode(bytes.subarray(off + FRAME_HEADER_BYTES, off + FRAME_HEADER_BYTES + len))));
    off += FRAME_HEADER_BYTES + len;
  }
  return out;
}

describe("fixtures/frames.json", () => {
  it("has version 1 and every expect kind", () => {
    expect(frames.version).toBe(1);
    const kinds = new Set(frames.cases.map((c) => c.expect));
    for (const k of ["frames", "oversize", "incomplete", "invalid_utf8", "invalid_json"]) expect(kinds.has(k as FrameCase["expect"])).toBe(true);
  });

  for (const c of frames.cases) {
    const bytes = hexToBytes(c.hex);
    describe(c.name, () => {
      if (c.expect === "frames") {
        it("decodes in one chunk", () => {
          const dec = new FrameDecoder(c.max);
          const out = dec.push(bytes);
          expect(out).toHaveLength(c.count ?? -1);
          expect(out).toEqual(expectedValues(bytes));
          expect(dec.pending).toBe(0);
        });
        it("decodes byte-by-byte", () => {
          const dec = new FrameDecoder(c.max);
          const r = pushByteByByte(dec, bytes);
          expect(r.error).toBeUndefined();
          expect(r.values).toHaveLength(c.count ?? -1);
          expect(r.values).toEqual(expectedValues(bytes));
          expect(dec.pending).toBe(0);
        });
      } else if (c.expect === "incomplete") {
        it("buffers without output in one chunk", () => {
          const dec = new FrameDecoder(c.max);
          expect(dec.push(bytes)).toEqual([]);
          expect(dec.pending).toBe(bytes.length);
        });
        it("buffers without output byte-by-byte", () => {
          const dec = new FrameDecoder(c.max);
          const r = pushByteByByte(dec, bytes);
          expect(r.error).toBeUndefined();
          expect(r.values).toEqual([]);
          expect(dec.pending).toBe(bytes.length);
        });
      } else {
        const reason = REASON[c.expect];
        it(`fails with ${reason} in one chunk and stays poisoned with the original reason`, () => {
          const dec = new FrameDecoder(c.max);
          expect(catchFrameError(() => dec.push(bytes)).reason).toBe(reason);
          // A perfectly valid frame afterwards must still be refused with the ORIGINAL reason.
          const again = catchFrameError(() => dec.push(encodeFrame({ ok: true })));
          expect(again.reason).toBe(reason);
          expect(catchFrameError(() => dec.push(new Uint8Array(0))).reason).toBe(reason);
        });
        it(`fails with ${reason} byte-by-byte`, () => {
          const dec = new FrameDecoder(c.max);
          const r = pushByteByByte(dec, bytes);
          expect(r.values).toEqual([]);
          expect(r.error).toBeInstanceOf(FrameError);
          expect((r.error as FrameError).reason).toBe(reason);
          expect(catchFrameError(() => dec.push(encodeFrame(1))).reason).toBe(reason);
        });
        if (c.expect === "oversize") {
          it("is detected from the header alone, before any body byte", () => {
            expect(bytes.length).toBe(FRAME_HEADER_BYTES);
            const dec = new FrameDecoder(c.max);
            const r = pushByteByByte(dec, bytes);
            expect((r.error as FrameError).reason).toBe("OVERSIZE");
            // Only the header has been buffered; no body was read.
            expect(dec.pending).toBeLessThanOrEqual(FRAME_HEADER_BYTES);
          });
        }
      }
    });
  }
});

describe("FrameDecoder", () => {
  it("defaults to MAX_FRAME_BYTES", () => {
    const header = new Uint8Array(FRAME_HEADER_BYTES);
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES, false);
    expect(new FrameDecoder().push(header)).toEqual([]);
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES + 1, false);
    expect(catchFrameError(() => new FrameDecoder().push(header)).reason).toBe("OVERSIZE");
  });

  it("an oversize frame after a valid one in the same chunk returns nothing and poisons", () => {
    const good = encodeFrame({ a: 1 });
    const bad = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    const chunk = new Uint8Array(good.length + bad.length);
    chunk.set(good, 0);
    chunk.set(bad, good.length);
    const dec = new FrameDecoder();
    expect(catchFrameError(() => dec.push(chunk)).reason).toBe("OVERSIZE");
    expect(catchFrameError(() => dec.push(good)).reason).toBe("OVERSIZE");
  });
});

describe("encodeFrame / FrameDecoder roundtrip", () => {
  const values: unknown[] = [
    { type: "request", id: 1, method: "session.get", params: { sessionId: "00000000-0000-4000-8000-000000000000" } },
    [1, 2, 3],
    "unicode: é中\u{1F600}",
    0,
    null,
    true,
    { nested: { deep: [{ x: "y" }] } },
  ];

  it("roundtrips each value", () => {
    for (const v of values) {
      const frame = encodeFrame(v);
      const body = new TextEncoder().encode(JSON.stringify(v));
      expect(new DataView(frame.buffer).getUint32(0, false)).toBe(body.byteLength);
      expect(frame.byteLength).toBe(FRAME_HEADER_BYTES + body.byteLength);
      const dec = new FrameDecoder();
      expect(dec.push(frame)).toEqual([v]);
      expect(dec.pending).toBe(0);
    }
  });

  it("roundtrips a concatenated stream at every split point", () => {
    const parts = values.map((v) => encodeFrame(v));
    const total = parts.reduce((n, p) => n + p.length, 0);
    const stream = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      stream.set(p, off);
      off += p.length;
    }
    for (let split = 0; split <= stream.length; split++) {
      const dec = new FrameDecoder();
      const out = [...dec.push(stream.subarray(0, split)), ...dec.push(stream.subarray(split))];
      expect(out).toEqual(values);
      expect(dec.pending).toBe(0);
    }
  });
});

describe("encodeFrame oversize", () => {
  it("accepts a body of exactly maxBytes and rejects maxBytes + 1", () => {
    const max = 32;
    const exact = "x".repeat(max - 2); // JSON adds two quotes
    expect(encodeFrame(exact, max).byteLength).toBe(FRAME_HEADER_BYTES + max);
    const err = catchFrameError(() => encodeFrame(`${exact}x`, max));
    expect(err.reason).toBe("OVERSIZE");
  });

  it("measures UTF-8 bytes, not UTF-16 code units", () => {
    // "é" is 1 code unit but 2 UTF-8 bytes: 10 chars + 2 quotes = 22 bytes > 21.
    expect(catchFrameError(() => encodeFrame("é".repeat(10), 21)).reason).toBe("OVERSIZE");
    expect(encodeFrame("é".repeat(10), 22).byteLength).toBe(FRAME_HEADER_BYTES + 22);
  });

  it("uses MAX_FRAME_BYTES by default", () => {
    expect(encodeFrame("a".repeat(MAX_FRAME_BYTES - 2)).byteLength).toBe(FRAME_HEADER_BYTES + MAX_FRAME_BYTES);
    expect(catchFrameError(() => encodeFrame("a".repeat(MAX_FRAME_BYTES - 1))).reason).toBe("OVERSIZE");
  });
});
