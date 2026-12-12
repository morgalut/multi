/** Evaluation gates exercise existing boundaries; no live provider or application writes. */
import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import type {ContextSnapshot} from '@agent-studio/contracts';
import {createEvidence,packContext} from '../src/context/engine.js';
import {ScopedReadCache} from '../src/context/read-cache.js';
import {CodexTranscript,harnessPin} from '../src/models/harnesses/codex.js';
import {OrchestratorScheduler} from '../src/workflow/orchestration/scheduler.js';
import {evaluationPlan} from '../../../workers/eval/runner.mjs';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const file={path:'src/left.ts',text:'export const value = 1;\n',hash:hash('export const value = 1;\n')};
const plan=evaluationPlan({id:'adversarial',split:'heldout',instruction:'Append correction',files:[file,{path:'src/right.ts',text:'right'}],primaryUnavailable:false},'parallel');
const snapshot:ContextSnapshot={id:plan.id,sessionId:plan.sessionId,workspaceId:plan.workspaceId,mode:plan.mode,policy:plan.executionPolicy,policyVersion:1,model:plan.tasks[0]!.models[0]!.model,modelDigest:hash('model'),baseCommit:plan.baseCommit,baseManifestHash:plan.baseManifestHash,scope:[file.path],files:[{path:file.path,hash:file.hash}],snapshotDigest:hash('snapshot'),engineVersion:'scoped-fts5-ts6.0.3-v1',createdAt:plan.createdAt};
it('never trades unresolved feedback for optional evidence and fails required overflow',()=>{
 const feedback='Unresolved user feedback: retain previous correction and its exact version.';
 const input={snapshot,query:'value',required:[{id:'feedback-v7',kind:'feedback' as const,text:feedback}],mandatory:[],optional:createEvidence(snapshot,[file]).map(e=>({evidence:e,reason:'lexical' as const,rank:0})),budget:{maxContextTokens:8192,reservedOutputTokens:1024,reservedSystemTokens:512,maxBytes:4096,maxItems:8},modelContextTokens:null};
 expect(packContext(input).payload.required[0]?.text).toBe(feedback);
 expect(()=>packContext({...input,required:[{...input.required[0]!,text:feedback.repeat(100)}],budget:{...input.budget,maxBytes:512}})).toThrow(expect.objectContaining({code:'BUDGET_EXCEEDED'}));
 expect(()=>packContext({...input,optional:input.optional.map(e=>({...e,evidence:{...e.evidence,snapshotDigest:hash('old')}}))})).toThrow(expect.objectContaining({code:'STALE_BASE'}));
});
it('does not reuse cached source across changed model, policy or workspace identities',async()=>{
 const cache=new ScopedReadCache();let loads=0;
 const identity={workspaceId:plan.workspaceId,sessionId:plan.sessionId,mode:plan.mode,policy:plan.executionPolicy,policyVersion:1,modelDigest:hash('model'),baseCommit:plan.baseCommit,snapshotDigest:hash('snapshot'),scope:[file.path],path:file.path};
 for(const change of [{},{modelDigest:hash('new-model')},{policyVersion:2},{workspaceId:'other'}])await cache.get({...identity,...change},async()=>{loads++;return file;});
 expect(loads).toBe(4);await cache.get(identity,async()=>{loads++;return file;});expect(loads).toBe(4);
});
it('rejects unknown harness events and hidden final actions without granting authority',()=>{
 const binding={sessionId:plan.sessionId,workspaceId:plan.workspaceId,mode:'PLAN' as const,policy:'MANUAL' as const,policyVersion:1,modelId:'fixture',modelDigest:hash('model'),scopeDigest:hash('scope'),contextDigest:hash('context'),scratchRoot:'/scratch/evaluation',threadId:'evaluation-thread',turnId:'evaluation-turn',billing:'local' as const};
 for(const unknown of [true,false]){const t=new CodexTranscript(binding,()=>harnessPin(binding));t.accept({method:'turn/started',params:{threadId:binding.threadId,turn:{id:binding.turnId,status:'inProgress',items:[]}}});
 const event=unknown?{method:'item/newUnmediatedMutation',params:{threadId:binding.threadId,turnId:binding.turnId}}:{method:'turn/completed',params:{threadId:binding.threadId,turn:{id:binding.turnId,status:'completed',items:[{id:'hidden',type:'fileChange'}]}}};
 expect(()=>t.accept(event)).toThrow();expect(t.summary().state).toBe('failed');}
});
it('model-supplied approval and stale before hashes cannot become a correction proposal',async()=>{
 for(const attack of ['approval','stale']){let calls=0;const scheduler=new OrchestratorScheduler({plan,onChange:()=>{},infer:async input=>{calls++;const packet=input.packet as {files:{path:string;hash:string}[]};const f=packet.files[0]!;return {text:JSON.stringify({summary:'untrusted',edits:[{path:f.path,beforeHash:attack==='stale'?hash('old'):f.hash,text:'changed'}],verdict:null,...(attack==='approval'?{approveOriginal:true}:{})}),usage:{inputTokens:null,outputTokens:null,costMicroUsd:null,billing:'local'}};}});const result=await scheduler.start();expect(result.state).toBe('failed');expect(result.edits).toEqual([]);expect(calls).toBeLessThanOrEqual(plan.policy.maxCalls);}
});
