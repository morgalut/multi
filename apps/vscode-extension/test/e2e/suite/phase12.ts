/** Real editor -> v13 worker -> native snapshot/approval/process boundaries. Fixture model only here. */
import * as assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import * as vscode from "vscode";
import type {AgentStudioTestApi} from "../../../src/extension.js";
import {getApi,waitFor} from "./common.js";
export function registerPhase12():void {
 suite("Agent Studio E2E — project context and process controls",function(){
  this.timeout(90000);let api:AgentStudioTestApi;
  const workspace=process.env["AS_E2E_WORKSPACE"]!,path="src/example.ts",original="export const projectMarker = 'violet-bridge';\n";
  const attach=async(decision="Attach context")=>{api.scriptModelUi([JSON.stringify([path]),"projectMarker","Capture and preview",decision]);await api.postWebviewMessage({type:"projectAction",action:"attachContext"});assert.equal(api.modelUiRemaining(),0,api.modelUiMessages().join("\n"));};
  const runCount=()=>api.events().filter(event=>event.payload.kind==="model.stream_started").length;
  suiteSetup(async()=>{api=await getApi();assert.equal(api.protocolVersion(),16);assert.equal(readFileSync(join(workspace,path),"utf8"),original);});
  test("shows the actual project and refuses path/argv injection through chat",async()=>{
   assert.equal(api.viewState().project?.root,workspace);
   assert.equal((await api.postWebviewMessage({type:"selectProject",path:"/foreign"})).accepted,false);
   assert.equal((await api.postWebviewMessage({type:"projectAction",action:"runCommand",argv:["anything"]})).accepted,false);
  });
  test("context capture and next-message attachment each require their own consent",async()=>{
   const before=runCount();await attach("Cancel");assert.equal(api.viewState().contextAttachment,null);assert.equal(runCount(),before);
   await attach();assert.equal(api.viewState().contextAttachment?.digest,api.contextState().pack?.packDigest);assert.deepEqual(api.viewState().contextAttachment?.paths,[path]);assert.equal(runCount(),before);
  });
  test("passes native-captured project files to chat with durable dispatch provenance",async()=>{
   const before=runCount();await api.postWebviewMessage({type:"send",text:"Explain projectMarker using the selected context."});
   await waitFor(()=>runCount()===before+1&&api.events().some(event=>event.payload.kind==="model.stream_finished"),"context chat completed");
   const event=api.events().find(event=>event.payload.kind==="context.chat_prepared");assert.ok(event&&event.payload.kind==="context.chat_prepared");assert.equal(event.payload.purpose,"chat");assert.equal(event.payload.status,"ready");assert.deepEqual(event.payload.files.map(file=>file.path),[path]);
   assert.equal(api.viewState().contextAttachment,null);assert.equal(readFileSync(join(workspace,path),"utf8"),original);
  });
  test("changed source is refused without another model request",async()=>{
   await attach();const before=runCount();writeFileSync(join(workspace,path),original+"// owner change\n");
   try{await api.postWebviewMessage({type:"send",text:"Analyze the attached project."});await waitFor(()=>api.events().some(event=>event.payload.kind==="context.chat_refused"),"stale context refusal");assert.equal(runCount(),before);}
   finally{writeFileSync(join(workspace,path),original);}
  });
  test("policy changes mark the attachment stale and never silently send it",async()=>{
   await attach();const before=runCount();await vscode.commands.executeCommand("agentStudio.togglePolicy");assert.equal(api.viewState().contextAttachment?.valid,false);
   await api.postWebviewMessage({type:"send",text:"Stale attachment must not dispatch."});assert.equal(runCount(),before);assert.equal(api.viewState().contextAttachment,null);
  });
  test("chat command route retains native denial and actual command output",async()=>{
   await vscode.commands.executeCommand("agentStudio.setMode.code");
   const before=api.isolatedCommandResults().length;
   api.scriptIsolatedCommand({argv:JSON.stringify(["/bin/busybox","printf","hello process"]),decision:"deny"});await api.postWebviewMessage({type:"projectAction",action:"runCommand"});assert.equal(api.isolatedCommandResults().length,before);
   api.scriptIsolatedCommand({argv:JSON.stringify(["/bin/busybox","printf","hello process"]),decision:"approve"});await api.postWebviewMessage({type:"projectAction",action:"runCommand"});
   const process=api.viewState().process;assert.ok(process);assert.equal(process.run.exitCode,0);assert.equal(process.run.stdout,"hello process");assert.equal(process.run.state,"finished");assert.equal(readFileSync(join(workspace,path),"utf8"),original);
  });
  test("registered credentials stay out of retained process arguments and output",async()=>{
   const secret='project-process-redaction-fixture-secret';
   api.scriptModelUi(['process-redaction','http://127.0.0.1:9/mcp','Bearer','Add Server',secret]);
   await vscode.commands.executeCommand('agentStudio.mcp.add');assert.equal(api.modelUiRemaining(),0);
   api.scriptIsolatedCommand({argv:JSON.stringify(['/bin/busybox','printf',secret]),decision:'approve'});
   await api.postWebviewMessage({type:'projectAction',action:'runCommand'});
   assert.equal(api.viewState().process?.run.exitCode,0);
   assert.ok(!JSON.stringify(api.viewState().process).includes(secret),'retained process metadata and output must redact registered credentials');
   assert.ok(!api.outputLines().join('\n').includes(secret),'structured logs must redact registered credentials');
  });
  test("cancels only the session-owned running process even after a mode change",async()=>{
   api.scriptIsolatedCommand({argv:JSON.stringify(["/bin/busybox","sleep","10"]),decision:"approve"});
   const running=api.postWebviewMessage({type:"projectAction",action:"runCommand"});
   await waitFor(()=>api.viewState().process?.run.state==="running","actual process running");
   await vscode.commands.executeCommand("agentStudio.setMode.plan");
   await api.postWebviewMessage({type:"projectAction",action:"cancelProcess"});await running;
   assert.equal(api.viewState().process?.run.cancelled,true);assert.notEqual(api.viewState().process?.run.state,"running");assert.equal(readFileSync(join(workspace,path),"utf8"),original);
  });
  test("runtime restart keeps a running process outcome unconfirmed instead of claiming completion",async()=>{
   await vscode.commands.executeCommand("agentStudio.setMode.code");
   api.scriptIsolatedCommand({argv:JSON.stringify(["/bin/busybox","sleep","10"]),decision:"approve"});
   const pending=api.postWebviewMessage({type:"projectAction",action:"runCommand"});
   await waitFor(()=>api.viewState().process?.run.state==="running"&&!api.viewState().process?.uncertain,"process before restart");
   await vscode.commands.executeCommand("agentStudio.restartRuntime");await pending;
   assert.equal(api.runtimeStatus().status,"ready");assert.equal(api.viewState().process?.uncertain,true);
   assert.equal(readFileSync(join(workspace,path),"utf8"),original);
  });
 });
}
