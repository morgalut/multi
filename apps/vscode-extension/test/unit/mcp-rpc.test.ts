import { describe, expect, it } from "vitest";
import { offeredVersions } from "../../src/handshake.js";
import { RpcClient } from "../../src/rpc-client.js";
import { FakeTransport } from "./helpers.js";

describe("MCP extension protocol", () => {
  it("offers v5 with compatible older MCP versions", () => {
    expect(offeredVersions(true)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(offeredVersions(false)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
  });
  it("rejects MCP locally on a v3 worker", async () => {
    const transport = new FakeTransport();
    const rpc = new RpcClient(transport, { protocolVersion: 3 });
    await expect(rpc.request("mcp.servers.list", {})).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]);
  });
  it("validates MCP responses and treats a lost mutation as unknown without retry", async () => {
    const transport = new FakeTransport();
    const rpc = new RpcClient(transport, { protocolVersion: 4 });
    const list = rpc.request("mcp.servers.list", {});
    transport.deliver({ type: "response", id: 1, result: [] });
    await expect(list).resolves.toEqual([]);
    const change = rpc.request("mcp.disconnect", { serverId: "00000000-0000-4000-8000-000000000001" });
    transport.close({ kind: "remote", message: "lost" });
    await expect(change).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(transport.sent).toHaveLength(2);
  });
});
