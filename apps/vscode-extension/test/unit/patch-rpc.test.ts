import { describe,expect,it } from "vitest";
import { offeredVersions } from "../../src/handshake.js";
import { RpcClient } from "../../src/rpc-client.js";
import { FakeTransport } from "./helpers.js";
const sessionId="00000000-0000-4000-8000-000000000001";
describe("patch protocol v5",()=>{
 it("offers v5 and refuses patch methods on an older connection without sending",async()=>{
  expect(offeredVersions(true)).toEqual([16, 15,14,13,12,11,10,9,8,7,6,5,4,3,2]);const transport=new FakeTransport();const rpc=new RpcClient(transport,{protocolVersion:4});
  await expect(rpc.request("patch.status",{sessionId})).rejects.toMatchObject({code:"VERSION_MISMATCH"});expect(transport.sent).toHaveLength(0);
 });
 it("does not retry an ambiguous apply and reports unknown outcome",async()=>{
  const transport=new FakeTransport();const rpc=new RpcClient(transport,{protocolVersion:5});
  const operation=rpc.request("patch.capture",{sessionId,patchId:sessionId,scope:["a.txt"],requiredTests:[]});transport.close({kind:"remote",message:"lost"});
  await expect(operation).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});expect(transport.sent).toHaveLength(1);
 });
});
