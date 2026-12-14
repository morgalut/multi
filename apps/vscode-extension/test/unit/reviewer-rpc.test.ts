import { describe, expect, it } from "vitest";
import { RpcClient } from "../../src/rpc-client.js";
import { offeredVersions } from "../../src/handshake.js";
import { FakeTransport } from "./helpers.js";
const id = "00000000-0000-4000-8000-000000000001";
describe("reviewer protocol v7", () => {
  it("offers v7 while keeping legacy versions and refuses reviewer calls on v6 without dispatch", async () => {
    expect(offeredVersions(true)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(offeredVersions(false)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
    const transport = new FakeTransport(); const rpc = new RpcClient(transport, { protocolVersion: 6 });
    await expect(rpc.request("reviewer.memoryPolicy", { sessionId: id })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]); rpc.close();
  });
  it("never retries an uncertain human disposition", async () => {
    const transport = new FakeTransport(); const rpc = new RpcClient(transport, { protocolVersion: 7 });
    const pending = rpc.request("reviewer.disposition", { sessionId: id, findingId: id, expectedFingerprint: "a".repeat(64), disposition: "accepted", reason: "Inspected cited source", resolutionReviewId: null });
    transport.close({ kind: "remote", message: "lost" });
    await expect(pending).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(transport.sent).toHaveLength(1);
  });
});
