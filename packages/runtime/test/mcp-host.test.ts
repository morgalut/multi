import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventPayload, McpServerConfigInput, Session } from "@agent-studio/contracts";
import { McpHost } from "../src/mcp/host.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import type { NativeSafetyConnection } from "../src/adapters/native-safety.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
const cleanups: Array<() => Promise<void>> = [];
beforeEach(() => { tmp = tempDir(); });
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); tmp.cleanup(); });
const config: McpServerConfigInput = {
  id: "00000000-0000-4000-8000-000000000004", name: "fake", label: "Fake", source: "user", enabled: true,
  transport: { kind: "http", url: "https://mcp.example.invalid/mcp", allowedHosts: ["mcp.example.invalid"], allowLoopback: false, auth: { kind: "none" } },
};
const pin: Session = { id: "00000000-0000-4000-8000-000000000002", workspaceId: "workspace", mode: "CODE", policy: "MANUAL", policyVersion: 7, status: "active", createdAt: "2026-12-09T00:00:00.000Z" };
function make() {
  const ids = seqIds(901);
  const uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  const native = { request: vi.fn(async () => ({ recorded: true })), close: vi.fn() };
  const release = vi.fn();
  const safety = { acquireMcp: vi.fn(async () => ({ native: native as unknown as NativeSafetyConnection, snapshotDigest: "a".repeat(64), release })) };
  const peer = {
    connect: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
    discoverTools: vi.fn(async () => [{ name: "echo", inputSchema: { type: "object" as const }, schemaHash: "b".repeat(64), annotations: { readOnlyHint: true } }]),
    discoverResources: vi.fn(async () => [{ name: "fixture", uri: "test://fixture" }]),
    discoverPrompts: vi.fn(async () => [{ name: "review", description: "Untrusted", arguments: [] }]),
    info: () => ({ protocolVersion: "2025-11-25", serverInfo: { name: "fake", version: "1" } }),
    invoke: vi.fn(async () => ({ content: [] })),
  };
  const openPeer = vi.fn(() => peer);
  const events: EventPayload[] = [];
  const host = new McpHost({ uow, ids, clock: fixedClock(), safety, getSession: () => pin,
    emit: (_id, event) => events.push(event), openPeer });
  cleanups.push(async () => { await host.close(); uow.close(); });
  return { host, uow, safety, release, peer, openPeer, events, native };
}

describe("MCP host connection lifecycle", () => {
  it("survives several tool-change notices in a row with one discovery at a time", async () => {
    const f = make();
    await f.host.handle("mcp.servers.upsert", { server: config });
    await f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    const callbacks = (f.openPeer.mock.calls as unknown as [unknown, unknown, { onToolsChanged: () => void }][])[0]![2];
    const before = f.peer.discoverTools.mock.calls.length;
    callbacks.onToolsChanged(); callbacks.onToolsChanged(); callbacks.onToolsChanged();
    await vi.waitFor(() => expect(f.peer.discoverTools.mock.calls.length).toBe(before + 2));
    await vi.waitFor(() => expect(f.host.definitions({ ...pin, status: "running" })).toHaveLength(1));
    expect(f.peer.close).not.toHaveBeenCalled();
  });

  it("does not connect on upsert/import, and discovers tools/resources/prompts only after explicit connect", async () => {
    const f = make();
    await f.host.handle("mcp.servers.upsert", { server: config });
    expect(f.openPeer).not.toHaveBeenCalled();
    expect(f.safety.acquireMcp).not.toHaveBeenCalled();
    await f.host.handle("mcp.import.preview", { sourcePath: ".mcp.json", content: '{"mcpServers":{"another":{"command":"/tools/server"}}}' });
    expect(await f.host.handle("mcp.servers.list", {})).toHaveLength(1);
    const connected = await f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    expect(connected).toMatchObject({ status: { state: "connected" }, launch: null });
    expect(f.safety.acquireMcp).toHaveBeenCalledTimes(1);
    const tools = await f.host.handle("mcp.tools.list", { serverId: config.id });
    expect(tools).toMatchObject([{ toolName: "echo", classification: "unknown" }]);
    expect(await f.host.handle("mcp.resources.list", { serverId: config.id })).toMatchObject([{ uri: "test://fixture" }]);
    expect(await f.host.handle("mcp.prompts.list", { serverId: config.id })).toMatchObject([{ name: "review" }]);
    expect(f.events.some(e => e.kind === "mcp.tools_changed")).toBe(true);
    expect(f.host.definitions({ ...pin, status: "running" })).toHaveLength(1);
    await f.host.handle("mcp.disconnect", { serverId: config.id });
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(await f.host.handle("mcp.tools.list", { serverId: config.id })).toEqual([]);
  });

  it("binds classification to current schema and clears it when configuration changes", async () => {
    const f = make();
    await f.host.handle("mcp.servers.upsert", { server: config });
    await f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    await expect(f.host.handle("mcp.tools.classify", { serverId: config.id, toolName: "echo", schemaHash: "c".repeat(64), classification: "read_only" })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(await f.host.handle("mcp.tools.classify", { serverId: config.id, toolName: "echo", schemaHash: "b".repeat(64), classification: "read_only" })).toMatchObject({ classification: "read_only" });
    await f.host.handle("mcp.servers.upsert", { server: { ...config, label: "Changed" } });
    expect(f.peer.close).toHaveBeenCalledTimes(1);
    await f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    expect(await f.host.handle("mcp.tools.list", { serverId: config.id })).toMatchObject([{ classification: "unknown" }]);
  });

  it("does not retain a late connection after disconnect or leak its native lease", async () => {
    const f = make();
    let finish!: () => void;
    f.peer.connect.mockImplementation(() => new Promise<void>(r => { finish = r; }));
    await f.host.handle("mcp.servers.upsert", { server: config });
    const connecting = f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    const rejected = expect(connecting).rejects.toMatchObject({ code: "CANCELLED" });
    await vi.waitFor(() => expect(f.peer.connect).toHaveBeenCalled());
    await f.host.handle("mcp.disconnect", { serverId: config.id });
    finish(); await rejected;
    expect(await f.host.handle("mcp.status.list", {})).toMatchObject([{ state: "disconnected" }]);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it("fails closed without a broker and rejects undeclared credential references", async () => {
    const f = make();
    await f.host.handle("mcp.servers.upsert", { server: config });
    f.safety.acquireMcp.mockRejectedValue(Object.assign(new Error("unavailable"), { code: "UNSUPPORTED_ISOLATION" }));
    await expect(f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id })).rejects.toMatchObject({ code: "UNSUPPORTED_ISOLATION" });
    expect(f.openPeer).not.toHaveBeenCalled();
    await expect(f.host.handle("mcp.credentials.provide", { serverId: config.id, credentialRef: "agentStudio.credential.00000000-0000-4000-8000-000000000004", secret: "sentinel" })).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(f.host.handle("mcp.launch.shell", {})).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("closes the connection when recording a classification or disconnect event fails", async () => {
    const f = make();
    await f.host.handle("mcp.servers.upsert", { server: config });
    await f.host.handle("mcp.connect", { serverId: config.id, sessionId: pin.id });
    const write = vi.spyOn(f.uow, "write").mockImplementationOnce(() => { throw new Error("storage unavailable"); });
    await expect(f.host.handle("mcp.tools.classify", { serverId: config.id, toolName: "echo", schemaHash: "b".repeat(64), classification: "read_only" })).rejects.toThrow();
    expect(f.peer.close).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(f.host.definitions(pin)).toEqual([]);
    write.mockRestore();
  });
});
