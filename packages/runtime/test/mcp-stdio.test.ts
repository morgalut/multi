import { describe, expect, it, vi } from "vitest";
import { BrokerStdioTransport } from "../src/mcp/stdio.js";
import type { StdioChannel } from "../src/mcp/ports.js";
function fixture() {
  let data!: (bytes:Uint8Array)=>void;
  let exit!: Parameters<StdioChannel["onExit"]>[0];
  const channel:StdioChannel={write:vi.fn(async()=>{}),close:vi.fn(async()=>{}),onData:f=>{data=f;},onExit:f=>{exit=f;}};
  const transport=new BrokerStdioTransport(channel); const messages=vi.fn(); const errors=vi.fn(); const closed=vi.fn();
  transport.onmessage=messages; transport.onerror=errors; transport.onclose=closed;
  return {channel,transport,messages,errors,closed,data:(s:Uint8Array)=>data(s),exit:()=>exit({code:0,signal:null,stderrTail:""})};
}
describe("brokered STDIO transport",()=>{
  it("caps each frame independently when a chunk finishes one large frame and starts another",async()=>{
    const f=fixture();await f.transport.start();
    const first={jsonrpc:"2.0",id:1,result:{text:"x".repeat(62000)}};
    const second={jsonrpc:"2.0",id:2,result:{text:"y".repeat(18000)}};
    const bytes=new TextEncoder().encode(`${JSON.stringify(first)}\n${JSON.stringify(second)}\n`);
    f.data(bytes.subarray(0,60000));f.data(bytes.subarray(60000,76384));f.data(bytes.subarray(76384));
    expect(f.errors).not.toHaveBeenCalled();expect(f.messages.mock.calls.map(c=>c[0])).toEqual([first,second]);
    await f.transport.close();
  });
  it("reassembles UTF8 messages and writes a bounded newline frame",async()=>{
    const f=fixture();await f.transport.start();
    const bytes=new TextEncoder().encode('{"jsonrpc":"2.0","id":1,"result":{"text":"é🙂"}}\n');
    for(const byte of bytes)f.data(new Uint8Array([byte]));
    expect(f.messages).toHaveBeenCalledWith({jsonrpc:"2.0",id:1,result:{text:"é🙂"}});
    await f.transport.send({jsonrpc:"2.0",method:"ping"});
    expect(f.channel.write).toHaveBeenCalledWith(new TextEncoder().encode('{"jsonrpc":"2.0","method":"ping"}\n'));
    await f.transport.close();expect(f.channel.close).toHaveBeenCalledTimes(1);
  });
  it.each([new Uint8Array(65537),new TextEncoder().encode('{"jsonrpc":"1.0"}\n'),new Uint8Array([255,10])])("closes malformed or oversized protocol data",async(bytes)=>{
    const f=fixture();await f.transport.start();f.data(bytes);await vi.waitFor(()=>expect(f.closed).toHaveBeenCalled());
    expect(f.messages).not.toHaveBeenCalled();expect(f.errors).toHaveBeenCalledTimes(1);
  });
  it("reports a partial final frame and refuses restart",async()=>{
    const f=fixture();await f.transport.start();f.data(new TextEncoder().encode('{'));f.exit();
    await vi.waitFor(()=>expect(f.channel.close).toHaveBeenCalled());
    expect(f.errors).toHaveBeenCalledTimes(1);await expect(f.transport.start()).rejects.toMatchObject({code:"CONFLICT"});
  });
});
