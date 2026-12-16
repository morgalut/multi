import {ScriptedModelUi} from "../../src/scripted-model-ui.js";
import {describe,expect,it,vi} from "vitest";
import {PatchEditor} from "../../src/comments/editor.js";
import {ReviewerEditor} from "../../src/diagnostics/editor.js";
import {WorkflowEditor,type WorkflowContext} from "../../src/workflow/editor.js";
import type {PatchContext} from "../../src/comments/controls.js";
import type {Session,WorkflowTask} from "@agent-studio/contracts";
const id="00000000-0000-4000-8000-000000000001";
const session={id,workspaceId:"fixture",mode:"CODE",policy:"MANUAL",policyVersion:1,status:"active"} as Session;
const cursors=["00000000-0000-4000-8000-000000000002","00000000-0000-4000-8000-000000000003"];
describe("frontend process read bounds",()=>{
  it("rejects cyclic empty comment pages instead of spinning or dropping comments",async()=>{
    let calls=0;const request=async()=>{if(++calls>8)throw Error("fixture fail-safe");return {comments:[],nextCursor:cursors[calls%2]};};
    // Exercise the real read method without constructing unrelated native UI render ports.
    const editor=Object.create(PatchEditor.prototype) as PatchEditor;Object.assign(editor,{context:()=>({session,assertCurrent(){},request}),selected:{revision:{id}}});
    await expect(editor.comments()).rejects.toThrow(/cursor|page|limit/i);expect(calls).toBeLessThanOrEqual(3);
  });
  it("rejects cyclic empty reviewer finding pages even while item count stays zero",async()=>{
    let calls=0;const review={id,sessionId:id,workspaceId:"fixture"};
    const request=async(method:string)=>{if(method==="reviewer.model")return {model:null,modelDigest:"a".repeat(64)};if(method==="reviewer.get")return review;if(++calls>8)throw Error("fixture fail-safe");return {items:[],nextCursor:cursors[calls%2]};};
    const editor=Object.create(ReviewerEditor.prototype) as ReviewerEditor;Object.assign(editor,{context:()=>({session,model:null,workspaceRoot:"/fixture",assertCurrent(){},request}),review});
    await expect(editor.refresh()).rejects.toThrow(/cursor|page|limit/i);expect(calls).toBeLessThanOrEqual(3);
  });
  it("does not return a terminal workflow result from a changed UI scope",async()=>{
    vi.useFakeTimers();try {
      let stale=false;const task={id,state:"running"} as WorkflowTask;
      const context={session,assertCurrent:()=>{if(stale)throw Error("scope changed");},request:async()=>{stale=true;return {...task,state:"waiting_approval"};}} as unknown as WorkflowContext;
      const wait=Reflect.get(WorkflowEditor.prototype,"wait") as (context:WorkflowContext,task:WorkflowTask)=>Promise<WorkflowTask>;
      const operation=wait.call(Object.create(WorkflowEditor.prototype),context,task),rejection=expect(operation).rejects.toThrow("scope changed");
      await vi.advanceTimersByTimeAsync(101);await rejection;
    } finally {vi.useRealTimers();}
  });
  it("rechecks scope after each comment read before exposing the response",async()=>{
    let stale=false;const context={session,assertCurrent(){if(stale)throw Error("scope changed");},request:async()=>{stale=true;return {comments:[],nextCursor:null};}} as unknown as PatchContext;
    const editor=Object.create(PatchEditor.prototype) as PatchEditor;Object.assign(editor,{context:()=>context,selected:{revision:{id}}});
    await expect(editor.comments()).rejects.toThrow("scope changed");
  });
});

it("creates a single-round plan with the full existing output allowance",async()=>{
 const ui=new ScriptedModelUi();ui.enqueue(['Create hello-world.js','["hello-world.js"]','Print Hello, world!']);let request:unknown;
 const context={session,model:null,workspaceRoot:"/fixture",assertCurrent(){},request:async(method:string,params:unknown)=>{
  if(method==="workflow.model")return {model:null,modelDigest:"a".repeat(64)};
  if(method==="workflow.plan.create"){request=params;return {revision:{revision:1},state:"proposed"};}
  throw Error(method);
 }} as unknown as WorkflowContext;
 const editor=Object.create(WorkflowEditor.prototype) as WorkflowEditor;Object.assign(editor,{context:()=>context,ui});
 await editor.run("createPlan");expect(request).toMatchObject({scope:["hello-world.js"],budget:{maxOutputTokens:4096,maxRounds:1,maxEdits:8,timeoutMs:120000}});
});
