/** Opt-in real local model round trip over actual repository data, no cloud fallback or key lookup.
 * At most two completions, 1024 output tokens each by default (explicit override capped at 4096).
 * This checks provider wire support; the separate
 * broker/MCP integration suite checks authorization before tool execution.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ModelConnection } from "@agent-studio/contracts";
import { ollamaAdapter } from "../../src/models/adapters/ollama.js";
import { createHttpTransport } from "../../src/models/transport.js";
import { CredentialVault } from "../../src/models/credentials.js";
import type { ChatMessage, ProviderEvent, ToolSpec } from "../../src/models/types.js";

describe.skipIf(process.env["AGENTSTUDIO_LIVE_TOOLS"] !== "1")("real Ollama tool round trip", () => {
  it("requests repository data and answers from the actual DESIGN.md language contract", async () => {
    const modelId = process.env["AGENTSTUDIO_LIVE_MODEL"] ?? "qwen3:4b";
    const maxOutputTokens = Number(process.env["AGENTSTUDIO_LIVE_MAX_TOKENS"] ?? 1024);
    expect(Number.isSafeInteger(maxOutputTokens) && maxOutputTokens >= 32 && maxOutputTokens <= 4096).toBe(true);
    const connection: ModelConnection = {
      id: "00000000-0000-4000-8000-000000000041", kind: "ollama", label: "live local tool test",
      baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], dataPolicy: "local_only", billing: "local",
      credentialRef: null, pricing: null, createdAt: new Date().toISOString(),
    };
    const ctx = { connection, http: createHttpTransport(connection, new CredentialVault()) };
    const tools: ToolSpec[] = [{ name: "repository_design", description: "Read the actual repository design's language allocation table. Call this before answering questions about mandatory implementation languages.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } }];
    const messages: ChatMessage[] = [{ role: "user", content: "Call repository_design exactly once, then name the mandatory implementation languages from its result. Do not guess. Keep the final answer brief." }];
    const signal = AbortSignal.timeout(120_000);
    const first: ProviderEvent[] = [];
    for await (const event of ollamaAdapter.stream(ctx, { modelId, messages, tools, maxOutputTokens }, signal)) first.push(event);
    console.log(`[live-tools-first] model=${modelId} cap=${maxOutputTokens} terminal=${JSON.stringify(first.at(-1))} usage=${JSON.stringify(first.find(e => e.type === "usage"))}`);
    const calls = first.filter((e): e is Extract<ProviderEvent, { type: "tool_request" }> => e.type === "tool_request");
    expect(first.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: "repository_design", valid: true });
    expect(JSON.parse(calls[0]!.argumentsJson)).toEqual({});

    const design = readFileSync(new URL("../../../../DESIGN.md", import.meta.url), "utf8");
    const start = design.indexOf("### 2.2 Language allocation");
    const end = design.indexOf("### 2.3", start);
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start);
    const data = design.slice(start, end);
    const sha256 = createHash("sha256").update(design).digest("hex");
    messages.push({ role: "assistant", content: first.filter(e => e.type === "text_delta").map(e => e.type === "text_delta" ? e.text : "").join(""),
      toolCalls: calls.map(c => ({ id: c.id, name: c.name, argumentsJson: c.argumentsJson })) });
    messages.push({ role: "tool", toolCallId: calls[0]!.id, name: calls[0]!.name,
      content: JSON.stringify({ file: "DESIGN.md", sha256, content: data }), isError: false });
    const second: ProviderEvent[] = [];
    for await (const event of ollamaAdapter.stream(ctx, { modelId, messages, maxOutputTokens }, signal)) second.push(event);
    expect(second.at(-1)).toMatchObject({ type: "finish", reason: "stop" });
    expect(second.some(e => e.type === "tool_request")).toBe(false);
    const text = second.filter(e => e.type === "text_delta").map(e => e.type === "text_delta" ? e.text : "").join("");
    expect(text).toMatch(/TypeScript/i); expect(text).toMatch(/Rust/i);
    console.log(`[live-tools] model=${modelId} source=DESIGN.md sha256=${sha256} calls=${calls.length} firstUsage=${JSON.stringify(first.find(e => e.type === "usage"))} finalUsage=${JSON.stringify(second.find(e => e.type === "usage"))} answer=${JSON.stringify(text)}`);
  }, 150_000);
});
