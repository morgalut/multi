import { describe, expect, it, vi } from "vitest";
import type { Session } from "@agent-studio/contracts";
import { runModelToolLoop, fitHistory } from "../src/application/model-tool-loop.js";
import { ModelGateway, type GatewayEvent } from "../src/models/gateway.js";
import { AdapterRegistry } from "../src/models/registry.js";
import { CredentialVault } from "../src/models/credentials.js";
import type { RuntimeToolGateway } from "../src/mcp/ports.js";
import { CLOUD_ID, conn, scriptedAdapter, target } from "./model-helpers.js";

const session: Session = { id: "00000000-0000-4000-8000-000000000002", workspaceId: "workspace", mode: "CODE", policy: "MANUAL", policyVersion: 7, status: "running", createdAt: "2026-12-09T00:00:00.000Z" };
const runId = "00000000-0000-4000-8000-000000000003";
const tool = { name: "mcp__repo__read", description: "Read", inputSchema: { type: "object" } };
const call = { type: "tool_request" as const, id: "call-1", name: tool.name, argumentsJson: "{}", valid: true, error: null };
async function fixture(options: { unknown?: boolean; repeat?: boolean; tooMany?: boolean } = {}) {
  const provider = scriptedAdapter("openai_compatible", { model: (_attempt, request) => {
    if (options.repeat || !request.messages.some(m => m.role === "tool")) {
      return [...Array.from({ length: options.tooMany ? 5 : 1 }, (_, i) => ({ ...call, id: `call-${i + 1}` })),
        { type: "usage", inputTokens: 5, outputTokens: 3 }, { type: "finish", reason: "tool_calls" }];
    }
    return [{ type: "text_delta", text: "TypeScript and Rust" }, { type: "usage", inputTokens: 9, outputTokens: 4 }, { type: "finish", reason: "stop" }];
  } }, [{ modelId: "model", displayName: "Model", capabilities: { streaming: "supported", toolCalling: "supported" } }]);
  const gateway = new ModelGateway({ registry: new AdapterRegistry([provider.adapter]), vault: new CredentialVault() });
  const connection = conn(CLOUD_ID);
  const [info] = await gateway.probe(connection, session.createdAt);
  const tools: RuntimeToolGateway = { definitions: () => [tool], call: vi.fn(async () => ({ content: "real source result", isError: !!options.unknown, outcome: options.unknown ? "unknown" as const : "ok" as const })) };
  const events: GatewayEvent[] = [];
  const run = () => runModelToolLoop({ gateway, tools, session, runId, primary: { ...target(connection, "model"), info: info! }, fallback: null,
    messages: [{ role: "user", content: "Read the source and answer" }], signal: new AbortController().signal, emit: e => events.push(e) });
  return { provider, tools, run, events };
}

describe("bounded model-to-tool loop", () => {
  it("routes calls through the tool port, feeds back matching tool identities and sums actual usage", async () => {
    const f = await fixture();
    const outcome = await f.run();
    expect(outcome).toMatchObject({ kind: "finished", finishReason: "stop", usage: { inputTokens: 14, outputTokens: 7, costMicroUsd: null } });
    expect(f.tools.call).toHaveBeenCalledWith(session, runId, "1:call-1", tool.name, "{}", expect.any(AbortSignal));
    expect(f.provider.calls[1]!.request.messages).toMatchObject([
      { role: "user" }, { role: "assistant", toolCalls: [{ id: "call-1", name: tool.name, argumentsJson: "{}" }] },
      { role: "tool", toolCallId: "call-1", content: "real source result" },
    ]);
    expect(f.events.find(e => e.type === "tool_request")).toMatchObject({ toolCallId: "1:call-1" });
  });

  it("stops on an unknown remote outcome without another model call or a tool retry", async () => {
    const f = await fixture({ unknown: true });
    expect(await f.run()).toMatchObject({ kind: "failed", code: "UNKNOWN_OUTCOME" });
    expect(f.provider.calls).toHaveLength(1); expect(f.tools.call).toHaveBeenCalledTimes(1);
  });

  it("caps tool rounds and validates the whole round before dispatching any call", async () => {
    const excessive = await fixture({ tooMany: true });
    expect(await excessive.run()).toMatchObject({ kind: "failed", code: "BUDGET_EXCEEDED" });
    expect(excessive.tools.call).not.toHaveBeenCalled();
    const repeat = await fixture({ repeat: true });
    expect(await repeat.run()).toMatchObject({ kind: "failed", code: "BUDGET_EXCEEDED" });
    expect(repeat.tools.call).toHaveBeenCalledTimes(8);
    expect(repeat.provider.calls).toHaveLength(9);
  });
});

it("drops the oldest whole turns to make room for tools, never the system text or newest request", () => {
  const big = "x".repeat(20_000);
  const messages = [{ role: "system", content: "rules" }, { role: "user", content: `old ${big}` }, { role: "assistant", content: big }, { role: "user", content: "recent" }, { role: "assistant", content: "answer" }, { role: "user", content: "newest" }] as Parameters<typeof fitHistory>[0];
  fitHistory(messages, 4096);
  expect(messages.map(m => m.content)).toEqual(["rules", "recent", "answer", "newest"]);
});
