import { PassThrough } from "node:stream";
import { createWorker, type WorkerHandle } from "../src/worker/protocol-server.js";
import { expect, it } from "vitest";
import { RuntimeService, RESPONSE_BUDGET_BYTES } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { tempDir, fixedClock, seqIds, FrameClient } from "./helpers.js";
import { conn, CLOUD_ID } from "./model-helpers.js";
import type { ModelInfo } from "@agent-studio/contracts";
it("keeps large cached model lists inside one frame without deleting cached models",async()=>{
 const tmp=tempDir(),ids=seqIds(990),clock=fixedClock(),uow=SqliteUnitOfWork.open(tmp.db,{ids,clock}),service=new RuntimeService({uow,ids,clock});
 let worker:WorkerHandle|undefined;
 try{
  const {createdAt:_,...connection}=conn(CLOUD_ID);void _;await service.handle("models.connections.upsert",{connection});
  const models:ModelInfo[]=Array.from({length:500},(_,i)=>({connectionId:CLOUD_ID,modelId:`model-${String(i).padStart(4,"0")}`,displayName:"Model "+"x".repeat(110),capabilities:{streaming:"supported",toolCalling:"unknown",structuredOutput:"unknown",cancellation:"supported",contextTokens:100000,maxOutputTokens:4000},capabilityVersion:"a".repeat(64),probedAt:clock.nowIso()}));
  uow.write(tx=>tx.models.replaceModels(CLOUD_ID,models));
  const result=await service.handle("models.list",{});expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(RESPONSE_BUDGET_BYTES);
  expect(uow.read(tx=>tx.models.listModels())).toHaveLength(500);
  const input=new PassThrough(),output=new PassThrough();worker=createWorker({input,output,service});const client=new FrameClient(input,output);client.hello([12]);await client.wait(m=>m["type"]==="hello_ack");
  const all:ModelInfo[]=[];let after: {connectionId:string;modelId:string}|null=null,revision:string|null=null;
  for(let page=0;page<40;page++){
   client.send({type:"request",id:page+1,method:"models.catalogPage",params:{connectionId:CLOUD_ID,after,revision}});
   const response=await client.response(page+1);expect(response["error"]).toBeUndefined();
   const result=response["result"] as {items:ModelInfo[];next:{connectionId:string;modelId:string}|null;revision:string};
   expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(RESPONSE_BUDGET_BYTES);expect(result.items.length).toBeLessThanOrEqual(16);
   all.push(...result.items);revision=result.revision;after=result.next;if(!after)break;
  }
  expect(all).toEqual(models);
  await expect(service.handle("models.catalogPage",{connectionId:CLOUD_ID,after:{connectionId:CLOUD_ID,modelId:models[0]!.modelId},revision:"0".repeat(64)})).rejects.toMatchObject({code:"STALE_BASE"});
  await expect(service.handle("models.catalogPage",{connectionId:CLOUD_ID,after:null,revision:null,authority:"auto"})).rejects.toMatchObject({code:"INVALID_MESSAGE"});
 }finally{if(worker){worker.close(0);await worker.exited;}await service.dispose();uow.close();tmp.cleanup();}
});
