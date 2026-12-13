import { request } from "node:http";
import { existsSync, lstatSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HarnessProviderRelay } from "../src/models/harnesses/provider-relay.js";
import type { GatewayEvent } from "../src/models/gateway.js";

const input = "Pinned task and exact scoped source bytes";
function post(relay: HarnessProviderRelay, changes: Record<string, unknown> = {}, token = relay.token): Promise<{ status: number; text: string }> {
  const body = JSON.stringify({ model: "fixture-model", stream: true, input: [{ role: "user", content: [{ type: "input_text", text: input }] }], ...changes });
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: relay.socketPath, path: "/v1/responses", method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (chunk: string) => { text += chunk; }); res.on("end", () => resolve({ status: res.statusCode!, text }));
    }); req.on("error", reject); req.end(body);
  });
}
const done = () => ({ kind: "finished" as const, finishReason: "stop" as const, usage: { inputTokens: 12, outputTokens: 3, costMicroUsd: null, billing: "metered" as const } });
describe("isolated harness inference-only relay", () => {
  it("revokes the socket and aborts in-flight inference synchronously when closed", async () => {
    let started!: () => void, aborted = false, calls = 0;
    const active = new Promise<void>(resolve => { started = resolve; });
    const relay = await HarnessProviderRelay.open({ input, modelId: "fixture-model", pin: "fixed", currentPin: () => "fixed", infer: async (signal) => {
      calls++; started();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => { aborted = true; resolve(); }, { once: true }));
      return done();
    } });
    const response = post(relay).catch(() => null);
    try {
      await active;
      const closed = relay.close();
      expect(aborted).toBe(true);
      await closed;
      expect(existsSync(relay.socketPath)).toBe(false);
      expect((await response)?.status).not.toBe(200);
      await expect(post(relay)).rejects.toThrow();
      expect(calls).toBe(1);
    } finally { await relay.close(); }
  });
  it("forwards only the pinned context through an injected existing gateway and accepts one turn", async () => {
    let calls = 0;
    const relay = await HarnessProviderRelay.open({ input, modelId: "fixture-model", pin: "unchanged", currentPin: () => "unchanged", infer: async (_signal: AbortSignal, emit: (event: GatewayEvent) => void) => { calls++; emit({ type: "text", text: "Visible proposal only" }); return done(); } });
    const path = relay.socketPath;
    try {
      expect(lstatSync(path).mode & 0o777).toBe(0o600);
      expect((await post(relay, {}, "incorrect-token")).status).toBe(403);
      expect((await post(relay, { model: "other" })).status).toBe(403);
      expect((await post(relay, { input: [{ role: "user", content: "broader context" }] })).status).toBe(403);
      expect((await post(relay, { input: [input, ...Array(100000).fill(0)] })).status).toBe(403);
      expect(calls).toBe(0);
      const result = await post(relay);
      expect(result.status).toBe(200); expect(result.text).toContain('"type":"response.completed"'); expect(result.text).toContain("Visible proposal only");
      expect(result.text).not.toContain(relay.token); expect((await post(relay)).status).toBe(409); expect(calls).toBe(1);
    } finally { await relay.close(); }
    expect(existsSync(path)).toBe(false);
  });
  it("never delivers a tool request and refuses changed authority before inference", async () => {
    let current = "changed", calls = 0;
    const relay = await HarnessProviderRelay.open({ input, modelId: "fixture-model", pin: "fixed", currentPin: () => current, infer: async () => { calls++; return done(); } });
    try { expect((await post(relay)).status).toBe(403); expect(calls).toBe(0); } finally { await relay.close(); }
    current = "fixed";
    const toolRelay = await HarnessProviderRelay.open({ input, modelId: "fixture-model", pin: "fixed", currentPin: () => current, infer: async (_signal, emit) => {
      emit({ type: "tool_request", toolCallId: "attempt", name: "shell", argumentsJson: "{}", valid: true, error: null }); return done();
    } });
    try { const result = await post(toolRelay); expect(result.status).toBe(502); expect(result.text).not.toContain('"type":"response.completed"'); } finally { await toolRelay.close(); }
  });
});
