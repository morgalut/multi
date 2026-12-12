import { describe, expect, it } from "vitest";
import { remoteAdapters } from "../../src/models/adapters/remote.js";
import type { ChatRequest } from "../../src/models/types.js";
import { FakeTransport, REQUEST, collect, connectionFor, fixtureResponses, loadFixtures } from "./provider-harness.js";

const schema = { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false };
const request: ChatRequest = {
  ...REQUEST,
  tools: [{ name: "mcp__repo__read", description: "Read approved source", inputSchema: schema }],
  messages: [
    ...REQUEST.messages,
    { role: "assistant", content: "Checking.", toolCalls: [{ id: "call-1", name: "mcp__repo__read", argumentsJson: '{"path":"Cargo.toml"}' }, { id: "call-2", name: "mcp__repo__read", argumentsJson: '{"path":"missing"}' }] },
    { role: "tool", toolCallId: "call-1", name: "mcp__repo__read", content: "[workspace]", isError: false },
    { role: "tool", toolCallId: "call-2", name: "mcp__repo__read", content: "Denied", isError: true },
  ],
};

describe.each(remoteAdapters)("request-side tool format: $kind", adapter => {
  it("preserves tool definitions, call identities, parsed arguments and error results", async () => {
    const fixture = loadFixtures(adapter.kind).find(f => f.name === "stream-text")!;
    const http = new FakeTransport(fixtureResponses(fixture));
    await collect(adapter.stream({ connection: connectionFor(adapter.kind as Exclude<typeof adapter.kind, "fake">), http }, request, new AbortController().signal));
    const body = JSON.parse(http.requests[0]!.body!) as Record<string, unknown>;
    if (adapter.kind === "openai_compatible" || adapter.kind === "openrouter") {
      expect(body["tools"]).toEqual([{ type: "function", function: { name: "mcp__repo__read", description: "Read approved source", parameters: schema } }]);
      expect(body["messages"]).toEqual([
        ...REQUEST.messages,
        { role: "assistant", content: "Checking.", tool_calls: [{ id: "call-1", type: "function", function: { name: "mcp__repo__read", arguments: '{"path":"Cargo.toml"}' } }, { id: "call-2", type: "function", function: { name: "mcp__repo__read", arguments: '{"path":"missing"}' } }] },
        { role: "tool", tool_call_id: "call-1", content: "[workspace]" }, { role: "tool", tool_call_id: "call-2", content: "Denied" },
      ]);
    } else if (adapter.kind === "ollama") {
      expect(body["tools"]).toEqual([{ type: "function", function: { name: "mcp__repo__read", description: "Read approved source", parameters: schema } }]);
      expect(body["messages"]).toEqual([
        ...REQUEST.messages,
        { role: "assistant", content: "Checking.", tool_calls: [{ function: { name: "mcp__repo__read", arguments: { path: "Cargo.toml" } } }, { function: { name: "mcp__repo__read", arguments: { path: "missing" } } }] },
        { role: "tool", tool_name: "mcp__repo__read", content: "[workspace]" }, { role: "tool", tool_name: "mcp__repo__read", content: "Denied" },
      ]);
    } else if (adapter.kind === "anthropic") {
      expect(body["tools"]).toEqual([{ name: "mcp__repo__read", description: "Read approved source", input_schema: schema }]);
      expect(body["messages"]).toEqual([
        { role: "user", content: "Say hi" },
        { role: "assistant", content: [{ type: "text", text: "Checking." }, { type: "tool_use", id: "call-1", name: "mcp__repo__read", input: { path: "Cargo.toml" } }, { type: "tool_use", id: "call-2", name: "mcp__repo__read", input: { path: "missing" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call-1", content: "[workspace]", is_error: false }, { type: "tool_result", tool_use_id: "call-2", content: "Denied", is_error: true }] },
      ]);
    } else if (adapter.kind === "gemini") {
      expect(body["tools"]).toEqual([{ functionDeclarations: [{ name: "mcp__repo__read", description: "Read approved source", parametersJsonSchema: schema }] }]);
      expect(body["contents"]).toEqual([
        { role: "user", parts: [{ text: "Say hi" }] },
        { role: "model", parts: [{ text: "Checking." }, { functionCall: { id: "call-1", name: "mcp__repo__read", args: { path: "Cargo.toml" } } }, { functionCall: { id: "call-2", name: "mcp__repo__read", args: { path: "missing" } } }] },
        { role: "user", parts: [{ functionResponse: { id: "call-1", name: "mcp__repo__read", response: { result: "[workspace]" } } }, { functionResponse: { id: "call-2", name: "mcp__repo__read", response: { error: "Denied" } } }] },
      ]);
    }
  });
});
