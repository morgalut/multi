import { describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { RpcRequestError, RpcClient } from "../../src/rpc-client.js";
import { FakeTransport } from "./helpers.js";
import { runOp, handleWebviewMessage } from "../../src/webview/provider.js";
import type { AgentStudio } from "../../src/studio.js";
import { WebviewToExtension } from "../../src/webview/messages.js";
import { collaborationConfig } from "../../src/orchestration/editor.js";

describe("project action boundaries",()=>{
 it("shows missing plan approval as an actionable warning without starting work",async()=>{
  const warning=vi.spyOn(vscode.window,"showWarningMessage"),error=vi.spyOn(vscode.window,"showErrorMessage"),log=vi.fn();
  const studio={log:{redact:(text:string)=>text,log}} as unknown as AgentStudio;
  await runOp(studio,async()=>{throw new RpcRequestError("remote","APPROVAL_REQUIRED","Approve the exact orchestration plan before starting.","orchestrator.start");});
  expect(warning).toHaveBeenCalledWith(expect.stringContaining("Approval required"),{},"Review plan","Copy text");expect(error).not.toHaveBeenCalled();expect(log).toHaveBeenCalledWith("warn",expect.stringContaining("approval required:"));vi.restoreAllMocks();
 });

 it("opens only read-only inspection when Review plan is selected",async()=>{
  vi.spyOn(vscode.window,"showWarningMessage").mockResolvedValueOnce("Review plan" as never);
  const execute=vi.spyOn(vscode.commands,"executeCommand").mockResolvedValue(undefined);
  const studio={log:{redact:(text:string)=>text,log:vi.fn()}} as unknown as AgentStudio;
  try {
   await runOp(studio,async()=>{throw new RpcRequestError("remote","APPROVAL_REQUIRED","Exact approval is required.","orchestrator.start");});
   await Promise.resolve();
   expect(execute.mock.calls).toEqual([["agentStudio.orchestrator.inspect"]]);
  } finally {vi.restoreAllMocks();}
 });

 it("routes Change project through the guarded host picker",async()=>{const changeProject=vi.fn(async()=>{});expect(await handleWebviewMessage({changeProject} as unknown as AgentStudio,{type:"selectProject"})).toEqual({accepted:true});expect(changeProject).toHaveBeenCalledOnce();});
 it("accepts only named project intents, never command strings or paths",()=>{
  expect(WebviewToExtension.safeParse({type:"projectAction",action:"codeTask"}).success).toBe(true);
  for(const value of [{type:"selectProject",path:"/foreign"},{type:"projectAction",action:"runCommand",argv:["anything"]},{type:"projectAction",action:"runShell"}])expect(WebviewToExtension.safeParse(value).success).toBe(false);
 });
 it("refuses context inference on protocol12 before sending a frame",async()=>{
  const transport=new FakeTransport(),rpc=new RpcClient(transport,{protocolVersion:12});
  await expect(rpc.request("context.chat",{} as never)).rejects.toMatchObject({code:"VERSION_MISMATCH"});expect(transport.sent).toHaveLength(0);rpc.close();
 });
 it("refuses direct-edit preparation on protocol13 before sending a frame",async()=>{
  const transport=new FakeTransport(),rpc=new RpcClient(transport,{protocolVersion:13});
  await expect(rpc.request("workflow.edit.prepare" as never,{} as never)).rejects.toMatchObject({code:"VERSION_MISMATCH"});expect(transport.sent).toHaveLength(0);rpc.close();
 });
 it("builds same-task collaboration with two readers, a writer and an independent-identity judge slot",()=>{
  const config=JSON.parse(collaborationConfig());
  expect(config.tasks.map((task:{role:string})=>task.role)).toEqual(["reader","reader","writer","judge"]);
  expect(config.tasks[2].dependsOn).toEqual(["analysis_a","analysis_b"]);expect(config.tasks[3].dependsOn).toEqual(["implementation"]);
  expect(config.tasks.slice(0,2).every((task:{writePaths:string[]})=>task.writePaths.length===0)).toBe(true);
  expect(config.tasks.every((task:{readPaths:string[]})=>JSON.stringify(task.readPaths)===JSON.stringify(config.scope))).toBe(true);
  expect(config.policy.maxCalls).toBe(4);expect(config.policy.maxPerResource).toBe(1);
 });
});
it('refuses automatic discovery on protocol14 before sending a frame',async()=>{
 const t=new FakeTransport(),rpc=new RpcClient(t,{protocolVersion:14});
 await expect(rpc.request('workflow.edit.locate',{} as never)).rejects.toMatchObject({code:'VERSION_MISMATCH'});expect(t.sent).toHaveLength(0);rpc.close();
});

it('routes known setup errors to an actionable popup handler while retaining diagnostics',async()=>{
 const handler=vi.fn(async()=>{}),log=vi.fn();const studio={log:{redact:(text:string)=>text,log},projectFailureHandler:handler} as unknown as AgentStudio;
 await runOp(studio,async()=>{throw new RpcRequestError('remote','STALE_BASE','working tree bytes differ from the committed base','patch.workspace');});expect(handler).toHaveBeenCalledExactlyOnceWith('working tree bytes differ from the committed base');expect(log).toHaveBeenCalledWith('warn',expect.stringContaining('operation failed'));
});
