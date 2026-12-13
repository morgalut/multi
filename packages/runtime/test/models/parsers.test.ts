import { describe, expect, it } from "vitest";
import { DomainError } from "../../src/domain/errors.js";
import {
  NdjsonParser,
  SseParser,
  boundedProviderMessage,
  ndjsonLines,
  parseRetryAfter,
  sseEvents,
  toolRequestEvent,
} from "../../src/models/parsers.js";

const enc = new TextEncoder();

/** Feeds `bytes` to a parser split at every possible single boundary and byte-by-byte; all splits must agree. */
function allSplits(bytes: Uint8Array): Uint8Array[][] {
  const out: Uint8Array[][] = [[bytes]];
  for (let i = 1; i < bytes.length; i++) out.push([bytes.slice(0, i), bytes.slice(i)]);
  out.push([...bytes].map((b) => Uint8Array.of(b)));
  return out;
}

function sse(chunks: Uint8Array[], limits?: { maxLineChars?: number; maxEventChars?: number }) {
  const p = new SseParser(limits);
  const events = chunks.flatMap((c) => p.push(c));
  return [...events, ...p.end()];
}

async function* iter(chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const c of chunks) yield c;
}

describe("SseParser", () => {
  it("handles LF, CRLF and CR line endings, comments, event names and multi-line data at any split", () => {
    const raw = enc.encode(
      ": keep-alive comment\r\n" +
        "event: message_start\r\ndata: {\"a\":1}\r\n\r\n" +
        "data: line1\ndata: line2\n\n" +
        "event:custom\rdata:no-space\r\r" +
        "data: [DONE]\n\n",
    );
    const expected = [
      { event: "message_start", data: '{"a":1}' },
      { event: "message", data: "line1\nline2" },
      { event: "custom", data: "no-space" },
      { event: "message", data: "[DONE]" },
    ];
    for (const split of allSplits(raw)) expect(sse(split)).toEqual(expected);
  });

  it("decodes multibyte UTF-8 split mid-sequence", () => {
    const raw = enc.encode("data: héllo €𝄞 世界\n\n");
    for (const split of allSplits(raw)) expect(sse(split)).toEqual([{ event: "message", data: "héllo €𝄞 世界" }]);
  });

  it("ignores events without data, unknown fields and strips only one leading space", () => {
    const raw = enc.encode("event: ping\n\nid: 7\nretry: 10\nfoo: bar\ndata:  two-spaces\n\n");
    expect(sse([raw])).toEqual([{ event: "message", data: " two-spaces" }]);
  });

  it("dispatches a final event that lacks the trailing blank line", () => {
    expect(sse([enc.encode("data: tail")])).toEqual([{ event: "message", data: "tail" }]);
  });

  it("rejects an over-long line (bounded memory) with a DomainError", () => {
    const p = new SseParser({ maxLineChars: 64 });
    expect(() => p.push(enc.encode("data: " + "x".repeat(100)))).toThrow(DomainError);
  });

  it("rejects an over-large event accumulated over many data lines", () => {
    const p = new SseParser({ maxLineChars: 64, maxEventChars: 100 });
    expect(() => {
      for (let i = 0; i < 20; i++) p.push(enc.encode("data: 0123456789\n"));
    }).toThrow(DomainError);
  });

  it("async helper yields events from a body iterable", async () => {
    const got = [];
    for await (const e of sseEvents(iter([enc.encode("data: a\n"), enc.encode("\ndata: b\n\n")]))) got.push(e);
    expect(got).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "b" },
    ]);
  });
});

describe("NdjsonParser", () => {
  it("splits lines at any boundary, skips blank lines, handles CRLF and multibyte", () => {
    const raw = enc.encode('{"a":"é"}\r\n\n{"b":2}\n{"c":"世"}');
    for (const split of allSplits(raw)) {
      const p = new NdjsonParser();
      const lines = [...split.flatMap((c) => p.push(c)), ...p.end()];
      expect(lines).toEqual(['{"a":"é"}', '{"b":2}', '{"c":"世"}']);
    }
  });

  it("rejects an over-long line", () => {
    const p = new NdjsonParser({ maxLineChars: 16 });
    expect(() => p.push(enc.encode("x".repeat(40)))).toThrow(DomainError);
  });

  it("async helper yields lines", async () => {
    const got = [];
    for await (const l of ndjsonLines(iter([enc.encode("1\n2"), enc.encode("\n3")]))) got.push(l);
    expect(got).toEqual(["1", "2", "3"]);
  });
});

describe("parseRetryAfter", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  it("parses delta-seconds", () => {
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter(" 0 ", now)).toBe(0);
  });
  it("parses an HTTP-date relative to now and clamps past dates to 0", () => {
    expect(parseRetryAfter("Wed, 09 Dec 2026 12:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter("Wed, 09 Dec 2026 11:00:00 GMT", now)).toBe(0);
  });
  it("returns null for absent or invalid values and caps absurd values", () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
    expect(parseRetryAfter("-5", now)).toBeNull();
    expect(parseRetryAfter("99999999999", now)).toBe(86_400_000);
  });
});

describe("boundedProviderMessage", () => {
  it("bounds to 512 chars, strips control characters and redacts key-like tokens", () => {
    const msg = boundedProviderMessage("Incorrect API key provided: sk-proj-FAKEFAKEFAKE1234. \u0000\u001b[31m" + "y".repeat(1000));
    expect(msg.length).toBeLessThanOrEqual(512);
    expect(msg).not.toContain("sk-proj-FAKE");
    expect(msg).toContain("[redacted]");
    expect([...msg].some((c) => (c.codePointAt(0) ?? 0) < 0x20)).toBe(false);
    expect(boundedProviderMessage("key AIzaFAKEFAKEFAKEFAKE00 bad")).not.toContain("AIzaFAKE");
  });
});

describe("toolRequestEvent", () => {
  it("marks object JSON valid and everything else invalid without dropping raw text", () => {
    expect(toolRequestEvent("c1", "read", '{"path":"a"}')).toEqual({
      type: "tool_request", id: "c1", name: "read", argumentsJson: '{"path":"a"}', valid: true, error: null,
    });
    const bad = toolRequestEvent("c2", "read", '{"path":');
    expect(bad.valid).toBe(false);
    expect(bad.argumentsJson).toBe('{"path":');
    expect(bad.error).toMatch(/not valid JSON/);
    expect(toolRequestEvent("c3", "read", "[1]").error).toMatch(/object/);
  });
  it("bounds very large argument text and marks it invalid", () => {
    const ev = toolRequestEvent("c", "n", '{"a":"' + "x".repeat(300_000) + '"}');
    expect(ev.valid).toBe(false);
    expect(ev.argumentsJson.length).toBe(262_144);
    expect(ev.error).toMatch(/size limit/);
  });
});
