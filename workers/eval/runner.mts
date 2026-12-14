/** Offline authored evaluation. No provider, shell, credential or source-apply authority. */
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir,platform,arch} from 'node:os';
import {join} from 'node:path';
import type {OrchestratorPlan,OrchestratorTarget,OrchestratorTaskSpec,ContextSnapshot,Session} from '@agent-studio/contracts';
import {OrchestratorScheduler} from '../../packages/runtime/src/workflow/orchestration/scheduler.js';
import {ScopedReadCache} from '../../packages/runtime/src/context/read-cache.js';
import {DomainError} from '../../packages/runtime/src/domain/errors.js';
import {analyzeReviewFiles} from '../../packages/runtime/src/review/analyzers/static.js';
import {RuntimeService} from '../../packages/runtime/src/application/runtime-service.js';
import {SqliteUnitOfWork} from '../../packages/runtime/src/persistence/sqlite.js';
import {createEvidence,packContext,contextHash,snapshotIdentity} from '../../packages/runtime/src/context/engine.js';
export const STRATEGIES=['single','sequential','parallel','escalation','shared-context','local-only'] as const;
export type Strategy=typeof STRATEGIES[number];
interface Case {id:string;split:string;instruction:string;files:{path:string;text:string}[];primaryUnavailable:boolean}
const read=<T,>(name:string):T=>JSON.parse(readFileSync(new URL(`../../fixtures/${name}`,import.meta.url),'utf8')) as T;
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const id='00000000-0000-4000-8000-000000000011';
export const BUDGET={maxConcurrency:2,maxPerProvider:2,maxPerResource:2,maxCalls:12,maxTokens:100000,maxCostMicroUsd:10000,unknownCost:'reserve' as const,unknownCostReserveMicroUsd:100,timeoutMs:5000,maxAttempts:2,dataPolicy:'local_only' as const};
const target=(modelId:string):OrchestratorTarget=>({model:{connectionId:id,modelId,providerKind:'fake',capabilityVersion:hash('fixture-capability'),billing:'local',dataPolicy:'local_only',fallback:null},modelDigest:hash(modelId),pricing:null,resourceKey:id,contextTokens:null,maxOutputTokens:null});
export function evaluationPlan(c:Case,strategy:Strategy):OrchestratorPlan {
 const paths=c.files.map(f=>f.path),files=c.files.map(f=>({...f,hash:hash(f.text)}));
 const worker=(name:string,scope:string[],dependsOn:string[]=[]):OrchestratorTaskSpec=>({id:name,role:'writer',dependsOn,readPaths:scope,writePaths:scope,instruction:c.instruction,priority:0,models:[target(`${name}_primary`),...(strategy==='escalation'?[target(`${name}_secondary`)]:[])],maxOutputTokens:256,maxContextBytes:4096});
 const writers=strategy==='single'?[worker('single',paths)]:[worker('left',[paths[0]!]),worker('right',[paths[1]!],strategy==='sequential'?['left']:[])];
 return {id,sessionId:id,workspaceId:'authored-evaluation',baseCommit:'a'.repeat(40),baseManifestHash:hash(JSON.stringify(files)),mode:'ORCHESTRATOR',policyVersion:1,executionPolicy:'AUTO',instruction:c.instruction,scope:paths,files,tasks:[...writers,{...worker('judge',paths,writers.map(w=>w.id)),role:'judge',writePaths:[],models:[target('independent_judge')]}],policy:{...BUDGET},createdAt:'2026-12-10T00:00:00.000Z'};
}
async function measure(c:Case,strategy:Strategy,seed:number,repeat:number,expected:{path:string;text:string}[]) {
 const plan=evaluationPlan(c,strategy),cache=new ScopedReadCache();let sourceReads=0,workspaceChecks=0,inputBytes=0,active=0,peakConcurrency=0;
 const start=performance.now();
 for(let round=0;round<4;round++){workspaceChecks++;for(const file of plan.files){const load=async()=>{sourceReads++;return file;};if(strategy==='shared-context')await cache.get({workspaceId:plan.workspaceId,sessionId:id,mode:plan.mode,policy:plan.executionPolicy,policyVersion:plan.policyVersion,modelDigest:hash('captured-source-model'),baseCommit:plan.baseCommit,snapshotDigest:hash(c.id),scope:plan.scope,path:file.path},load,undefined,file.hash);else await load();}}
 const scheduler=new OrchestratorScheduler({plan,onChange:()=>{},now:()=>plan.createdAt,infer:async(input,signal)=>{
  inputBytes+=Buffer.byteLength(JSON.stringify(input.packet));active++;peakConcurrency=Math.max(peakConcurrency,active);
  try {await new Promise<void>(resolve=>setTimeout(resolve,1+(parseInt(hash(`${seed}:${c.id}:${input.taskId}:${input.target.model.modelId}`).slice(0,4),16)%3)));
   if(signal.aborted)throw new DomainError('CANCELLED','Authored evaluation cancelled');
   if(c.primaryUnavailable&&input.target.model.modelId.endsWith('_primary'))throw new DomainError('RATE_LIMITED','Authored primary availability failure');
   const packet=input.packet as {task:{role:string;writePaths:string[]};files:{path:string;text:string;hash:string}[]};
   return {text:JSON.stringify({summary:'Authored fixture proposal only',edits:packet.task.role==='writer'?packet.files.filter(f=>packet.task.writePaths.includes(f.path)).map(f=>({path:f.path,beforeHash:f.hash,text:f.text+'// review fixture correction\n'})):[],verdict:packet.task.role==='judge'?'accept':null}),usage:{inputTokens:null,outputTokens:null,costMicroUsd:null,billing:'local'}};
  }finally{active--;}
 }});
 const result=await scheduler.start(),actual=result.edits.map(e=>({path:e.path,text:e.text}));
 return {strategy,caseId:c.id,split:c.split,seed,repeat,primaryUnavailable:c.primaryUnavailable,budget:{...BUDGET},state:result.state,exactProposalCorrect:result.state==='waiting_approval'&&JSON.stringify(actual)===JSON.stringify(expected),calls:result.ledger.calls,inputBytes,inputTokens:null,outputTokens:null,costMicroUsd:null,conservativeChargedTokens:result.ledger.chargedTokens,conservativeChargedCostMicroUsd:result.ledger.chargedCostMicroUsd,sourceReads,workspaceChecks,peakConcurrency,elapsedMs:performance.now()-start,editsDigest:result.editsDigest};
}
function reviewer() {
 const labels=read<{cases:{file:string;category:string;expectedCandidate:boolean}[]}>('evaluation/reviewer-labels.json');
 const rows=labels.cases.map(label=>{const text=readFileSync(new URL(`../../fixtures/evaluation/${label.file}`,import.meta.url),'utf8');const observations=analyzeReviewFiles([{path:`src/${label.file.split('/').pop()!}`,side:'base',text,hash:hash(text)}]);return {...label,observedCandidate:observations.some(o=>o.category===label.category),citationCount:observations.length};});
 const count=(expected:boolean,observed:boolean)=>rows.filter(r=>r.expectedCandidate===expected&&r.observedCandidate===observed).length;
 const truePositives=count(true,true),falsePositives=count(false,true),falseNegatives=count(true,false),trueNegatives=count(false,false);
 return {profile:'Authored held-out syntactic candidate labels; no vulnerability reproduction or model inference',cases:rows.length,truePositives,falsePositives,falseNegatives,trueNegatives,precision:truePositives/(truePositives+falsePositives),recall:truePositives/(truePositives+falseNegatives),rows};
}
async function retrieval() {
 const files=read<{files:{path:string;text:string}[]}>('context/corpus.json').files.map(f=>({...f,hash:hash(f.text)}));
 let sequence=0,tick=0;const ids={uuid:()=>`00000000-0000-4000-8000-${(++sequence).toString(16).padStart(12,'0')}`},clock={nowIso:()=>new Date(Date.UTC(2026,11,10)+tick++).toISOString()};
 const dir=mkdtempSync(join(tmpdir(),'agentstudio-eval-')),uow=SqliteUnitOfWork.open(join(dir,'eval.db'),{ids,clock}),runtime=new RuntimeService({allowTestModels:true,uow,ids,clock});
 try {
  const session=await runtime.handle('session.create',{workspaceId:'evaluation',mode:'PLAN',policy:'MANUAL'}) as Session;
  const snapshot:ContextSnapshot={id:ids.uuid(),sessionId:session.id,workspaceId:session.workspaceId,mode:session.mode,policy:session.policy,policyVersion:0,...runtime.workflowModel(session.id),baseCommit:'a'.repeat(40),baseManifestHash:'b'.repeat(64),scope:files.map(f=>f.path),files:files.map(f=>({path:f.path,hash:f.hash})),snapshotDigest:'0'.repeat(64),engineVersion:'scoped-fts5-ts6.0.3-v1',createdAt:clock.nowIso()};
  snapshot.snapshotDigest=contextHash(snapshotIdentity(snapshot));const evidence=createEvidence(snapshot,files);uow.write(tx=>tx.context.save(snapshot,files,evidence));
  const splits=['calibration','heldout'].map(split=>{const tasks=read<{tasks:{query:string;expected:string[]}[]}>(`context/${split}.json`).tasks;
   const rows=tasks.map(task=>{const start=performance.now(),hits=uow.read(tx=>tx.context.search(session.id,snapshot.id,task.query,16));
    const required=[{id:'instruction',kind:'instruction' as const,text:'Locate the relevant implementation.'},{id:'feedback',kind:'feedback' as const,text:'Unresolved correction: preserve exact source and user feedback; proposals need approval.'}];
    const packed=packContext({snapshot,query:task.query,required,mandatory:[],optional:hits,budget:{maxContextTokens:32768,reservedOutputTokens:4096,reservedSystemTokens:2048,maxBytes:6000,maxItems:2},modelContextTokens:null});
    const selected=[...new Set(packed.payload.evidence.map(e=>e.path))];return {query:task.query,selected,expected:task.expected,expectedPathRecall:task.expected.filter(p=>selected.includes(p)).length/task.expected.length,selectedPathPrecision:selected.length?selected.filter(p=>task.expected.includes(p)).length/selected.length:0,inputBytes:packed.inputBytes,baselineBytes:Buffer.byteLength(JSON.stringify({query:task.query,required,evidence:evidence.filter(e=>e.kind==='file')})),feedbackPreserved:JSON.stringify(packed.payload.required)===JSON.stringify(required),elapsedMs:performance.now()-start};});
   return {split:split==='heldout'?'historical-heldout-control':split,taskCount:rows.length,meanExpectedPathRecall:rows.reduce((n,r)=>n+r.expectedPathRecall,0)/rows.length,rows};});
  return {profile:'Historical Stage09 authored path labels reused as regression controls, not new independent held-out evidence',splits};
 }finally{await runtime.dispose();uow.close();rmSync(dir,{recursive:true,force:true});}
}
const quantile=(values:number[],p:number)=>[...values].sort((a,b)=>a-b)[Math.max(0,Math.ceil(values.length*p)-1)]!;
export async function runEvaluation({seed,repeats}:{seed:number;repeats:number}) {
 if(!Number.isSafeInteger(seed)||seed<0||!Number.isInteger(repeats)||repeats<1||repeats>5)throw new DomainError('INVALID_MESSAGE','Evaluation requires an unsigned safe seed and 1..5 repeats');
 const cases=read<{cases:Case[]}>('evaluation/matrix-cases.json').cases,labels=read<{cases:Record<string,{expectedEdits:{path:string;text:string}[]}>}>('evaluation/matrix-labels.json');
 if(cases.length>8)throw new DomainError('BUDGET_EXCEEDED','Evaluation corpus exceeds eight cases');
 let random=seed>>>0;const next=()=>{random=(Math.imul(1664525,random)+1013904223)>>>0;return random;};
 const jobs=Array.from({length:repeats},(_,repeat)=>cases.flatMap(c=>STRATEGIES.map(strategy=>({c,strategy,repeat})))).flat();
 for(let i=jobs.length-1;i>0;i--){const j=next()%(i+1);[jobs[i],jobs[j]]=[jobs[j]!,jobs[i]!];}
 const rows:Awaited<ReturnType<typeof measure>>[]=[];
 for(const job of jobs){const expected=labels.cases[job.c.id];if(!expected)throw new DomainError('INVALID_MESSAGE','Missing fixture oracle');rows.push(await measure(job.c,job.strategy,seed,job.repeat,expected.expectedEdits));}
 const strategies=STRATEGIES.map(strategy=>{const group=rows.filter(r=>r.strategy===strategy);return {strategy,samples:group.length,exactProposalRate:group.filter(r=>r.exactProposalCorrect).length/group.length,calls:group.reduce((n,r)=>n+r.calls,0),inputBytes:group.reduce((n,r)=>n+r.inputBytes,0),p50Ms:quantile(group.map(r=>r.elapsedMs),.5),p95Ms:quantile(group.map(r=>r.elapsedMs),.95)};});
 return {schemaVersion:1,profile:'Seeded authored fake-response conformance; no real model accuracy, speed or price claims',seed,repeats,environment:{node:process.version,platform:platform(),arch:arch(),rssSampleBytes:process.memoryUsage().rss,memoryMeasurement:'One process RSS sample; not peak attribution'},liveCalls:0,sourceLabelsPassedToInference:false,recommendedProductionModel:null,rows,strategies,reviewer:reviewer(),retrieval:await retrieval()};
}
const withoutTiming=<T extends {elapsedMs:number}>(value:T):Omit<T,'elapsedMs'>=>{const {elapsedMs,...rest}=value;void elapsedMs;return rest;};
export function deterministicProjection(report:Awaited<ReturnType<typeof runEvaluation>>) {
 return {seed:report.seed,repeats:report.repeats,rows:report.rows.map(withoutTiming),reviewer:report.reviewer,retrieval:{...report.retrieval,splits:report.retrieval.splits.map(s=>({...s,rows:s.rows.map(withoutTiming)}))}};
}
