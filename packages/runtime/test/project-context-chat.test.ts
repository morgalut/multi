import { describe, expect, it } from "vitest";
import type { ContextPack, ContextSnapshot, Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { ContextService } from "../src/context/service.js";
import { ScopedReadCache } from "../src/context/read-cache.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { defaultAdapters } from "../src/models/adapters/index.js";
import { ModelGateway } from "../src/models/gateway.js";
import { CredentialVault } from "../src/models/credentials.js";
import { AdapterRegistry } from "../src/models/registry.js";
import type { ChatRequest } from "../src/models/types.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";

async function fixture(source="export const projectAnswer = 'violet-bridge';") {
 const tmp=tempDir(),clock=fixedClock(),ids=seqIds(191),uow=SqliteUnitOfWork.open(tmp.db,{clock,ids}),requests:ChatRequest[]=[];
 const adapters=defaultAdapters({delayMs:0});const base=adapters[0]!;
 const gateway=new ModelGateway({registry:new AdapterRegistry([{...base,stream(ctx,request,signal){requests.push(request);return base.stream(ctx,request,signal);}}]),vault:new CredentialVault()});
 const runtime=new RuntimeService({allowTestModels:true,uow,clock,ids,gateway});
 const session=await runtime.handle("session.create",{workspaceId:"context-chat-test",mode:"PLAN",policy:"MANUAL"}) as Session;
 let revision="a".repeat(40);
 const context=new ContextService({service:runtime,uow,clock,ids,reads:new ScopedReadCache(),review:{withExclusive:async work=>work(async method=>{
  if(method==="patch.prepare"||method==="patch.close")return {};
  if(method==="patch.workspace")return {strictExecution:true,baseCommit:revision,snapshotDigest:"b".repeat(64)};
  if(method==="patch.base.content")return {text:source};throw Error(method);
 })}});
 const model=runtime.workflowModel(session.id);
 const snapshot=await context.handle("context.prepare",{sessionId:session.id,expectedModelDigest:model.modelDigest,scope:["src/project.ts"]}) as ContextSnapshot;
 const params={sessionId:session.id,snapshotId:snapshot.id,snapshotDigest:snapshot.snapshotDigest,query:"project",required:[],requiredPaths:["src/project.ts"],budget:{maxContextTokens:32768,reservedOutputTokens:4096,reservedSystemTokens:2048,maxBytes:8192,maxItems:8}};
 const pack=await context.handle("context.pack",params) as ContextPack;
 return {runtime,context,uow,requests,session,input:{...params,expectedPackDigest:pack.packDigest,text:"Explain projectAnswer"},changeSource(){revision="c".repeat(40);},async close(){await context.close();await runtime.dispose();uow.close();tmp.cleanup();}};
}
describe("approved project context dispatch",()=>{
 it("sends actual captured source, records provenance and disables tools/fallback",async()=>{
  const f=await fixture();try{
   const run=await f.context.handle("context.chat",f.input) as {runId:string};await f.runtime.settled(run.runId);
   expect(f.requests).toHaveLength(1);expect(JSON.stringify(f.requests[0]!.messages)).toContain("violet-bridge");expect(f.requests[0]!.tools ?? []).toEqual([]);
   const events=f.uow.read(tx=>tx.events.replay(f.session.id,0,1000));
   expect(events.find(event=>event.payload.kind==="context.chat_prepared")?.payload).toMatchObject({purpose:"chat",status:"ready",files:[{path:"src/project.ts"}]});
   expect(events.find(event=>event.payload.kind==="chat.user_message")?.payload).toMatchObject({text:"Explain projectAnswer"});
  }finally{await f.close();}
 });
 it.each(["pack","source","policy","foreign","budget"] as const)("refuses %s changes before inference",async change=>{
  const f=await fixture();try{
   let input={...f.input};
   if(change==="pack")input.expectedPackDigest="f".repeat(64);
   if(change==="source")f.changeSource();
   if(change==="policy")await f.runtime.handle("session.setPolicy",{sessionId:f.session.id,policy:"AUTO",expectedPolicyVersion:0});
   if(change==="foreign"){const other=await f.runtime.handle("session.create",{workspaceId:"other",mode:"PLAN",policy:"MANUAL"}) as Session;input.sessionId=other.id;}
   if(change==="budget")input={...input,text:"x".repeat(16384),budget:{...input.budget,maxContextTokens:512,reservedOutputTokens:256,reservedSystemTokens:0}};
   await expect(f.context.handle("context.chat",input)).rejects.toMatchObject({code:expect.any(String)});expect(f.requests).toHaveLength(0);
   expect(f.uow.read(tx=>tx.events.replay(input.sessionId,0,1000)).some(event=>event.payload.kind==="context.chat_refused")).toBe(true);
  }finally{await f.close();}
 });
 it("refuses credential-shaped source before sending or starting a chat",async()=>{
  const f=await fixture('export const key = "AQ.'+'fixture_key_'.repeat(5)+'";');try{
   await expect(f.context.handle("context.chat",f.input)).rejects.toMatchObject({code:"POLICY_DENIED"});expect(f.requests).toHaveLength(0);
   expect(f.uow.read(tx=>tx.events.replay(f.session.id,0,1000)).some(event=>event.payload.kind==="chat.user_message")).toBe(false);
  }finally{await f.close();}
 });
});

it('does not mistake diagnostic truncation for a secret in a large approved source packet',async()=>{const source='export const projectAnswer = "'+'A'.repeat(3000)+'";\n';const f=await fixture(source);try{const run=await f.context.handle('context.chat',f.input) as {runId:string};await f.runtime.settled(run.runId);expect(f.requests).toHaveLength(1);expect(JSON.stringify(f.requests)).toContain('A'.repeat(3000));}finally{await f.close();}});
