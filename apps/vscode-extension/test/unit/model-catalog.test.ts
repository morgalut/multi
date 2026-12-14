import { expect, it } from "vitest";
import { listModelCatalog, listModelConnections } from "../../src/model-catalog.js";
import type { RuntimeRequester } from "../../src/rpc-client.js";
const cid="00000000-0000-4000-8000-000000000001",revision="a".repeat(64);
it("reads every bounded model page without probing or inference",async()=>{
 let calls=0;const rpc={version:12,request:async(method:string,p:{after:{modelId:string}|null})=>{
 expect(method).toBe("models.catalogPage");calls++;const start=p.after?Number(p.after.modelId)+1:0;
 const items=Array.from({length:Math.min(16,500-start)},(_,i)=>({connectionId:cid,modelId:String(start+i)}));
 return {items,next:start+items.length<500?items.at(-1):null,revision};
 }} as unknown as RuntimeRequester;
 expect(await listModelCatalog(rpc,cid)).toHaveLength(500);expect(calls).toBe(32);
});
it("refuses repeated pages instead of looping",async()=>{
 let calls=0;const row={connectionId:cid,modelId:"one"};const rpc={version:12,request:async()=>{calls++;return {items:[row],next:row,revision};}} as unknown as RuntimeRequester;
 await expect(listModelCatalog(rpc)).rejects.toThrow(/repeated/);expect(calls).toBe(2);
});
it("refuses a catalog revision change",async()=>{
 let calls=0;const rpc={version:12,request:async()=>({items:[{id:String(++calls)}],next:String(calls),revision:calls===1?revision:"b".repeat(64)})} as unknown as RuntimeRequester;
 await expect(listModelConnections(rpc)).rejects.toThrow(/changed/);expect(calls).toBe(2);
});
it("uses bounded legacy reads for older peers",async()=>{
 const methods:string[]=[];const rpc={version:11,request:async(method:string)=>{methods.push(method);return [];}} as unknown as RuntimeRequester;
 expect(await listModelCatalog(rpc)).toEqual([]);expect(await listModelConnections(rpc)).toEqual([]);expect(methods).toEqual(["models.list","models.connections.list"]);
});
