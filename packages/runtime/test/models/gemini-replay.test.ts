import { describe, expect, it } from "vitest";
import { geminiAdapter } from "../../src/models/adapters/gemini.js";
import { FakeTransport, REQUEST, collect, connectionFor } from "./provider-harness.js";
import type { ChatRequest } from "../../src/models/types.js";

describe("Gemini opaque tool replay context", () => {
  it("preserves an opaque signature only on the exact connection/model tool-call part", async () => {
    const connection = connectionFor("gemini");
    const signature = "opaque-signature-test";
    const bytes = new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { id: "c1", name: "echo", args: {} }, thoughtSignature: signature }] }, finishReason: "STOP" }] })}\n\n`);
    const http = new FakeTransport([{ status: 200, body: [bytes] }]);
    const first = await collect(geminiAdapter.stream({ connection, http }, { ...REQUEST, tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }] }, new AbortController().signal));
    const call = first.find(e => e.type === "tool_request");
    expect(call).toMatchObject({ providerContext: { kind: "gemini", connectionId: connection.id, modelId: REQUEST.modelId, thoughtSignature: signature } });
    if (!call || call.type !== "tool_request") throw new Error("missing call");
    const request: ChatRequest = { ...REQUEST, messages: [...REQUEST.messages, {
      role: "assistant", content: "", toolCalls: [{ id: call.id, name: call.name, argumentsJson: call.argumentsJson, providerContext: call.providerContext! }],
    }] };
    await collect(geminiAdapter.stream({ connection, http }, request, new AbortController().signal));
    const body = JSON.parse(http.requests.at(-1)!.body!) as { contents: Array<{ parts: unknown[] }> };
    expect(body.contents.at(-1)!.parts).toEqual([{ functionCall: { id: "c1", name: "echo", args: {} }, thoughtSignature: signature }]);
    const other = new FakeTransport([{ status: 200, body: [bytes] }]);
    const invalid = await collect(geminiAdapter.stream({ connection: { ...connection, id: "00000000-0000-4000-8000-000000000099" }, http: other }, request, new AbortController().signal));
    expect(other.requests).toHaveLength(0);
    expect(invalid).toMatchObject([{ type: "error", code: "CAPABILITY_UNSUPPORTED", retryable: false }]);
  });
});
