import { expect, it } from "vitest";
import { harnessCompatibility, assertHarnessLaunch } from "../src/models/harnesses/compatibility.js";
import { HarnessJsonlDecoder, encodeHarnessMessage } from "../src/models/harnesses/jsonl.js";
it("keeps real harness launch disabled for every shipped compatibility profile", () => {
  for (const kind of ["codex_app_server", "acp", "claude_code"] as const) {
    const profile = harnessCompatibility(kind); expect(profile.productionEnabled).toBe(false); expect(profile.reasons.length).toBeGreaterThan(0);
    expect(() => assertHarnessLaunch(kind)).toThrow(expect.objectContaining({ code: "UNSUPPORTED_ISOLATION" }));
  }
});
it("accepts the pinned notification timestamp and bounds outbound strings before serialization", () => {
  const d = new HarnessJsonlDecoder();
  expect(d.push(new TextEncoder().encode('{"method":"turn/started","params":{},"emittedAtMs":1}\n'))).toEqual([{ method: "turn/started", params: {} }]);
  expect(() => encodeHarnessMessage({ id: 1, method: "thread/start", params: { text: "x".repeat(300000) } })).toThrow();
  expect(() => encodeHarnessMessage({ id: 1, method: "thread/start", params: Array(10000).fill(0) })).toThrow();
});
it("decodes fragmented UTF-8 JSONL and permanently rejects malformed/oversize/deep input", () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ method: "item/agentMessage/delta", params: { delta: "שלום🙂" } }) + "\n"), decoder = new HarnessJsonlDecoder();
  const messages: unknown[] = []; for (const byte of bytes) messages.push(...decoder.push(Uint8Array.of(byte)));
  expect(messages).toEqual([{ method: "item/agentMessage/delta", params: { delta: "שלום🙂" } }]); decoder.end();
  for (const bad of [new Uint8Array([0xff,10]), new TextEncoder().encode('{"id":1,"result":{},"error":{}}\n'), new TextEncoder().encode('{"id":1,"result":'+ '['.repeat(40)+'0'+']'.repeat(40)+'}\n')]) {
    const d = new HarnessJsonlDecoder(); expect(() => d.push(bad)).toThrow(); expect(() => d.push(bytes)).toThrow();
  }
  const bounded = new HarnessJsonlDecoder({ maxFrameBytes: 32, maxFramesPerPush: 4 }); expect(() => bounded.push(new Uint8Array(33).fill(97))).toThrow();
  const truncated = new HarnessJsonlDecoder(); truncated.push(new TextEncoder().encode('{"id":1')); expect(() => truncated.end()).toThrow();
});
