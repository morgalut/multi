import {describe,it,expect,vi} from 'vitest';
import {RpcRequestError} from '../../src/rpc-client.js';
import {runAgentLoop} from '../../src/agents/loop.js';
import type {WorkflowContext} from '../../src/workflow/editor.js';
import type {AutonomyGrant,AgentContextUpdate} from '@agent-studio/contracts';
const id='00000000-0000-4000-8000-000000000001',runId='00000000-0000-4000-8000-000000000002',hash='a'.repeat(64);
function fixture(exits=[1,0],repeat=false){
 const controller=new AbortController(),g:AutonomyGrant={id:runId,sessionId:id,workspaceId:'fixture',mode:'CODE',policyVersion:1,snapshotDigest:hash,brokerNonce:hash,modelId:hash,scope:['main.txt'],argv:['/bin/sh','/work/test.sh'],maxAttempts:3,maxOutputTokens:4096,maxContextBytes:32768,expiresAt:Date.now()+600000};let round=0;const notes:AgentContextUpdate[]=[];
 const result=(exit:number)=>({state:'finished' as const,exitCode:exit,stdout:exit===0?'correct':'wrong',stderr:'',cancelled:false,timedOut:false,outputExceeded:false,error:null});
 const view=()=>({revision:{id:`revision-${round}`,files:[{path:'main.txt',afterHash:repeat?hash:String(round).repeat(64)}]},patchDigest:hash,tests:[{actionId:id,state:'pending'}]});
 const request=vi.fn(async(method:string,params?:unknown)=>{void params;
  if(method==='workflow.agent.edit'){round++;return {contextVersion:notes.at(-1)?.version??0,task:{id:`task-${round}`,state:'review_pending',patchRevisionId:`revision-${round}`}};}
  if(method==='workflow.agent.context.list')return [...notes];
  if(method==='workflow.agent.context.finish')return {closed:(params as {expectedVersion:number}).expectedVersion===(notes.at(-1)?.version??0),contextUpdates:[...notes]};
  if(method==='patch.get')return view();
  if(method==='patch.test.poll')return result(exits[Math.min(round-1,exits.length-1)]!);
  if(method==='patch.test.attach')return {...view(),tests:[{state:exits[Math.min(round-1,exits.length-1)]===0?'passed':'failed'}]};
  if(method==='patch.autonomy.revoke')return {revoked:true};return {accepted:true};
 });
 const c={session:{id,workspaceId:'fixture',mode:'CODE',policy:'AUTO',policyVersion:1},modelDigest:hash,request,assertCurrent:()=>{},editorDigest:()=>hash} as unknown as WorkflowContext;
 const options={context:c,grant:g,instruction:'Fix main.txt',templateDigest:hash,signal:controller.signal,onProgress:vi.fn(),redact:(s:string)=>s,intervalMs:1};return {options,request,controller,notes};
}
describe('finite background edit/test continuation',()=>{
 it('repairs a known failed command then returns exact verification evidence without source apply',async()=>{const f=fixture();const proof=await runAgentLoop(f.options);expect(proof.state).toBe('verified');expect(proof.attempts).toHaveLength(2);expect(proof.originalApplied).toBe(false);expect(proof.finishedAt).not.toBe('');expect(f.request.mock.calls.some(([m])=>m==='patch.apply'||m==='patch.execute'||m==='patch.test.decide')).toBe(false);expect(f.request.mock.calls.some(([m])=>m==='workflow.agent.context.finish')).toBe(true);});
 it('stops repeated failed candidates without executing another command',async()=>{const f=fixture([1],true),proof=await runAgentLoop(f.options);expect(proof.state).toBe('failed');expect(proof.reason).toMatch(/No progress/);expect(f.request.mock.calls.filter(([m])=>m==='workflow.agent.edit')).toHaveLength(2);expect(f.request.mock.calls.filter(([m])=>m==='patch.test.start')).toHaveLength(1);});
 it('exhausts the finite attempt budget and never starts a fourth model call',async()=>{const f=fixture([1]);const proof=await runAgentLoop(f.options);expect(proof.reason).toMatch(/attempt limit/);expect(f.request.mock.calls.filter(([m])=>m==='workflow.agent.edit')).toHaveLength(3);});
 it('does not dispatch after cancellation, expiry or changed mode/policy scope',async()=>{for(const type of ['cancel','expire','policy']){const f=fixture();if(type==='cancel')f.controller.abort();if(type==='expire')f.options.grant.expiresAt=Date.now()-1;if(type==='policy')f.options.context.assertCurrent=()=>{throw Error('scope changed');};const proof=await runAgentLoop(f.options);expect(proof.state).not.toBe('verified');expect(f.request.mock.calls.some(([m])=>m==='workflow.agent.edit')).toBe(false);}});
 it('pins newly queued context into a later model step and does not finish on an outdated pass',async()=>{
  const f=fixture([0]),notes=f.notes,original=f.request.getMockImplementation()!;let queued=false;
  f.request.mockImplementation(async(method,params)=>{if(method==='patch.test.poll'&&!queued){queued=true;notes.push({id,version:1,body:'Preserve the existing API.',createdAt:new Date().toISOString()});}return original(method,params);});
  const used=vi.fn(),proof=await runAgentLoop({...f.options,onContextUsed:used});
  expect(proof.state).toBe('verified');expect(proof.attempts).toHaveLength(2);expect(proof.contextVersionUsed).toBe(1);expect(proof.contextUpdates).toEqual(notes);
  expect(used).toHaveBeenCalledWith(1,'task-2');
 });
 it('retains undelivered late context instead of claiming success after the final allowed call',async()=>{
  const f=fixture([0]),notes=f.notes,original=f.request.getMockImplementation()!;f.options.grant.maxAttempts=1;
  f.request.mockImplementation(async(method,params)=>{if(method==='patch.test.poll')notes.push({id,version:1,body:'A new requirement.',createdAt:new Date().toISOString()});return original(method,params);});
  const proof=await runAgentLoop(f.options);expect(proof.state).toBe('failed');expect(proof.reason).toMatch(/Newer context remains queued/);expect(proof.contextVersionUsed).toBe(0);expect(proof.contextUpdates).toHaveLength(1);expect(f.request.mock.calls.filter(([m])=>m==='workflow.agent.edit')).toHaveLength(1);
 });

});

it('never resends an uncertain context finalization or claims completion from it',async()=>{
 const f=fixture([0]),base=f.request.getMockImplementation()!;
 f.request.mockImplementation(async(method,params)=>{if(method==='workflow.agent.context.finish')throw new RpcRequestError('timeout','UNKNOWN_OUTCOME','Context closure outcome unknown',method);return base(method,params);});
 const proof=await runAgentLoop(f.options);expect(proof.state).toBe('unknown');expect(f.request.mock.calls.filter(([m])=>m==='workflow.agent.context.finish')).toHaveLength(1);expect(f.request.mock.calls.filter(([m])=>m==='workflow.agent.edit')).toHaveLength(1);expect(proof.originalApplied).toBe(false);
});
it('does not claim verified completion if scope changes while context closes',async()=>{
 const f=fixture([0]),base=f.request.getMockImplementation()!;let stale=false;f.options.context.assertCurrent=()=>{if(stale)throw Error('scope changed');};
 f.request.mockImplementation(async(method,params)=>{const result=await base(method,params);if(method==='workflow.agent.context.finish')stale=true;return result;});
 const proof=await runAgentLoop(f.options);expect(proof.state).toBe('failed');expect(proof.reason).toContain('scope changed');expect(proof.originalApplied).toBe(false);
});
