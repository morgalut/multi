import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson, type Event, type McpServerConfig, type Session } from "@agent-studio/contracts";
import { McpControls, McpSecrets } from "../../src/mcp-controls.js";
import { Redactor } from "../../src/redaction.js";
import type { RuntimeRequester } from "../../src/rpc-client.js";

const id = "00000000-0000-4000-8000-000000000001";
const ref = `agentStudio.credential.${id}`;
const session: Session = { id, workspaceId: "ws", mode: "CODE", policy: "MANUAL", policyVersion: 0, status: "active", createdAt: "2026-12-09T00:00:00.000Z" };
const server: McpServerConfig = { id, name: "test", label: "Test", source: "user", enabled: true, createdAt: session.createdAt,
  transport: { kind: "http", url: "https://example.test/mcp", allowedHosts: ["example.test"], allowLoopback: false, auth: { kind: "bearer", credentialRef: ref } } };
function setup() {
  const data = new Map<string, string>([[ref, "provider-secret-sentinel"]]);
  const store = { get: async (k: string) => data.get(k), store: async (k: string, v: string) => { data.set(k, v); }, delete: async (k: string) => { data.delete(k); } };
  const request = vi.fn(async () => ({ accepted: true }));
  const rpc = { request } as unknown as RuntimeRequester;
  const redactor = new Redactor();
  const secrets = new McpSecrets(store, redactor);
  const confirm = vi.fn(async () => true);
  let current: Session | null = session;
  const controls = new McpControls({ rpc, secrets, session: () => current, assertCurrent: () => {}, ui: {
    confirm, input: async () => undefined, pick: async () => undefined, info: () => {}, warn: () => {},
  } });
  return { data, rpc, request, secrets, redactor, controls, confirm, setSession: (s: Session | null) => { current = s; } };
}
function pending(): Event {
  const request = { id, sessionId: id, runId: id, serverId: id, namespacedToolId: "mcp__test__read", schemaHash: "a".repeat(64), argumentsDigest: "b".repeat(64), classification: "unknown" as const, mode: "CODE" as const, policyVersion: 0, expiresAt: Date.now() + 60000 };
  return { id, sessionId: id, seq: 1, traceId: id, timestamp: session.createdAt, payload: { kind: "mcp.tool_call_pending", runId: id, toolCallId: "call-1", request, requestDigest: createHash("sha256").update(canonicalJson(request)).digest("hex"), argumentsJson: "{}" } };
}
describe("MCP controls", () => {
  it("keeps an unanswered modal pending with no decision, no duplicate prompt and no session mutation",async()=>{
    const s=setup(),event=pending();let answer!:(value:boolean)=>void,shown!:()=>void;const opened=new Promise<void>(resolve=>{shown=resolve;});
    s.confirm.mockImplementation(()=>{shown();return new Promise<boolean>(resolve=>{answer=resolve;});});
    const operation=s.controls.onEvent(event,"live");await opened;await s.controls.onEvent(event,"live");
    expect(s.request).not.toHaveBeenCalled();expect(s.confirm).toHaveBeenCalledOnce();answer(false);await operation;
    expect(s.request).toHaveBeenCalledExactlyOnceWith("mcp.toolcall.decide",expect.objectContaining({decision:"deny"}));expect(session.mode).toBe("CODE");expect(session.policy).toBe("MANUAL");
  });
  it("does not infer consent or retry when the modal rejects",async()=>{
    const s=setup(),event=pending();s.confirm.mockRejectedValue(Error("consent UI unavailable"));
    await expect(s.controls.onEvent(event,"live")).rejects.toThrow("consent UI unavailable");await s.controls.onEvent(event,"live");
    expect(s.request).not.toHaveBeenCalled();expect(s.confirm).toHaveBeenCalledOnce();
  });
  it("does not replay an approval after a lost decision response",async()=>{
    const s=setup(),event=pending();s.request.mockRejectedValue(Error("UNKNOWN_OUTCOME: decision response lost"));
    await expect(s.controls.onEvent(event,"live")).rejects.toThrow("UNKNOWN_OUTCOME");await s.controls.onEvent(event,"live");
    expect(s.request).toHaveBeenCalledOnce();expect(s.confirm).toHaveBeenCalledOnce();
  });
  it("never reads provider keys and binds MCP secrets to server and endpoint", async () => {
    const s = setup();
    await s.secrets.provide(s.rpc, server);
    expect(s.request).not.toHaveBeenCalled();
    await s.secrets.save(server, ref, "mcp-secret-sentinel");
    expect(s.data.get(ref)).toBe("provider-secret-sentinel");
    await s.secrets.provide(s.rpc, server);
    expect(s.request).toHaveBeenCalledWith("mcp.credentials.provide", { serverId: id, credentialRef: ref, secret: "mcp-secret-sentinel" });
    s.request.mockClear();
    await s.secrets.provide(s.rpc, { ...server, transport: { ...server.transport, url: "https://other.test/mcp" } as McpServerConfig["transport"] });
    expect(s.request).not.toHaveBeenCalled();
    expect(s.redactor.redact("mcp-secret-sentinel")).toBe("[REDACTED]");
  });
  it("prompts only for live approval, once, and sends the shown digest", async () => {
    const s = setup(); const event = pending();
    await s.controls.onEvent(event, "replay");
    expect(s.confirm).not.toHaveBeenCalled();
    s.setSession({ ...session, status: "running" });
    await s.controls.onEvent(event, "live");
    await s.controls.onEvent(event, "live");
    expect(s.confirm).toHaveBeenCalledTimes(1);
    if (event.payload.kind !== "mcp.tool_call_pending") throw new Error("fixture");
    expect(s.request).toHaveBeenCalledWith("mcp.toolcall.decide", { request: event.payload.request, shownDigest: event.payload.requestDigest, decision: "approve" });
    expect(s.confirm.mock.calls[0]?.join(" ")).toContain(event.payload.requestDigest);
  });
  it("does not approve when the session policy changes while the modal is open", async () => {
    const s = setup();
    s.confirm.mockImplementation(async () => { s.setSession({ ...session, policyVersion: 1 }); return true; });
    await s.controls.onEvent(pending(), "live");
    expect(s.request).not.toHaveBeenCalled();
  });
  it("dismissal denies; invalid digests never prompt", async () => {
    const s = setup(); const event = pending();
    if (event.payload.kind !== "mcp.tool_call_pending") throw new Error("fixture");
    await s.controls.onEvent({ ...event, payload: { ...event.payload, requestDigest: "c".repeat(64) } }, "live");
    expect(s.confirm).not.toHaveBeenCalled();
    s.confirm.mockResolvedValue(false);
    await s.controls.onEvent(event, "live");
    expect(s.request).toHaveBeenCalledWith("mcp.toolcall.decide", expect.objectContaining({ decision: "deny" }));
  });
});
