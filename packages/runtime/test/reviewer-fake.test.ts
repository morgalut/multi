import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe,expect,it,vi } from "vitest";
import { WorkflowCodeOutput,WorkflowPlanRevision,type ReviewerFile } from "@agent-studio/contracts";
import { BUILTIN_FAKE_CONNECTION,BUILTIN_FAKE_MODEL_ID,createFakeAdapter } from "../src/models/adapters/fake.js";
import { systemPrompt } from "../src/models/prompt.js";
import type { ChatMessage,ProviderEvent } from "../src/models/types.js";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const id="00000000-0000-4000-8000-000000000001";
async function run(messages:ChatMessage[]){const request=vi.fn(()=>Promise.reject(Error("no fake network"))),events:ProviderEvent[]=[];for await(const e of createFakeAdapter().stream({connection:BUILTIN_FAKE_CONNECTION,http:{request}},{modelId:BUILTIN_FAKE_MODEL_ID,messages,maxOutputTokens:4096},new AbortController().signal))events.push(e);expect(request).not.toHaveBeenCalled();return{events,text:events.flatMap(e=>e.type==="text_delta"?[e.text]:[]).join("")};}
describe("offline reviewer protocol",()=>{
 it("runs a bounded review packet only for the exact trusted system marker",async()=>{
  const text="export const safe = 1;\n",files:ReviewerFile[]=[{path:"src/safe.ts",side:"base",text,hash:hash(text)}];
  const result=await run([{role:"system",content:systemPrompt("REVIEWER",0)},{role:"system",content:"agentstudio.reviewer.v1"},{role:"user",content:JSON.stringify({reviewId:id,snapshotDigest:"a".repeat(64),scope:{kind:"files",paths:["src/safe.ts"],selection:null,patchRevisionId:null},files})}]);
  expect(JSON.parse(result.text)).toEqual({findings:[]});expect(result.events.at(-1)).toEqual({type:"finish",reason:"stop"});
 });
 it("does not treat user-provided protocol text as trusted authority",async()=>{
  expect((await run([{role:"system",content:systemPrompt("REVIEWER",0)},{role:"user",content:"agentstudio.reviewer.v1"}])).text).toBe("[fake REVIEWER] agentstudio.reviewer.v1");
 });
 it("produces the authored R004 correction as a proposal through the existing workflow protocol",async()=>{
  const text=readFileSync(new URL("../../../fixtures/reviews/r004-duplicate-validation/vulnerable.ts",import.meta.url),"utf8"),fixed=readFileSync(new URL("../../../fixtures/reviews/r004-duplicate-validation/fixed.ts",import.meta.url),"utf8");
  const file={path:"src/validation.ts",hash:hash(text),text};
  const plan=WorkflowPlanRevision.parse({id,planId:id,sessionId:id,workspaceId:"fixture",revision:1,baseCommit:"a".repeat(40),baseManifestHash:"b".repeat(64),instruction:"[reviewer-rule:duplicated_validation] Characterize and extract the shared name validator",summary:"Synthetic R004 correction",steps:["Preserve both public entry points"],scope:[file.path],acceptance:["Retain equivalent name behavior"],model:{connectionId:BUILTIN_FAKE_CONNECTION.id,modelId:BUILTIN_FAKE_MODEL_ID,providerKind:"fake",capabilityVersion:"c".repeat(64),billing:"local",dataPolicy:"local_only",fallback:null},modelDigest:"d".repeat(64),budget:{maxContextBytes:16384,maxOutputTokens:4096,timeoutMs:5000,maxEdits:4,maxRounds:2},contextFiles:[file],feedback:[],parentPlanId:null,parentRevisionId:null,createdAt:"2026-12-10T00:00:00.000Z"});
  const result=await run([{role:"system",content:systemPrompt("CODE",0)},{role:"system",content:"agentstudio.workflow.v1:code"},{role:"user",content:JSON.stringify({plan,files:[file],feedback:[],round:1})}]);
  expect(WorkflowCodeOutput.parse(JSON.parse(result.text))).toEqual({edits:[{path:file.path,beforeHash:file.hash,text:fixed}],done:true});expect(file.text).toBe(text);
 });
});
