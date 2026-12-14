/** Bounded scheduling over isolated immutable text workspaces. No filesystem, native or provider authority. */
import {createHash} from 'node:crypto';
import {canonicalJson,computeCostMicroUsd,OrchestratorPlan,OrchestratorModelOutput,OrchestratorTaskResult,Usage,type OrchestratorTaskSpec,type WorkflowEdit,type OrchestratorTarget} from '@agent-studio/contracts';
import {DomainError,isDomainError} from '../../domain/errors.js';
import {BoundedWait,UnsettledResponseError} from '../../domain/bounded-wait.js';
import type {SchedulerDeps,SchedulerSnapshot} from './ports.js';
export type {SchedulerDeps,SchedulerInference,SchedulerSnapshot} from './ports.js';
const hash=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const textHash=(value:string)=>createHash('sha256').update(value).digest('hex');
const fail=(message:string):never=>{throw new DomainError('INVALID_MESSAGE',message);};
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
const compare=(a:OrchestratorTaskSpec,b:OrchestratorTaskSpec)=>a.priority-b.priority||(a.id<b.id?-1:a.id>b.id?1:0);
type TopologyTask=Pick<OrchestratorTaskSpec,'id'|'role'|'dependsOn'|'readPaths'|'writePaths'>;
/** Shared deterministic topology validation for inferred allocations and accepted plans. */
export function validateTaskTopology(tasks:readonly TopologyTask[],scope:readonly string[]):void{
 const ids=new Set(tasks.map(t=>t.id));if(ids.size!==tasks.length||new Set(scope).size!==scope.length)fail('duplicate task ID or scope');
 for(const task of tasks){
  if(new Set(task.dependsOn).size!==task.dependsOn.length||task.dependsOn.some(id=>id===task.id||!ids.has(id))||[...task.readPaths,...task.writePaths].some(path=>!scope.includes(path))||new Set(task.readPaths).size!==task.readPaths.length||new Set(task.writePaths).size!==task.writePaths.length)fail('invalid dependency or scoped task paths');
  if(task.role!=='writer'&&task.writePaths.length||task.role==='writer'&&!task.writePaths.length)fail('only writer tasks declare write scopes');
  if(!task.readPaths.length&&!task.writePaths.length)fail('each task needs declared evidence');
 }
 const done=new Map<string,number>();
 while(done.size<tasks.length){const ready=tasks.filter(t=>!done.has(t.id)&&t.dependsOn.every(id=>done.has(id))).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);if(!ready.length)fail('cyclic orchestration DAG');for(const task of ready){const depth=1+Math.max(0,...task.dependsOn.map(id=>done.get(id)!));if(depth>3)fail('orchestration DAG depth exceeds three');done.set(task.id,depth);}}
 const judges=tasks.filter(t=>t.role==='judge'),writers=tasks.filter(t=>t.role==='writer');if(judges.length!==1||!writers.length)fail('one independent judge and at least one writer are required');
 const judge=judges[0]!,ancestors=(id:string):Set<string>=>{const task=tasks.find(t=>t.id===id)!;return new Set(task.dependsOn.flatMap(dep=>[dep,...ancestors(dep)]));};
 if(writers.some(w=>!ancestors(judge.id).has(w.id))||tasks.some(t=>t.role!=='judge'&&t.dependsOn.includes(judge.id))||judge.readPaths.length!==scope.length||scope.some(path=>!judge.readPaths.includes(path)))fail('independent judge must follow all writers and cover their full merged scope');
}
export function validateOrchestratorPlan(input:OrchestratorPlan):void {
 const p=OrchestratorPlan.parse(input);
 if(new Set(p.files.map(f=>f.path)).size!==p.files.length||p.scope.length!==p.files.length||p.files.some(f=>!p.scope.includes(f.path)||textHash(f.text)!==f.hash))fail('duplicate or inconsistent plan scope, file hash or task ID');
 validateTaskTopology(p.tasks,p.scope);
 for(const task of p.tasks)for(const target of task.models){if(p.policy.dataPolicy==='local_only'&&target.model.dataPolicy!=='local_only')throw new DomainError('EGRESS_DENIED','local-only plan cannot route to cloud models');if(target.maxOutputTokens!==null&&task.maxOutputTokens>target.maxOutputTokens||target.contextTokens!==null&&task.maxContextBytes+task.maxOutputTokens>target.contextTokens)throw new DomainError('CAPABILITY_UNSUPPORTED','task exceeds pinned model limits');}
 if(p.policy.providerLimits&&new Set(p.policy.providerLimits.map(l=>l.connectionId)).size!==p.policy.providerLimits.length)fail('duplicate provider limit identity');
 const writerModels=new Set(p.tasks.filter(t=>t.role==='writer').flatMap(w=>w.models.map(m=>`${m.model.connectionId}:${m.model.modelId}`)));
 if(p.tasks.find(t=>t.role==='judge')!.models.some(m=>writerModels.has(`${m.model.connectionId}:${m.model.modelId}`)))fail('judge must use explicitly distinct model identity from writers');
}

export function initialSchedulerSnapshot(plan:OrchestratorPlan):SchedulerSnapshot{return {state:'approved',tasks:plan.tasks.map(t=>({id:t.id,state:'pending',attempts:0,modelDigest:null,routingReason:'Explicit ordered cold-start targets; no empirical quality score.',summary:'',edits:[],verdict:null,usage:null,startedAt:null,finishedAt:null,error:null})),ledger:{reservedTokens:0,chargedTokens:0,reservedCostMicroUsd:0,chargedCostMicroUsd:0,calls:0,unknownCalls:0,providers:[]},edits:[],editsDigest:null,error:null};}
interface Active {task:OrchestratorTaskSpec;target:OrchestratorTarget;controller:AbortController;tokens:number;cost:number}
export class OrchestratorScheduler {
 private readonly plan:OrchestratorPlan;private value:SchedulerSnapshot;private readonly active=new Map<string,Active>();private complete:((s:SchedulerSnapshot)=>void)|undefined;private reject:((error:DomainError)=>void)|undefined;private publicationFailure:DomainError|undefined;private done:Promise<SchedulerSnapshot>|undefined;private timer:ReturnType<typeof setTimeout>|undefined;private pumping=false;private stopping:'failed'|'cancelled'|null=null;
 constructor(private readonly deps:SchedulerDeps){validateOrchestratorPlan(deps.plan);this.plan=structuredClone(deps.plan);this.value=initialSchedulerSnapshot(this.plan);}
 snapshot():SchedulerSnapshot{return structuredClone(this.value);}
 private now():string{return this.deps.now?.()??new Date().toISOString();}
 private result(id:string){return this.value.tasks.find(t=>t.id===id)!;}
 private publish():void {if(this.publicationFailure)return;try{this.deps.onChange(this.snapshot());}catch{this.publicationFailure=new DomainError('PERSISTENCE_UNAVAILABLE','Scheduler state could not be durably recorded; no further dispatch.');this.stopping??='failed';this.value.error={code:this.publicationFailure.code,message:this.publicationFailure.message};for(const task of this.value.tasks)if(task.state==='pending'){task.state='blocked';task.finishedAt=this.now();}for(const a of this.active.values())a.controller.abort();}}
 start():Promise<SchedulerSnapshot>{if(this.done)return this.done;if(this.stopping)return Promise.resolve(this.snapshot());this.done=new Promise((resolve,reject)=>{this.complete=resolve;this.reject=reject;});this.value.state='running';this.timer=setTimeout(()=>{this.value.error={code:'BUDGET_EXCEEDED',message:'Orchestration wall-clock budget expired.'};this.stop('failed');},this.plan.policy.timeoutMs);this.publish();this.pump();return this.done;}
 pause():SchedulerSnapshot{if(!this.stopping&&this.value.state==='running'){this.value.state='paused';this.publish();}return this.snapshot();}
 resume():SchedulerSnapshot{if(this.stopping||this.value.state!=='paused')throw new DomainError('CONFLICT','only a paused live scheduler can resume');this.value.state='running';this.publish();this.pump();return this.snapshot();}
 cancel():SchedulerSnapshot{if(!this.stopping&&['running','paused','approved'].includes(this.value.state)){this.value.error??={code:'CANCELLED',message:'Cancellation requested; waiting for in-flight tasks to settle.'};this.stop('cancelled');}return this.snapshot();}
 private stop(state:'failed'|'cancelled'):void {this.stopping??=state;state=this.stopping;if(!this.active.size)this.value.state=state;for(const task of this.value.tasks)if(task.state==='pending'){task.state=state==='cancelled'?'cancelled':'blocked';task.finishedAt=this.now();}for(const job of this.active.values())job.controller.abort();this.publish();this.finish();}
 private finish():void {if(!this.active.size&&this.stopping&&this.value.state!==this.stopping){this.value.state=this.stopping;this.publish();}if(!this.active.size&&!['running','paused'].includes(this.value.state)){if(this.timer)clearTimeout(this.timer);const resolve=this.complete,reject=this.reject;this.complete=undefined;this.reject=undefined;if(this.publicationFailure)reject?.(this.publicationFailure);else resolve?.(this.snapshot());}}
 private ancestorIds(task:OrchestratorTaskSpec):Set<string>{const found=new Set<string>();const visit=(t:OrchestratorTaskSpec)=>{for(const id of t.dependsOn)if(!found.has(id)){found.add(id);visit(this.plan.tasks.find(t=>t.id===id)!);}};visit(task);return found;}
 private merge(ids:Set<string>):WorkflowEdit[]{
  const virtual=new Map(this.plan.files.map(f=>[f.path,{...f}]));const changed=new Map<string,WorkflowEdit>();const done=new Set<string>();
  while(done.size<ids.size){const ready=this.plan.tasks.filter(t=>ids.has(t.id)&&!done.has(t.id)&&t.dependsOn.every(dep=>!ids.has(dep)||done.has(dep))).sort(compare);if(!ready.length)fail('invalid merge lineage');
   for(const task of ready){const result=this.result(task.id);if(result.state!=='succeeded')throw new DomainError('CONFLICT','cannot merge uncompleted dependency');for(const edit of result.edits){const previous=virtual.get(edit.path);if(!previous||previous.hash!==edit.beforeHash)throw new DomainError('CONFLICT',`Conflicting proposed edits for ${edit.path}; explicit reconciliation required.`);const text=edit.text??'';virtual.set(edit.path,{path:edit.path,text,hash:textHash(text)});changed.set(edit.path,{...edit,beforeHash:this.plan.files.find(f=>f.path===edit.path)!.hash});}done.add(task.id);}}
  return [...changed.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 }
 private packet(task:OrchestratorTaskSpec):unknown {
  const ancestors=this.ancestorIds(task),changes=this.merge(ancestors);const byPath=new Map(changes.map(e=>[e.path,e]));
  const files=this.plan.files.filter(f=>task.readPaths.includes(f.path)||task.writePaths.includes(f.path)).map(f=>{const e=byPath.get(f.path);return e?{path:f.path,text:e.text??'',hash:textHash(e.text??'')}:{...f};});
  return {instruction:this.plan.instruction,task:{id:task.id,role:task.role,instruction:task.instruction,readPaths:task.readPaths,writePaths:task.writePaths},files,dependencies:this.plan.tasks.filter(t=>ancestors.has(t.id)).sort(compare).map(t=>({id:t.id,summary:this.result(t.id).summary})),candidateEdits:task.role==='judge'?changes:[]};
 }
 private canDispatch(task:OrchestratorTaskSpec,target:OrchestratorTarget):boolean {
  const policy=this.plan.policy;if(this.active.size>=policy.maxConcurrency)return false;
  if([...this.active.values()].filter(a=>a.target.model.connectionId===target.model.connectionId).length>=policy.maxPerProvider)return false;
  if(target.model.providerKind==='ollama'&&[...this.active.values()].filter(a=>a.target.model.providerKind==='ollama'&&a.target.resourceKey===target.resourceKey).length>=policy.maxPerResource)return false;
  // Read/write conflicts are serialized too. Independent overlapping writers still conflict at merge.
  return ![...this.active.values()].some(a=>task.writePaths.some(path=>a.task.writePaths.includes(path)||a.task.readPaths.includes(path))||task.readPaths.some(path=>a.task.writePaths.includes(path)));
 }
 private reserve(task:OrchestratorTaskSpec,target:OrchestratorTarget):{tokens:number;cost:number}|null {
  const p=this.plan.policy,ledger=this.value.ledger,tokens=task.maxContextBytes+task.maxOutputTokens;
  if(target.pricing===null&&p.unknownCost==='deny')return null;
  const priced=computeCostMicroUsd(target.pricing,task.maxContextBytes,task.maxOutputTokens);
  if(target.pricing!==null&&priced===null)return null;
  const cost=priced??p.unknownCostReserveMicroUsd;
  const providers=ledger.providers??=[];let provider=providers.find(l=>l.connectionId===target.model.connectionId);if(!provider){provider={connectionId:target.model.connectionId,calls:0,reservedTokens:0,chargedTokens:0};providers.push(provider);}
  const limit=p.providerLimits?.find(l=>l.connectionId===target.model.connectionId);
  if(provider.calls>=(limit?.maxCalls??p.maxCalls)||provider.chargedTokens+provider.reservedTokens+tokens>(limit?.maxTokens??p.maxTokens)||ledger.calls>=p.maxCalls||ledger.chargedTokens+ledger.reservedTokens+tokens>p.maxTokens||ledger.chargedCostMicroUsd+ledger.reservedCostMicroUsd+cost>p.maxCostMicroUsd)return null;
  ledger.reservedTokens+=tokens;ledger.reservedCostMicroUsd+=cost;ledger.calls++;provider.reservedTokens+=tokens;provider.calls++;return {tokens,cost};
 }
 private pump():void {
  if(this.pumping)return;this.pumping=true;
  try{if(this.stopping||this.value.state!=='running'){this.finish();return;}
   for(const task of this.plan.tasks){const result=this.result(task.id);if(result.state==='pending'&&task.dependsOn.some(dep=>['failed','blocked','cancelled'].includes(this.result(dep).state))){result.state='blocked';result.finishedAt=this.now();result.error={code:'CONFLICT',message:'Prerequisite did not succeed.'};}}
   let changed=false;
   for(const task of this.plan.tasks.filter(t=>this.result(t.id).state==='pending'&&t.dependsOn.every(id=>this.result(id).state==='succeeded')).sort(compare)){
    const result=this.result(task.id),index=Math.min(result.attempts,task.models.length-1),target=task.models[index]!;
    if(!this.canDispatch(task,target))continue;
    let packet:unknown;try{packet=this.packet(task);if(bytes(packet)>task.maxContextBytes)throw new DomainError('BUDGET_EXCEEDED','Scoped task packet exceeds context budget.');}catch(error){this.markFailure(result,error);changed=true;continue;}
    const reservation=this.reserve(task,target);if(!reservation){if(this.active.size)continue;this.markFailure(result,new DomainError('BUDGET_EXCEEDED','No atomic call/token/cost reservation is available under explicit policy.'));changed=true;continue;}
    const active:Active={task,target,controller:new AbortController(),...reservation};this.active.set(task.id,active);result.state='running';result.attempts++;result.modelDigest=target.modelDigest;result.startedAt??=this.now();result.routingReason=`Explicit target ${index+1}/${task.models.length}; attempt ${result.attempts}; no fallback or empirical quality score.`;this.publish();
    if(this.stopping||this.value.state!=='running'){this.active.delete(task.id);this.charge(active,null);result.state='cancelled';continue;}
    void this.execute(active,packet);changed=true;
   }
   if(!this.active.size&&this.value.state==='running'){
    if(this.value.tasks.some(t=>t.state==='pending')){if(changed){this.pumping=false;this.pump();return;}this.value.state='failed';this.value.error={code:'CONFLICT',message:'No dispatchable task remains.'};}
    else if(this.value.tasks.some(t=>t.state!=='succeeded')){this.value.state='failed';this.value.error??=this.value.tasks.find(t=>t.error)?.error??{code:'CONFLICT',message:'Orchestration tasks did not all succeed.'};}
    else {try{const judge=this.plan.tasks.find(t=>t.role==='judge')!;if(this.result(judge.id).verdict!=='accept')throw new DomainError('CONFLICT','Independent judge rejected the candidate; reconcile explicitly.');this.value.edits=this.merge(new Set(this.plan.tasks.map(t=>t.id)));if(!this.value.edits.length)throw new DomainError('INVALID_MESSAGE','No proposed correction edits.');if(bytes(this.value.edits)>12*1024)throw new DomainError('BUDGET_EXCEEDED','Merged proposal exceeds12KiB.');this.value.editsDigest=hash(this.value.edits);this.value.state='waiting_approval';}catch(error){this.value.state='failed';this.value.error=this.error(error);}}
    this.publish();this.finish();
   }else if(changed)this.publish();
  }finally{this.pumping=false;}
 }
 private error(error:unknown):NonNullable<SchedulerSnapshot['error']>{return {code:isDomainError(error)?error.code:'INVALID_MESSAGE',message:isDomainError(error)?error.message.slice(0,1024):'Task output failed bounded schema or provenance checks.'};}
 private markFailure(result:SchedulerSnapshot['tasks'][number],error:unknown):void{result.state='failed';result.finishedAt=this.now();result.error=this.error(error);}
 private charge(active:Active,usage:Usage|null):void {
  const ledger=this.value.ledger;ledger.reservedTokens-=active.tokens;ledger.reservedCostMicroUsd-=active.cost;
  const unknownTokens=usage?.inputTokens==null||usage?.outputTokens==null,unknownCost=usage?.costMicroUsd==null;
  ledger.chargedTokens+=unknownTokens?active.tokens:usage!.inputTokens!+usage!.outputTokens!;ledger.chargedCostMicroUsd+=unknownCost?active.cost:usage!.costMicroUsd!;if(unknownTokens||unknownCost)ledger.unknownCalls++;
  const provider=ledger.providers?.find(l=>l.connectionId===active.target.model.connectionId);if(provider){provider.reservedTokens-=active.tokens;provider.chargedTokens+=unknownTokens?active.tokens:usage!.inputTokens!+usage!.outputTokens!;}
  const limit=this.plan.policy.providerLimits?.find(l=>l.connectionId===active.target.model.connectionId);if(provider&&limit&&provider.chargedTokens+provider.reservedTokens>limit.maxTokens){this.value.error={code:'BUDGET_EXCEEDED',message:'Reported per-provider usage exceeded its explicit allowance.'};this.stop('failed');}
  if(ledger.chargedTokens+ledger.reservedTokens>this.plan.policy.maxTokens||ledger.chargedCostMicroUsd+ledger.reservedCostMicroUsd>this.plan.policy.maxCostMicroUsd){this.value.error={code:'BUDGET_EXCEEDED',message:'Reported usage exceeded budget; no additional calls dispatched.'};this.stop('failed');}
 }
 /** Stop dispatch immediately; allow150ms solely for cooperative usage settlement, never remote-cancellation proof. */
 private async boundedInference(active:Active,packet:unknown):Promise<Awaited<ReturnType<SchedulerDeps['infer']>>> {
  const wait=new BoundedWait(active.controller.signal,150,1);
  try{return await wait.run(()=>{if(active.controller.signal.aborted)throw new DomainError('CANCELLED','Task stopped before inference dispatch.');return this.deps.infer({taskId:active.task.id,target:active.target,packet,phase:active.task.role==='judge'?'judge':'worker',maxContextBytes:active.task.maxContextBytes,maxOutputTokens:active.task.maxOutputTokens,dataPolicy:this.plan.policy.dataPolicy},active.controller.signal);});}
  catch(error){if(error instanceof UnsettledResponseError&&!this.publicationFailure)this.value.error={code:error.code,message:error.message};throw error;}
  finally{wait.dispose();}
 }
 private async execute(active:Active,packet:unknown):Promise<void> {
  const {task,target}=active,result=this.result(task.id);let charged=false;
  try{const response=await this.boundedInference(active,packet);const usage=Usage.parse(response.usage);this.charge(active,usage);charged=true;
   if(active.controller.signal.aborted||this.stopping||['cancelled','failed'].includes(this.value.state))throw new DomainError('CANCELLED','Task cancelled after dispatch; no result applied.');
   if(Buffer.byteLength(response.text)>16*1024)throw new DomainError('BUDGET_EXCEEDED','Task output exceeds16KiB.');const output=OrchestratorModelOutput.parse(JSON.parse(response.text));
   if(task.role!=='writer'&&output.edits.length||task.role==='judge'&&output.verdict===null||task.role!=='judge'&&output.verdict!==null)throw new DomainError('POLICY_DENIED',`Task role ${task.role} returned ${output.edits.length} edit(s) and verdict ${output.verdict??'null'}; this role may not emit edits or approval authority outside its contract.`);
   const files=(packet as {files:OrchestratorPlan['files']}).files;if(new Set(output.edits.map(e=>e.path)).size!==output.edits.length||output.edits.some(e=>!task.writePaths.includes(e.path)||!files.some(f=>f.path===e.path&&f.hash===e.beforeHash)))throw new DomainError('POLICY_DENIED','Proposed edit is duplicate, outside scope or does not bind the task snapshot.');
   const proposed={...result,state:'succeeded' as const,summary:output.summary,edits:output.edits,verdict:output.verdict,usage,finishedAt:this.now(),error:null};
   if(bytes(this.plan)+bytes({...this.value,tasks:this.value.tasks.map(t=>t.id===task.id?proposed:t)})+bytes(output.edits)>44*1024)throw new DomainError('BUDGET_EXCEEDED','Retained task evidence exceeds run frame budget.');
   Object.assign(result,OrchestratorTaskResult.parse(proposed));
  }catch(error){if(!charged)this.charge(active,null);const code=isDomainError(error)?error.code:'INVALID_MESSAGE';const retryable=['RATE_LIMITED','PROVIDER_UNAVAILABLE','INVALID_MESSAGE'].includes(code)&&!active.controller.signal.aborted&&!this.stopping&&this.value.state==='running'&&result.attempts<this.plan.policy.maxAttempts;
   if(retryable){if(code==='RATE_LIMITED'&&target.model.providerKind!=='fake'){await new Promise<void>(resolve=>{const timer=setTimeout(done,Math.min(1000,100*2**(result.attempts-1)));function done(){clearTimeout(timer);active.controller.signal.removeEventListener('abort',done);resolve();}active.controller.signal.addEventListener('abort',done,{once:true});if(active.controller.signal.aborted)done();});}if(active.controller.signal.aborted||this.value.state!=='running'){result.state='cancelled';result.finishedAt=this.now();result.error=this.error(error);return;}result.state='pending';result.error=this.error(error);result.routingReason='Bounded explicit retry/escalation after failed validation or provider availability; prior reservation retained as charged.';}else if(active.controller.signal.aborted||this.value.state==='cancelled'){result.state='cancelled';result.finishedAt=this.now();result.error=this.error(error);}else this.markFailure(result,error);
  }finally{this.active.delete(task.id);this.publish();this.pump();this.finish();}
 }
}
