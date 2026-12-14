import { describe, expect, it } from "vitest";
import { TASK_CONTEXT_PREFIX, type Event, type EventPayload } from "@agent-studio/contracts";
import { buildActivity, updateActivity, MAX_ACTIVITY_ITEMS } from "../../src/activity.js";
import { Redactor } from "../../src/redaction.js";
import { StructuredLog } from "../../src/structured-log.js";
import { activityStatus } from "../../src/webview/messages.js";
const sid = "00000000-0000-4000-8000-000000000001", rid = "00000000-0000-4000-8000-000000000002";
function event(seq: number, payload: EventPayload): Event { return { id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, sessionId: sid, traceId: rid, seq, timestamp: new Date(1000 + seq).toISOString(), payload }; }
describe("readable bounded activity projection", () => {
  it("marks an unanswered approved tool unconfirmed when its parent run ends, without inventing success or denial",()=>{
    const approved=event(1,{kind:"mcp.tool_call_decided",runId:rid,toolCallId:"one",decision:"approved",reason:null});
    const ended=event(2,{kind:"model.stream_cancelled",runId:rid});
    const pending=buildActivity([approved]);expect(pending[0]?.status).toBe("running");
    const rows=updateActivity(pending,ended);expect(pending[0]?.status).toBe("running");
    expect(rows.find(row=>row.id.startsWith("tool:"))).toMatchObject({status:"warning",title:"Tool outcome unconfirmed",eventId:ended.id});
    expect(buildActivity([approved,ended])).toEqual(rows);
  });
  it("describes the active run by its recorded model and leaves unknown binding explicit",()=>{
    const state={activity:[],runtime:{status:"ready" as const},activeRun:{runId:rid,mode:"PLAN" as const,policyVersion:1},transcript:[{kind:"assistant" as const,key:`a-${rid}`,mode:"PLAN" as const,policyVersion:1,text:"",state:"streaming" as const,model:"pinned-provider-model"}]};
    expect(activityStatus(state)).toContain("pinned-provider-model");
    expect(activityStatus({...state,transcript:[]})).toContain("waiting for recorded model binding");
  });
  it("omits tool arguments, tool content and OAuth authorization URLs",()=>{
    const rows=buildActivity([
      event(1,{kind:"model.tool_request",runId:rid,toolCallId:"one",name:"read",argumentsJson:"PRIVATE_ARGUMENTS",valid:true,error:null}),
      event(2,{kind:"mcp.tool_call_result",runId:rid,toolCallId:"one",namespacedToolId:"mcp.server.read",outcome:"ok",contentText:"PRIVATE_TOOL_CONTENT",cached:false,durationMs:1}),
      event(3,{kind:"mcp.oauth_required",serverId:sid,authorizationUrl:"https://auth.example/?state=PRIVATE_STATE"}),
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/PRIVATE_/);expect(rows).toHaveLength(2);
  });
  it("does not recurse when an observer writes another diagnostic",()=>{
    const log=new StructuredLog({appendLine:()=>{}});let calls=0;
    log.onDiagnostic(()=>{calls++;log.log("warn","Nested diagnostic");});log.log("warn","Original diagnostic");
    expect(calls).toBe(1);expect(log.diagnostics()).toHaveLength(2);
  });
  it("keeps failures visible without showing prompts, output deltas or hidden reasoning", () => {
    const events = [event(1,{kind:"chat.user_message",runId:rid,text:"private prompt"}),event(2,{kind:"model.stream_started",runId:rid,mode:"PLAN",policyVersion:1,providerId:"gemini",modelId:"test"}),event(3,{kind:"model.text_delta",runId:rid,index:0,text:"private output"}),event(4,{kind:"model.stream_failed",runId:rid,code:"CREDENTIAL_MISSING",message:"Missing provider key"})];
    const rows = buildActivity(events);expect(rows.some(r=>r.status==="error"&&r.title.includes("failed"))).toBe(true);
    expect(rows.at(-1)?.detail).toContain("Settings");expect(JSON.stringify(rows)).not.toContain("private prompt");expect(JSON.stringify(rows)).not.toContain("private output");
    expect(buildActivity(events)).toEqual(rows);expect(events[0]?.payload).toHaveProperty("text","private prompt");
  });
  it("retains redacted diagnostics and bounds memory while notifying the existing view", () => {
    const redactor=new Redactor();redactor.add("private-fixture-value");const log=new StructuredLog({appendLine:()=>{}},redactor);let notifications=0;const off=log.onDiagnostic(()=>notifications++);
    for(let i=0;i<30;i++)log.log("warn",`failure ${i} private-fixture-value`);
    expect(log.diagnostics()).toHaveLength(20);expect(notifications).toBe(30);expect(JSON.stringify(log.diagnostics())).not.toContain("private-fixture-value");off();log.log("info","quiet");expect(notifications).toBe(30);
  });
  it("bounds output and keeps provider error text redacted", () => {
    const redactor=new Redactor();redactor.add("private-fixture-value");
    const events=Array.from({length:300},(_,i)=>event(i+1,{kind:"log",level:"error",message:"private-fixture-value "+"x".repeat(4000)}));
    const rows=buildActivity(events,s=>redactor.redact(s));expect(rows).toHaveLength(MAX_ACTIVITY_ITEMS);expect(rows.every(r=>r.detail.length<=2048)).toBe(true);expect(JSON.stringify(rows)).not.toContain("private-fixture-value");
  });
  it("shows workflow approval and replaces it with the observed decision", () => {
    const plan=rid,digest="a".repeat(64);
    const waiting=event(1,{kind:"workflow.changed",planRevisionId:plan,taskId:null,state:"waiting_approval",digest});
    expect(buildActivity([waiting])[0]?.status).toBe("waiting");
    const approved=event(2,{kind:"workflow.decision",planRevisionId:plan,taskId:null,phase:"plan",requestDigest:digest,editsDigest:null,decision:"approve",policyVersion:1});
    const rows=buildActivity([waiting,approved]);expect(rows.filter(r=>r.category==="approval")).toHaveLength(1);expect(rows[0]?.status).toBe("success");
  });
});

it("puts the redacted error in the diagnostic title",()=>{
 const log=new StructuredLog({appendLine:()=>{}});log.redactor.add("private-fixture-value");
 log.log("warn","Model failed: private-fixture-value\nProvider details");
 expect(log.diagnostics()[0]?.title).toBe("Model failed: [REDACTED]");
 expect(log.diagnostics()[0]?.detail).toContain("Provider details");
});

it("shows versioned task context without exposing its body as a generic diagnostic",()=>{
 const rows=buildActivity([event(1,{kind:'log',level:'info',message:TASK_CONTEXT_PREFIX+JSON.stringify({runId:rid,note:{id:sid,version:1,body:'PRIVATE_NOTE',createdAt:new Date().toISOString()}})})]);
 expect(rows[0]).toMatchObject({category:'context',title:'Task context v1 queued',runId:rid});expect(rows[0]?.detail).toContain('next model request');expect(JSON.stringify(rows)).not.toContain('PRIVATE_NOTE');
});

it('reports a retained setup task instead of claiming the UI is ready',()=>{
 const state={activity:[],runtime:{status:'ready' as const},activeRun:null,transcript:[],edit:{requestId:sid,sessionId:sid,planRevisionId:null,planDigest:null,taskId:null,patchRevisionId:null,instruction:'Create app',paths:[],model:'selected',state:'refused',busy:false,stale:false,uncertain:false,editCount:0,verification:'not_run' as const,testsRequired:true,error:'working tree bytes differ from committed base'}};
 expect(activityStatus(state)).toMatch(/Task retained/);
});
