import { expect, it } from "vitest";
import { ContextRuntimeMethods } from "@agent-studio/contracts";
import { RpcClient } from "../../src/rpc-client.js";
import { FakeTransport } from "./helpers.js";
it("refuses every context operation on all older protocols without dispatch", async () => {
  for (let version = 1; version <= 8; version++) {
    const transport = new FakeTransport(), rpc = new RpcClient(transport, { protocolVersion: version });
    for (const method of Object.keys(ContextRuntimeMethods) as (keyof typeof ContextRuntimeMethods)[]) await expect(rpc.request(method, {} as never)).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]); rpc.close();
  }
});
