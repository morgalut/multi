import { describe, expect, it } from "vitest";
import { RpcClient } from "../../src/rpc-client.js";
import { offeredVersions } from "../../src/handshake.js";
import { FakeTransport } from "./helpers.js";
const id = "00000000-0000-4000-8000-000000000001";
describe("orchestration protocol v8", () => {
  it("offers v10 and refuses orchestrator methods on v7 without dispatch", async () => {
    expect(offeredVersions(true)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(offeredVersions(false)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
    const transport = new FakeTransport(); const rpc = new RpcClient(transport, { protocolVersion: 7 });
    await expect(rpc.request("orchestrator.list", { sessionId: id, afterId: null, limit: 16 })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]); rpc.close();
  });
  it("never retries an uncertain start", async () => {
    const transport = new FakeTransport(); const rpc = new RpcClient(transport, { protocolVersion: 8 });
    const pending = rpc.request("orchestrator.start", { sessionId: id, runId: id, planDigest: "a".repeat(64) });
    transport.close({ kind: "remote", message: "lost" });
    await expect(pending).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(transport.sent).toHaveLength(1);
  });
});
