import { describe, expect, it } from "vitest";
import { RpcClient } from "../../src/rpc-client.js";
import { offeredVersions } from "../../src/handshake.js";
import { FakeTransport } from "./helpers.js";
const sessionId = "00000000-0000-4000-8000-000000000001";
describe("workflow protocol version gate", () => {
  it("offers v6 and refuses workflow calls locally on v5 peers", async () => {
    expect(offeredVersions(true)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(offeredVersions(false)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
    const transport = new FakeTransport(); const rpc = new RpcClient(transport, { protocolVersion: 5 });
    await expect(rpc.request("workflow.plan.list", { sessionId, afterId: null, limit: 16 })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]); rpc.close();
  });
});
