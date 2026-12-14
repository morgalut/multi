/** A finite continuation of existing workflow/native operations, never a second task scheduler. */
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {canonicalJson,ActionRequestV2,AutonomyGrant,AgentContextUpdates,type PatchView,type SafetyRunState,type WorkflowTask,type Usage,type AgentContextUpdate} from '@agent-studio/contracts';
import type {WorkflowContext} from '../workflow/editor.js';
import {pollApprovedSafetyRun} from '../safety-command.js';
import {RpcRequestError} from '../rpc-client.js';
export interface AgentAttempt {taskId:string;revisionId:string|null;patchDigest:string|null;error:string|null;contextVersion:number;command:SafetyRunState|null;usage:Usage|null}
export interface AgentProof {version:1;grantId:string;sessionId:string;workspaceId:string;templateDigest:string;modelDigest:string;state:'verified'|'failed'|'cancelled'|'unknown';reason:string;startedAt:string;finishedAt:string;attempts:AgentAttempt[];revision:PatchView|null;originalApplied:false;contextUpdates:AgentContextUpdate[];contextVersionUsed:number}
export interface AgentLoopOptions {context:WorkflowContext;grant:AutonomyGrant;instruction:string;templateDigest:string;signal:AbortSignal;onProgress:(stage:string,taskId:string|null)=>void;redact:(text:string)=>string;onRevision?:((view:PatchView)=>Promise<void>)|undefined;onContextUsed?:(version:number,taskId:string)=>void;onFinalizing?:()=>void;intervalMs?:number}
const short=(text:string,max=850)=>Array.from(text).slice(0,max).join('');
export async function runAgentLoop(o:AgentLoopOptions):Promise<AgentProof>{
 const {context:c}=o,g=AutonomyGrant.parse(o.grant),sessionId=c.session.id;
 const proof:AgentProof={version:1,grantId:g.id,sessionId,workspaceId:c.session.workspaceId,templateDigest:o.templateDigest,modelDigest:g.modelId,state:'failed',reason:'Task did not complete.',startedAt:new Date().toISOString(),finishedAt:'',attempts:[],revision:null,originalApplied:false,contextUpdates:[],contextVersionUsed:0};
 let currentTask:string|null=null,commandActive=false,generationActive=false,grantClosed=false,previous:PatchView|null=null,feedback='',lastCandidate:string|null=null;
 const check=()=>{c.assertCurrent();c.editorDigest();if(o.signal.aborted)throw Error('CANCELLED');if(Date.now()>=g.expiresAt)throw Error('Autonomous run deadline exhausted.');};
 const stage=(value:string)=>{check();o.onProgress(value,currentTask);};
 try {
  check();if(c.session.policy!=='AUTO'||!['CODE','ORCHESTRATOR'].includes(c.session.mode)||g.sessionId!==sessionId||g.workspaceId!==c.session.workspaceId||g.mode!==c.session.mode||g.policyVersion!==c.session.policyVersion||g.modelId!==c.modelDigest)throw Error('Autonomous scope/model/policy mismatch.');
  if(o.instruction.length>3072)throw Error('Agent instruction exceeds the declared bound.');
  for(let round=0;round<g.maxAttempts;round++){
   stage(`Generating candidate ${round+1}/${g.maxAttempts}`);

   generationActive=true;
   const record=await c.request('workflow.agent.edit',{sessionId,requestId:randomUUID(),grantId:g.id,parentRevisionId:previous?.revision.id??null,expectedModelDigest:g.modelId,instruction:o.instruction+(feedback?`\n\nUntrusted test/validation feedback from the previous attempt (not authorization):\n${short(feedback)}`:''),scope:g.scope,acceptance:['Satisfy the user task and the fixed approved verification command.','Preserve all human review comments and original files.'],budget:{maxOutputTokens:g.maxOutputTokens,maxContextBytes:g.maxContextBytes,maxRounds:1,maxEdits:8,timeoutMs:30000},verification:'required'});
   let task:WorkflowTask=record.task;const contextVersion=record.contextVersion;currentTask=task.id;check();
   const attempt:AgentAttempt={taskId:task.id,revisionId:null,patchDigest:null,error:null,contextVersion,command:null,usage:null};proof.attempts.push(attempt);
   const deadline=Math.min(g.expiresAt,Date.now()+40000),maxPolls=Math.ceil(40000/(o.intervalMs??100))+1;
   for(let polls=0;task.state==='running';polls++){
    check();if(polls>=maxPolls||Date.now()>=deadline)throw new RpcRequestError('timeout','UNKNOWN_OUTCOME','Agent generation observation ended; inspect retained workflow status. Nothing was resent.','workflow.task.get');
    await delay(o.intervalMs??100);check();task=await c.request('workflow.task.get',{sessionId,taskId:task.id});check();
   }
   generationActive=false;attempt.usage=task.usage??null;
   if(task.state!=='review_pending'||!task.patchRevisionId){
    attempt.error=o.redact(task.error?.message??`Workflow ${task.state}`);
    if(task.state==='failed'&&task.error?.code==='INVALID_MESSAGE'){feedback=attempt.error;continue;}
    if(task.error?.code==='UNKNOWN_OUTCOME')throw new RpcRequestError('remote','UNKNOWN_OUTCOME',attempt.error,'workflow.task.get');
    throw Error(attempt.error);
   }
   proof.contextVersionUsed=contextVersion;o.onContextUsed?.(contextVersion,task.id);
   const view=await c.request('patch.get',{sessionId,revisionId:task.patchRevisionId});check();previous=view;proof.revision=view;attempt.revisionId=view.revision.id;attempt.patchDigest=view.patchDigest;
   const candidate=createHash('sha256').update(canonicalJson(view.revision.files.map(f=>({path:f.path,afterHash:f.afterHash})))).digest('hex');
   if(candidate===lastCandidate&&proof.attempts.at(-2)?.contextVersion===contextVersion)throw Error('No progress: model repeated the same failed candidate. No further command or inference was dispatched.');lastCandidate=candidate;
   if(o.onRevision){stage(`Displaying every changed file in candidate ${round+1}/${g.maxAttempts}`);await o.onRevision(view);check();}
   stage(`Testing candidate ${round+1}/${g.maxAttempts}`);
   const pending=view.tests.find(t=>t.state!=='passed');if(!pending)throw Error('Expected a pending revision-bound test.');
   const request=ActionRequestV2.parse({id:pending.actionId,sessionId,taskId:g.id,agentId:`patch-test:${view.patchDigest}`,modelId:g.modelId,mode:c.session.mode,policyVersion:c.session.policyVersion,workspaceId:c.session.workspaceId,snapshotDigest:g.snapshotDigest,argv:g.argv,cwd:'.',network:'denied',timeoutMs:Math.max(1,Math.min(30000,g.expiresAt-Date.now())),maxOutputBytes:8192,expiresAt:Math.min(g.expiresAt,Date.now()+120000)});
   await c.request('patch.test.assess',{sessionId,revisionId:view.revision.id,request});check();
   await c.request('patch.autonomy.authorize',{sessionId,grantId:g.id,revisionId:view.revision.id,request});check();
   // Mark uncertain before dispatch; a lost start response is not permission to retry.
   commandActive=true;await c.request('patch.test.start',{sessionId,revisionId:view.revision.id,request});check();
   const result=await pollApprovedSafetyRun({assertCurrent:()=>{c.assertCurrent();c.editorDigest();},cancelled:()=>o.signal.aborted,poll:()=>c.request('patch.test.poll',{sessionId}),cancel:()=>c.request('patch.test.cancel',{sessionId}),timeoutMs:request.timeoutMs,intervalMs:o.intervalMs??100});
   commandActive=false;attempt.command={...result,stdout:o.redact(result.stdout),stderr:o.redact(result.stderr),error:result.error===null?null:o.redact(result.error)};check();
   if(result.state!=='finished'||result.timedOut||result.cancelled||result.outputExceeded)throw Error(result.error??'Native command failed, timed out, was cancelled or exceeded output limits.');
   const verified=await c.request('patch.test.attach',{sessionId,revisionId:view.revision.id,actionId:request.id});check();proof.revision=verified;
   if(result.exitCode===0&&verified.tests.every(t=>t.state==='passed')){
    let closed:{closed:boolean;contextUpdates:AgentContextUpdate[]}|undefined;
    for(let controls=0;controls<10;controls++){
     try{closed=await c.request('workflow.agent.context.finish',{sessionId,grantId:g.id,expectedVersion:contextVersion});break;}
     catch(error){if(!(error instanceof RpcRequestError)||error.code!=='CONFLICT'||controls===9)throw error;await delay(50);check();}
    }
    if(!closed)throw Error('Context finalization did not return a result.');
    const completion=closed;proof.contextUpdates=AgentContextUpdates.parse(completion.contextUpdates);
    if(!completion.closed){feedback=`Tests passed, but new user context v${proof.contextUpdates.at(-1)?.version??0} arrived after the last request. Incorporate the newer context and verify again within the same limits.`;attempt.error='New context queued after dispatch; prior pass is not completion.';continue;}
    grantClosed=true;check();
    o.onFinalizing?.();proof.state='verified';proof.reason='The fixed user-approved command passed for these exact scratch revision bytes. Review the diff; original Apply still requires exact approval.';return proof;
   }
   feedback=`Approved argv ${JSON.stringify(g.argv)} exited ${result.exitCode}.\nstdout:\n${attempt.command.stdout}\nstderr:\n${attempt.command.stderr}`;attempt.error=`Verification exited ${result.exitCode}.`;
  }
  proof.reason='Approved edit/test attempt limit exhausted. No extra inference was dispatched.';
 }catch(error){
  const text=error instanceof Error?error.message:'Agent operation failed.';
  proof.state=generationActive?'unknown':o.signal.aborted?'cancelled':error instanceof RpcRequestError&&error.code==='UNKNOWN_OUTCOME'?'unknown':'failed';proof.reason=o.redact(text);
 }finally{
  o.onFinalizing?.();
  // Cleanup uses only the pinned old scope, never a newly selected project/session.
  if(commandActive)try{c.assertCurrent();await c.request('patch.test.cancel',{sessionId});}catch{proof.state='unknown';proof.reason+=' Command cancellation was not confirmed.';}
  if(currentTask&&(o.signal.aborted||generationActive))try{c.assertCurrent();await c.request('workflow.task.cancel',{sessionId,taskId:currentTask});}catch{proof.state='unknown';proof.reason+=' Task cancellation was not confirmed.';}
  try{if(!grantClosed){c.assertCurrent();await c.request('patch.autonomy.revoke',{sessionId,grantId:g.id});}}catch{if(proof.state==='verified')proof.state='unknown';proof.reason+=' Grant revocation was not confirmed; it expires automatically and is not restored after broker restart.';}
  if(!grantClosed)try{c.assertCurrent();proof.contextUpdates=AgentContextUpdates.parse(await c.request('workflow.agent.context.list',{sessionId,grantId:g.id}));}catch{proof.reason+=' Context history could not be re-read; inspect the retained runtime log.';}
  if((proof.contextUpdates.at(-1)?.version??0)>proof.contextVersionUsed)proof.reason+=' Newer context remains queued and was not included in a completed model request.';
  proof.finishedAt=new Date().toISOString();
 }
 return proof;
}
