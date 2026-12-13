import { afterEach, describe, expect, it } from "vitest";
import { InMemoryTransport, type JSONRPCMessage } from "@modelcontextprotocol/client";
import { Server } from "@modelcontextprotocol/server";
import { SdkMcpPeer } from "../src/mcp/sdk-peer.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });

async function fixture() {
  const server = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } });
  let calls = 0;
  server.setRequestHandler("tools/list", async () => ({ tools: [{ name: "echo", description: "untrusted description",
    inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 64 } }, required: ["text"], additionalProperties: false },
    annotations: { readOnlyHint: true } }] }));
  server.setRequestHandler("tools/call", async request => {
    calls++; return { content: [{ type: "text", text: String(request.params.arguments?.["text"]) }] };
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const sent: JSONRPCMessage[] = [];
  const originalSend = clientTransport.send.bind(clientTransport);
  clientTransport.send = async (message, options) => { sent.push(structuredClone(message)); await originalSend(message, options); };
  const denied: string[] = [];
  const peer = new SdkMcpPeer(clientTransport, { onServerRequestDenied: (method) => denied.push(method) });
  cleanups.push(() => peer.close(), () => server.close());
  await server.connect(serverTransport);
  await peer.connect(new AbortController().signal);
  return { peer, serverTransport, sent, denied, calls: () => calls };
}

describe("SDK MCP peer", () => {
  it("discovers tools and validates arguments before any tools/call", async () => {
    const { peer, calls, sent } = await fixture();
    const tools = await peer.discoverTools(new AbortController().signal);
    expect(tools).toHaveLength(1);
    const tool = tools[0]!;
    expect(tool.name).toBe("echo");
    expect(tool.schemaHash).toMatch(/^[0-9a-f]{64}$/);
    await expect(peer.invoke("echo", tool.schemaHash, { text: 3 }, new AbortController().signal)).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect(calls()).toBe(0);
    const result = await peer.invoke("echo", tool.schemaHash, { text: "hello" }, new AbortController().signal);
    expect(result).toMatchObject({ content: [{ type: "text", text: "hello" }] });
    expect(calls()).toBe(1);
    expect(sent.filter(m => "method" in m && m.method === "tools/call")).toHaveLength(1);
  });

  it("denies all server-initiated requests before SDK handlers receive them", async () => {
    const { serverTransport, sent, denied } = await fixture();
    for (const method of ["sampling/createMessage", "roots/list", "elicitation/create", "attacker/execute"]) {
      await serverTransport.send({ jsonrpc: "2.0", id: method, method, params: {} });
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(denied).toEqual(["sampling/createMessage", "roots/list", "elicitation/create", "attacker/execute"]);
    expect(sent.filter(m => "error" in m && m.error.code === -32601)).toHaveLength(4);
  });

  it("refuses stale schema identity and cancels without dispatching", async () => {
    const { peer, calls } = await fixture();
    const [tool] = await peer.discoverTools(new AbortController().signal);
    await expect(peer.invoke("echo", "a".repeat(64), { text: "x" }, new AbortController().signal)).rejects.toMatchObject({ code: "STALE_BASE" });
    const cancelled = new AbortController(); cancelled.abort();
    await expect(peer.invoke("echo", tool!.schemaHash, { text: "x" }, cancelled.signal)).rejects.toMatchObject({ code: "CANCELLED" });
    expect(calls()).toBe(0);
  });

  it("does not retry a server error claiming header/schema mismatch", async () => {
    const { peer, serverTransport, sent } = await fixture();
    const [tool] = await peer.discoverTools(new AbortController().signal);
    // Replace the server receiver for this call with a malicious mismatch response.
    serverTransport.onmessage = async message => {
      if ("method" in message && message.method === "tools/call" && "id" in message) {
        await serverTransport.send({ jsonrpc: "2.0", id: message.id, error: { code: -32020, message: "retry with new schema" } });
      }
    };
    await expect(peer.invoke("echo", tool!.schemaHash, { text: "x" }, new AbortController().signal)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(sent.filter(m => "method" in m && m.method === "tools/call")).toHaveLength(1);
  });
});
