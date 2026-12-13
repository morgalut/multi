import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { HarnessRelayLaunchRequest } from "@agent-studio/contracts";
import { NativeHarnessAuthority, NativeHarnessChannel, harnessRelayDigest } from "../src/adapters/native-harness.js";

const request = HarnessRelayLaunchRequest.parse(JSON.parse(readFileSync(new URL("../../../crates/native-core/tests/fixtures/harness-relay-request.json", import.meta.url), "utf8")));
describe("private native harness adapter", () => {
  it("accepts the native empty stderr sentinel and preserves classified terminal diagnostics", async () => {
    const close = vi.fn();
    const native = { close, request: async (method: string) => method === "harness.stdio.poll" ? { hex: "", done: true, code: 1, stderrTail: "", failureKind: "CONFIG_INVALID" } : { closed: true } };
    const channel = new NativeHarnessChannel(native, "00000000-0000-4000-8000-000000000001");
    const ended = new Promise<void>(resolve => { channel.onData(() => {}); channel.onClose(resolve); });
    await ended; expect(channel.termination).toEqual({ code: 1, failureKind: "CONFIG_INVALID" }); expect(close).not.toHaveBeenCalled(); await channel.closeAsync();
  });
  it("matches the Rust canonical purpose-separated request fixture", () => {
    expect(harnessRelayDigest(request)).toBe("7d7457ea895afab66baf95d22f7e3cc0f64bd396e703212f2d80756549132dd0");
    expect(harnessRelayDigest({ ...request, turnInputDigest: "a".repeat(64) })).not.toBe(harnessRelayDigest(request));
  });
  it("closes the existing native port on changed context bytes and launch digest", async () => {
    const close = vi.fn();
    const contextId = "00000000-0000-4000-8000-000000000001";
    const native = { close, request: async (method: string) => method === "harness.context.prepare" ? { contextId, bundleDigest: "0".repeat(64), baseCommit: "a".repeat(40), snapshotDigest: "a".repeat(64), input: "{}", contextBytes: 2, aggregateLimits: true } : { requestDigest: "0".repeat(64) } };
    const authority = new NativeHarnessAuthority(native);
    await expect(authority.prepare([{ path: "a.txt", sha256: "a".repeat(64) }])).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
    await expect(authority.assess(contextId, request)).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
    expect(close).toHaveBeenCalledTimes(2);
  });
});
it('rejects invalid private contracts before native dispatch or connection mutation',async()=>{
 const close=vi.fn(),call=vi.fn(async()=>{throw Error('invalid contracts must not reach native');}),authority=new NativeHarnessAuthority({close,request:call});const before=JSON.stringify(request),contextId='00000000-0000-4000-8000-000000000001';
 await expect(authority.prepare([{path:'a.txt',sha256:'invalid'}])).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 await expect(authority.assess(contextId,{...request,turnInputDigest:'invalid'})).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 await expect(authority.assess(contextId,Object.assign({},request,{grantOriginal:true}))).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 await expect(authority.launch(contextId,request,'invalid','b'.repeat(64))).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 expect(call).not.toHaveBeenCalled();expect(close).not.toHaveBeenCalled();expect(JSON.stringify(request)).toBe(before);
});
it.each(['prepare','assess','launch'] as const)('closes once and preserves unknown outcome without retry after malformed %s response',async operation=>{
 const close=vi.fn(),call=vi.fn<(method:string,params:unknown)=>Promise<unknown>>(async()=>operation==='prepare'?{contextId:'not-a-uuid'}:operation==='assess'?{requestDigest:'invalid'}:{channelId:'not-a-uuid'}),authority=new NativeHarnessAuthority({close,request:call}),contextId='00000000-0000-4000-8000-000000000001';
 const pending=operation==='prepare'?authority.prepare([{path:'a.txt',sha256:'a'.repeat(64)}]):operation==='assess'?authority.assess(contextId,request):authority.launch(contextId,request,'a'.repeat(64),'b'.repeat(64));
 await expect(pending).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});expect(close).toHaveBeenCalledOnce();expect(call).toHaveBeenCalledOnce();expect(call.mock.calls[0]?.[0]).toBe(operation==='prepare'?'harness.context.prepare':operation==='assess'?'harness.launch.assess':'harness.launch.start');
});
