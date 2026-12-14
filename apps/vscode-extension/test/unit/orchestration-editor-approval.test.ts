import {createHash} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {canonicalJson,OrchestratorPlan,OrchestratorRun,OrchestratorRuntimeMethods,type Session} from "@agent-studio/contracts";
import {OrchestrationEditor} from "../../src/orchestration/editor.js";
import type {WorkflowContext} from "../../src/workflow/editor.js";
import type {ModelUi,PickItem} from "../../src/model-commands.js";
const id="00000000-0000-4000-8000-000000000001", hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
function deferred<T>() { let resolve!:(value:T)=>void; let reject!:(error:Error)=>void; const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;}); return {promise,resolve,reject}; }
function fixture() {
  const session:Session={id,workspaceId:"fixture",mode:"ORCHESTRATOR",policy:"AUTO",policyVersion:1,status:"active",createdAt:"2026-12-10T00:00:00Z"};
  const model={connectionId:id,modelId:"fake",providerKind:"fake",capabilityVersion:"a".repeat(64),billing:"local",dataPolicy:"local_only",fallback:null};
  const target={model,modelDigest:"b".repeat(64),pricing:null,resourceKey:"fixture",contextTokens:8192,maxOutputTokens:1024};
  const task=(role:"writer"|"judge")=>({id:role,role,dependsOn:role==="judge"?["writer"]:[],readPaths:["a.ts"],writePaths:role==="writer"?["a.ts"]:[],instruction:"Inspect the scoped proposal.",priority:0,maxOutputTokens:1024,maxContextBytes:4096,models:[target]});
  const plan=OrchestratorPlan.parse({id,sessionId:id,workspaceId:"fixture",baseCommit:"a".repeat(40),baseManifestHash:"a".repeat(64),mode:"ORCHESTRATOR",policyVersion:1,executionPolicy:"AUTO",instruction:"Correct one file.",scope:["a.ts"],files:[{path:"a.ts",hash:"a".repeat(64),text:"before"}],tasks:[task("writer"),task("judge")],policy:{maxConcurrency:1,maxPerProvider:1,maxPerResource:1,maxCalls:4,maxTokens:10000,maxCostMicroUsd:0,unknownCost:"deny",unknownCostReserveMicroUsd:1,timeoutMs:1000,maxAttempts:1,dataPolicy:"local_only"},createdAt:session.createdAt});
  const run=OrchestratorRun.parse({plan,planDigest:hash(plan),patchId:id,state:"proposed",tasks:[],ledger:{reservedTokens:0,chargedTokens:0,reservedCostMicroUsd:0,chargedCostMicroUsd:0,calls:0,unknownCalls:0},edits:[],editsDigest:null,patchRevisionId:null,reviewerReviewId:null,error:null,startedAt:null,finishedAt:null});
  const request={id,sessionId:id,workspaceId:"fixture",runId:id,planDigest:run.planDigest,editsDigest:null,phase:"plan" as const,mode:"ORCHESTRATOR" as const,policyVersion:1,expiresAt:Date.now()+60000};
  const confirm=vi.fn<ModelUi["confirm"]>(async()=>true),info=vi.fn(),warn=vi.fn();
  let current=true,accepted=true;
  const rpc=vi.fn(async(method:string,raw:unknown)=>{
    if(method==="orchestrator.list") return {items:[{id,state:"proposed",taskCount:2,completedTasks:0}],nextCursor:null};
    if(method==="orchestrator.get") return run;
    if(method==="orchestrator.assess") return {request,requestDigest:hash(request),run};
    if(method==="orchestrator.decide") { const approved=(raw as {decision:string}).decision==="approve"&&accepted; return OrchestratorRuntimeMethods["orchestrator.decide"].result.parse({accepted:approved,run:{...run,state:approved?"approved":"cancelled"}}); }
    throw Error(`Unexpected dispatch ${method}`);
  });
  const context:WorkflowContext={session,workspaceRoot:"/fixture",model:plan.tasks[0]!.models[0]!.model,modelDigest:target.modelDigest,assertCurrent:()=>{if(!current)throw Error("session/model/policy changed");},editorDigest:()=>"editors",request:rpc as WorkflowContext["request"]};
  const ui:ModelUi={confirm,info,warn,input:async()=>undefined,pick:async<T>(items:readonly PickItem<T>[])=>items[0]?.value};
  const editor=new OrchestrationEditor(()=>{context.assertCurrent();return context;},ui,async()=>{});
  return {editor,rpc,confirm,info,warn,session,run,setAccepted:(value:boolean)=>{accepted=value;},stale:()=>{current=false;editor.contextChanged();}};
}
describe("real orchestration editor consent outcomes",()=>{
  it("starts an explicitly enabled autonomous plan once after exact consent, then stops at the merged-edit gate",async()=>{
    const f=fixture(),original=f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async(method,params)=>method==="orchestrator.start"?{...f.run,state:"waiting_approval"}:original(method,params));
    await f.editor.run("autonomous");
    expect(f.confirm.mock.calls[0]?.[1]).toMatch(/Autonomous/);
    expect(f.rpc.mock.calls.map(([method])=>method).filter(method=>method==="orchestrator.start")).toHaveLength(1);
    expect(f.rpc.mock.calls.some(([method])=>/integrate|reviewer.start|patch.apply/.test(method))).toBe(false);
    expect(f.info).toHaveBeenCalledWith(expect.stringMatching(/not verified|not proven/i));
    f.editor.dispose();
  });
  it("never starts autonomous work on denied or unaccepted consent",async()=>{
    const f=fixture();f.confirm.mockResolvedValue(false);await f.editor.run("autonomous");
    expect(f.rpc.mock.calls.some(([method])=>method==="orchestrator.start")).toBe(false);f.editor.dispose();
    const g=fixture();g.setAccepted(false);await g.editor.run("autonomous");
    expect(g.rpc.mock.calls.some(([method])=>method==="orchestrator.start")).toBe(false);g.editor.dispose();
  });
  it("does not resend an uncertain autonomous start",async()=>{
    const f=fixture(),original=f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async(method,params)=>{if(method==="orchestrator.start")throw Error("UNKNOWN_OUTCOME");return original(method,params);});
    await expect(f.editor.run("autonomous")).rejects.toThrow("UNKNOWN_OUTCOME");
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.start")).toHaveLength(1);
    expect(f.info).not.toHaveBeenCalled();f.editor.dispose();
  });
  it("does not continue on an accepted decision for the wrong run or state",async()=>{
    for(const changed of [{state:"proposed" as const},{planDigest:"c".repeat(64)}]){
      const f=fixture(),original=f.rpc.getMockImplementation()!;
      f.rpc.mockImplementation(async(method,params)=>method==="orchestrator.decide"?{accepted:true,run:{...f.run,...changed}}:original(method,params));
      await expect(f.editor.run("autonomous")).rejects.toThrow("changed");
      expect(f.rpc.mock.calls.some(([method])=>method==="orchestrator.start")).toBe(false);f.editor.dispose();
    }
  });
  it("leaves autonomous consent pending, and refuses a stale affirmative response",async()=>{
    const f=fixture(),answer=deferred<boolean>(),shown=deferred<void>();
    f.confirm.mockImplementation(()=>{shown.resolve();return answer.promise;});
    const operation=f.editor.run("autonomous");await shown.promise;
    expect(f.rpc.mock.calls.some(([method])=>method==="orchestrator.start"||method==="orchestrator.decide")).toBe(false);
    f.stale();answer.resolve(true);await expect(operation).rejects.toThrow("changed");
    expect(f.rpc.mock.calls.some(([method])=>method==="orchestrator.start")).toBe(false);f.editor.dispose();
  });
  it("reports failed autonomy as failure evidence, with no corrective inference or command replay",async()=>{
    const f=fixture(),original=f.rpc.getMockImplementation()!;
    f.rpc.mockImplementation(async(method,params)=>method==="orchestrator.start"?{...f.run,state:"failed",error:{code:"BUDGET_EXCEEDED",message:"call budget exhausted"}}:original(method,params));
    await f.editor.run("autonomous");
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining("call budget exhausted"));expect(f.info).not.toHaveBeenCalled();
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.start")).toHaveLength(1);
    expect(f.rpc.mock.calls.some(([method])=>method.startsWith("patch."))).toBe(false);f.editor.dispose();
  });
  it("does not announce approval when a valid decision response refuses it",async()=>{
    const f=fixture();f.setAccepted(false);
    await f.editor.run("approvePlan");
    expect(f.editor.state().run?.state).toBe("cancelled");
    expect(f.info).not.toHaveBeenCalled();expect(f.warn).toHaveBeenCalledWith(expect.stringMatching(/not accepted|refused|denied/i));
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.decide")).toHaveLength(1);
    expect(f.session.mode).toBe("ORCHESTRATOR");expect(f.session.policy).toBe("AUTO");f.editor.dispose();
  });
  it("keeps unanswered consent pending without decision dispatch or success state",async()=>{
    const f=fixture(),answer=deferred<boolean>(),shown=deferred<void>();f.confirm.mockImplementation(()=>{shown.resolve();return answer.promise;});
    const operation=f.editor.run("approvePlan");await shown.promise;
    expect(f.rpc.mock.calls.some(([method])=>method==="orchestrator.decide")).toBe(false);expect(f.editor.state().run?.state).toBe("proposed");expect(f.info).not.toHaveBeenCalled();
    answer.resolve(false);await operation;expect(f.info).not.toHaveBeenCalled();expect(f.editor.state().run?.state).toBe("cancelled");f.editor.dispose();
  });
  it("does not approve a rejected confirmation and releases the busy control",async()=>{
    const f=fixture();f.confirm.mockRejectedValueOnce(Error("consent UI unavailable"));
    await expect(f.editor.run("approvePlan")).rejects.toThrow("consent UI unavailable");expect(f.info).not.toHaveBeenCalled();expect(f.editor.state().run?.state).toBe("cancelled");
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.decide").map(([,params])=>(params as {decision:string}).decision)).toEqual(["deny"]);
    f.confirm.mockResolvedValue(false);await f.editor.run("approvePlan");f.editor.dispose();
  });
  it("does not retry or label a lost decision response as approval or denial",async()=>{
    const f=fixture(),original=f.rpc.getMockImplementation()!;f.rpc.mockImplementation(async(method,params)=>{if(method==="orchestrator.decide")throw Error("UNKNOWN_OUTCOME: lost decision response");return original(method,params);});
    await expect(f.editor.run("approvePlan")).rejects.toThrow("UNKNOWN_OUTCOME");expect(f.info).not.toHaveBeenCalled();expect(f.warn).not.toHaveBeenCalled();expect(f.editor.state().run?.state).toBe("proposed");
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.decide")).toHaveLength(1);f.editor.dispose();
  });
  it("blocks a stale modal without changing session mode or approving the run",async()=>{
    const f=fixture();f.confirm.mockImplementation(async()=>{f.stale();return true;});
    await expect(f.editor.run("approvePlan")).rejects.toThrow("changed");expect(f.info).not.toHaveBeenCalled();expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.decide").map(([,params])=>(params as {decision:string}).decision)).toEqual(["deny"]);
    expect(f.editor.state().run).toBeNull();expect(f.session.mode).toBe("ORCHESTRATOR");expect(f.session.policy).toBe("AUTO");f.editor.dispose();
  });
  it("does not repopulate switched UI scope when an old denial response arrives",async()=>{
    const f=fixture(),response=deferred<unknown>(),sent=deferred<void>(),original=f.rpc.getMockImplementation()!;f.confirm.mockResolvedValue(false);
    f.rpc.mockImplementation(async(method,params)=>{if(method==="orchestrator.decide"){sent.resolve();return response.promise as ReturnType<typeof original>;}return original(method,params);});
    const operation=f.editor.run("approvePlan");await sent.promise;f.stale();expect(f.editor.state().run).toBeNull();
    response.resolve({accepted:false,run:{...f.run,state:"cancelled"}});
    await expect(operation).rejects.toThrow("changed");expect(f.editor.state().run).toBeNull();expect(f.info).not.toHaveBeenCalled();expect(f.warn).not.toHaveBeenCalled();
    expect(f.rpc.mock.calls.filter(([method])=>method==="orchestrator.decide")).toHaveLength(1);f.editor.dispose();
  });
});
