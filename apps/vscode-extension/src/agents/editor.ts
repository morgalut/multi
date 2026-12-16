/** User-owned templates and background controls over the existing workflow/native owners. */
import * as vscode from 'vscode';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdir,lstat,readdir,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {AutonomyGrant,AgentArgv,canonicalJson,type AgentTemplate,type AgentContextUpdate} from '@agent-studio/contracts';
import type {WorkflowContext} from '../workflow/editor.js';
import type {ModelUi} from '../model-commands.js';
import {listModelConnections,listModelCatalog} from '../model-catalog.js';
import {estimateTask} from '../task-estimate.js';
import {displayApprovalJson} from '../safety-command.js';
import {AgentTemplates,readPrivateText,templateInstruction,type TemplateSnapshot} from './templates.js';
import {runAgentLoop,type AgentProof} from './loop.js';
import {RpcRequestError} from '../rpc-client.js';
import {setTimeout as delay} from 'node:timers/promises';
export const AGENT_COMMANDS={create:'agentStudio.agents.create',manage:'agentStudio.agents.manage'} as const;
export interface AgentSeed {instruction:string;scope:string[];templates?:{id:string;role:AgentTemplate['role'];instruction:string}[]}
interface AgentEditorDeps {context:()=>Promise<WorkflowContext>;sessionId:()=>string|undefined;ui:ModelUi;storage:string;chooseFiles:()=>Promise<string[]|undefined>;openPatch:(id:string)=>Promise<void>;collaborate:(seed:AgentSeed)=>Promise<void>;redact:(text:string)=>string;changed:()=>void;externalBusy:()=>boolean;clearFinished:()=>Promise<void>;planTask:(instruction?:string,scope?:string[])=>Promise<void>}
interface Job {sessionId:string;grantId:string;context:WorkflowContext;controller:AbortController;done:Promise<void>;stage:string;taskId:string|null;proof:AgentProof|null;finished:boolean;contextUpdates:AgentContextUpdate[];contextVersionUsed:number;acceptingContext:boolean}
const SCHEME='agentstudio-agent-proof';
export class AgentsEditor implements vscode.Disposable {
 readonly templates:AgentTemplates;private job:Job|undefined;private configuring=false;private disposed=false;
 private readonly documents=new Map<string,string>();private readonly provider:vscode.Disposable;
 constructor(private readonly deps:AgentEditorDeps){
  this.templates=new AgentTemplates(join(deps.storage,'agents'));
  this.provider=vscode.workspace.registerTextDocumentContentProvider(SCHEME,{provideTextDocumentContent:uri=>{const text=this.documents.get(uri.toString());if(text===undefined)throw Error('Open this saved agent proof again.');return text;}});
 }
 view(){const j=this.job;return j&&j.sessionId===this.deps.sessionId()?{processing:!j.finished,acceptingContext:!j.finished&&j.acceptingContext,stage:j.stage.slice(0,512),contextVersion:j.contextUpdates.length,contextVersionUsed:j.contextVersionUsed}:null;}
 state():{processing:boolean;stage:string|null;proof:AgentProof|null;contextVersion:number;contextVersionUsed:number}{return {processing:this.processing,stage:this.job?.stage??null,proof:this.job?.proof??null,contextVersion:this.job?.contextUpdates.length??0,contextVersionUsed:this.job?.contextVersionUsed??0};}
 get processing():boolean{return this.configuring||!!this.job&&!this.job.finished;}
 async run(action:keyof typeof AGENT_COMMANDS):Promise<void>{
  if(action==='create')return this.create();
  const active=this.job&&!this.job.finished;
  const options=[...(active?[{label:`Status: ${this.job!.stage}`,value:'status'},{label:'Add task context',value:'context'},{label:'Wait for background agent',value:'wait'},{label:'Cancel background agent',value:'cancel'}]:[]),{label:'Plan agents for a hard task',value:'smart'},{label:'Run an agent in the background',value:'run'},{label:'Run agents together (task dashboard)',value:'together'},{label:'Edit prompt, skill, tools and processes',value:'edit'},{label:'Create agent',value:'create'},{label:'Delete reusable agent definition',value:'delete'},{label:'Remove finished task agents from dashboard',value:'clear'},{label:'Open saved execution proof',value:'proof'},...(this.job?.proof?.revision?[{label:'Review final diff (original Apply is separate)',value:'diff'}]:[])];
  const selected=await this.deps.ui.pick(options,{title:'Agents',placeHolder:'Templates are shared across projects. Runs and approvals remain project/session scoped.'});
  if(selected==='status'){this.deps.ui.info(this.job?.stage??'No background agent.');return;}
  if(selected==='context')return this.addContext();
  if(selected==='wait'){await this.job?.done;return this.showProof();}
  if(selected==='cancel'){this.job?.controller.abort();this.deps.ui.info('Cancellation requested. Waiting for native/process evidence; no new work will start.');return;}
  if(selected==='create')return this.create();
  if(selected==='delete'){
   if(this.processing||this.deps.externalBusy())throw Error('Finish or cancel active work before deleting an agent definition.');
   const snapshot=await this.chooseTemplate();if(!snapshot)return;
   if(!await this.deps.ui.confirm('Delete this reusable agent?',`Shared definition ${displayApprovalJson(snapshot.path)}\nDigest ${snapshot.digest}\n\nRemove it from all project pickers. Saved task results, approvals and proof remain. The definition is kept in the private recovery folder.`,'Delete agent'))return;
   const recovery=await this.templates.remove(snapshot);this.deps.ui.info(`Agent removed. Its definition can be recovered from ${recovery}. Execution proof was retained.`);return;
  }
  if(selected==='clear'){
   if(this.processing)throw Error('Finish or cancel the running agent before clearing its dashboard.');
   if(this.job?.finished)this.job=undefined;else await this.deps.clearFinished();this.deps.changed();this.deps.ui.info('Finished task agents removed from the active dashboard. Immutable task history, diffs, approvals and proof remain available.');return;
  }

  if(selected==='proof')return this.showProof();
  if(selected==='diff'){const proof=this.job?.proof;if(proof?.revision){if(this.deps.sessionId()!==proof.sessionId)throw Error('Open the original agent session before reviewing its revision.');await this.deps.openPatch(proof.revision.revision.id);}return;}
  if(selected==='edit'){const snapshot=await this.chooseTemplate(true);if(snapshot)await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(snapshot.path)),{preview:false});return;}
  if(selected==='smart')return this.planTask();
  if(selected==='run'||selected==='together'){
   if(this.processing||this.deps.externalBusy())throw Error('Finish or cancel active project work before starting another writer.');
   this.configuring=true;try{if(selected==='run')await this.start();else await this.together();}finally{this.configuring=false;this.deps.changed();}
  }
 }
 async planTask(instruction?:string):Promise<void>{
  if(this.processing||this.deps.externalBusy())throw Error('Finish or cancel current project work before planning another team.');
  this.configuring=true;try{const task=instruction??await this.deps.ui.input({title:'Smart task',prompt:'Describe the task. The orchestrator will recommend how many agents it needs within your limits.',validate:v=>v.trim().length>0&&v.length<=4096?undefined:'Enter 1–4096 characters.'});if(!task)return;const scope=await this.deps.chooseFiles();if(!scope?.length)return;await this.deps.planTask(task,scope);}finally{this.configuring=false;this.deps.changed();}
 }
 async addContext():Promise<void>{
  const job=this.job;if(!job||job.finished||!job.acceptingContext)throw Error('The agent is finished or finalizing. Add this context in a new approved task.');
  if(job.contextUpdates.length>=8)throw Error('This run already has eight context updates. Existing notes are retained; start a new approved run for additional context.');
  const text=await this.deps.ui.input({title:'Add context to running task',prompt:'Paste a relevant clarification or file excerpt (up to 1024 characters). It is queued for the next model request, never a permission or budget change.',validate:v=>v.trim().length>0&&v.length<=1024?undefined:'Enter 1–1024 characters.'});
  if(text===undefined)return;if(this.job!==job||job.finished||!job.acceptingContext||this.deps.sessionId()!==job.sessionId)throw Error('Task or session changed before context was queued. Nothing was sent.');
  if(this.deps.redact(text)!==text)throw Error('Context contains credential-shaped data. Remove the secret before adding it.');
  const id=randomUUID(),createdAt=new Date().toISOString(),c=job.context;c.assertCurrent();
  let accepted:AgentContextUpdate|undefined;
  for(let attempt=0;attempt<10;attempt++){
   const notes=await c.request('workflow.agent.context.list',{sessionId:job.sessionId,grantId:job.grantId});c.assertCurrent();job.contextUpdates=notes;
   const existing=notes.find(n=>n.id===id);if(existing){accepted=existing;break;}
   const note={id,version:notes.length+1,body:text,createdAt};
   try{accepted=await c.request('workflow.agent.context.add',{sessionId:job.sessionId,grantId:job.grantId,note});c.assertCurrent();break;}
   catch(error){
    if(error instanceof RpcRequestError&&error.code==='CONFLICT'&&attempt<9){await delay(50);continue;}
    if(error instanceof RpcRequestError&&error.code==='UNKNOWN_OUTCOME'){
     const stored=await c.request('workflow.agent.context.list',{sessionId:job.sessionId,grantId:job.grantId});c.assertCurrent();job.contextUpdates=stored;accepted=stored.find(n=>n.id===id);
     if(accepted)break;throw new Error('Context submission outcome is unknown. Nothing was resent; inspect retained context before another submission.',{cause:error});
    }
    throw error;
   }
  }
  if(!accepted)throw Error('Task context control remained busy. No update was confirmed.');
  if(!job.contextUpdates.some(n=>n.id===accepted!.id))job.contextUpdates.push(accepted);
  this.deps.ui.info(`Context v${accepted.version} queued and retained in the session log. An in-flight request is unchanged; the next model request will include it. It cannot expand file scope, commands or limits.`);this.deps.changed();
 }
 private async chooseTemplate(repair:true):Promise<{path:string}|undefined>;
 private async chooseTemplate():Promise<TemplateSnapshot|undefined>;
 private async chooseTemplate(repair=false):Promise<TemplateSnapshot|{path:string}|undefined>{const templates=await this.templates.list(),invalid=this.templates.invalid;
  if(invalid.length&&!repair)this.deps.ui.info(`Skipped ${invalid.map(file=>`${file.name}: ${file.reason}`).join('; ')}. Use Edit to repair it.`.slice(0,512));
  if(!templates.length&&!(repair&&invalid.length)){this.deps.ui.info('Create an agent first, then edit its prompt, skill, tools and processes.');return;}
  return this.deps.ui.pick<TemplateSnapshot|{path:string}>([...templates.map(t=>({label:t.template.name,description:t.template.role,detail:t.path,value:t})),...(repair?invalid.map(file=>({label:file.name,description:`needs repair: ${file.reason}`.slice(0,200),detail:file.path,value:{path:file.path}})):[])],{title:'Choose agent',placeHolder:'The exact loaded template is pinned; edits affect the next run.'});
 }
 private async create():Promise<void>{
  const id=await this.deps.ui.input({title:'Create agent',prompt:'Unique lowercase ID, e.g. python-builder. A private editable JSON file will be shared across your projects.',validate:v=>/^[a-z][a-z0-9-]{0,47}$/.test(v)?undefined:'Use 1–48 lowercase letters, digits or hyphens, starting with a letter.'});if(!id)return;
  const role=await this.deps.ui.pick([{label:'Writer',value:'writer' as const},{label:'Reader',value:'reader' as const},{label:'Independent judge',value:'judge' as const}],{title:'Agent role',placeHolder:'Role limits are enforced by the runtime, regardless of the prompt.'});if(!role)return;
  const path=await this.templates.create({version:1,id,name:id,role,prompt:role==='writer'?'Implement the user task within its declared scope. Use actual test failures to correct the candidate.':'Inspect only the provided scoped evidence. Report concrete observations and limitations.',skill:'Preserve human feedback. Never claim success without observed evidence.',tools:role==='writer'?['project_context','propose_edits','verify']:role==='judge'?['project_context','review']:['project_context'],processes:[]});
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path)),{preview:false});this.deps.ui.info('Agent created. Edit and save this JSON to change its prompt, skill, supported tools or fixed process argv. Configuration never grants execution permission.');
 }
 private async checked():Promise<WorkflowContext>{
  const c=await this.deps.context();c.assertCurrent();if((c.version??0)<16)throw Error('Background agent execution requires runtime protocol v16.');
  if(!['CODE','ORCHESTRATOR'].includes(c.session.mode)||c.session.policy!=='AUTO'||c.session.status!=='active')throw Error('Choose active CODE or ORCHESTRATOR and enable Auto before granting a bounded unattended run.');
  const editors=c.editorDigest();return {...c,assertCurrent:()=>{c.assertCurrent();if(c.editorDigest()!==editors)throw Error('Source editors changed; background agent scope is stale.');}};
 }
 private async start():Promise<void>{
  const c=await this.checked(),snapshot=await this.chooseTemplate();c.assertCurrent();if(!snapshot)return;
  if(snapshot.template.role!=='writer'||!['project_context','propose_edits','verify'].every(t=>snapshot.template.tools.includes(t as AgentTemplate['tools'][number])))throw Error('A background repair writer needs project_context, propose_edits and verify. Use Run agents together for readers and judges.');
  const task=await this.deps.ui.input({title:'Background agent task',prompt:'Describe the requested result. The agent works only in approved scratch files.',validate:v=>v.trim().length>0&&v.length<=2048?undefined:'Enter 1–2048 characters.'});c.assertCurrent();if(!task)return;
  if(vscode.workspace.textDocuments.some(d=>d.uri.scheme==='file'&&d.uri.fsPath===snapshot.path&&d.isDirty))throw Error('Save the agent template before starting.');
  const instruction=templateInstruction(snapshot,task),scope=await this.deps.chooseFiles();c.assertCurrent();if(!scope?.length)return;
  const process=snapshot.template.processes.length?await this.deps.ui.pick(snapshot.template.processes.map(p=>({label:p.name,detail:JSON.stringify(p.argv),value:p.argv})),{title:'Fixed verification process',placeHolder:'This exact argv will be shown in the run grant.'}):undefined;c.assertCurrent();
  const text=process?JSON.stringify(process):await this.deps.ui.input({title:'Agent verification argv',prompt:'Exact JSON argv for your real assertions; fixed for every revision. Sandbox has BusyBox, not host Node/Python/npm. Use a test script outside the editable scope.',placeHolder:'["/bin/sh","/work/tests/check.sh"]',validate:v=>{try{AgentArgv.parse(JSON.parse(v));return;}catch{return 'Enter valid absolute executable argv; command strings are unavailable.';}}});c.assertCurrent();if(!text)return;const argv=AgentArgv.parse(JSON.parse(text));
  const showEachDiff=await this.deps.ui.pick([{label:'Show every changed file diff (default)',value:true},{label:'Unattended: show final file diffs only',value:false}],{title:'Agent diff display',placeHolder:'Every-file review is the default; suppress intermediate previews only for an explicitly unattended run.'});c.assertCurrent();if(showEachDiff===undefined)return;
  const maxAttempts=await this.deps.ui.pick([1,2,3].map(value=>({label:`${value} edit/test attempt${value===1?'':'s'}`,value})),{title:'Maximum agent attempts',placeHolder:'A finite cap prevents infinite loops. Same failed output also stops the run.'});c.assertCurrent();if(!maxAttempts)return;
  await this.proofDirectory();c.assertCurrent();
  const model=await c.request('workflow.model',{sessionId:c.session.id});c.assertCurrent();
  const connections=await listModelConnections(c),catalog=await listModelCatalog(c);c.assertCurrent();
  const advertised=catalog.find(m=>m.connectionId===model.model.connectionId&&m.modelId===model.model.modelId)?.capabilities.maxOutputTokens;
  const budget={maxOutputTokens:Math.min(4096,advertised??4096),maxContextBytes:32768,maxRounds:1 as const,maxEdits:8,timeoutMs:30000};
  await c.request('patch.close',{sessionId:c.session.id});c.assertCurrent();
  const plan=await c.request('workflow.edit.prepare',{sessionId:c.session.id,expectedModelDigest:model.modelDigest,instruction,scope,acceptance:['Pass the exact fixed user-approved verification argv.'],budget});c.assertCurrent();
  const challenge=await c.request('patch.autonomy.challenge',{sessionId:c.session.id});c.assertCurrent();
  const grant=AutonomyGrant.parse({brokerNonce:challenge.brokerNonce,id:randomUUID(),sessionId:c.session.id,workspaceId:c.session.workspaceId,mode:c.session.mode,policyVersion:c.session.policyVersion,snapshotDigest:plan.revision.baseManifestHash,modelId:model.modelDigest,scope,argv,maxAttempts,maxOutputTokens:budget.maxOutputTokens,maxContextBytes:budget.maxContextBytes,expiresAt:Date.now()+600000});
  const estimate=estimateTask([{id:snapshot.template.id,models:[model.model],maxContextBytes:budget.maxContextBytes,maxOutputTokens:budget.maxOutputTokens}],connections,catalog,maxAttempts,false);if(estimate.limited)throw Error(estimate.text);
  const digest=createHash('sha256').update(canonicalJson(grant)).digest('hex');
  const yes=await this.deps.ui.confirm('Allow this bounded background agent?',`${estimate.text}\n\nTemplate: ${displayApprovalJson(snapshot.path)}\nTemplate digest: ${snapshot.digest}\nUser task: ${displayApprovalJson(task)}\n\nExact native grant:\n${displayApprovalJson(grant,2)}\nDigest: ${digest}\n\nAllow up to ${maxAttempts} model calls and the fixed revision-bound test command in isolated scratch; network denied, each test 30 seconds/8192 output bytes, overall grant expires in ten minutes. Diff display: ${showEachDiff?"every changed file in every candidate":"explicitly unattended; final file diffs only"}. No extra tools, model fallback, source Apply or automatic restart. Known failed tests or newly queued user context may trigger another correction within this cap. Bounded redacted test stdout/stderr and any context you explicitly add may be sent to the selected model for repair. Uncertain outcomes stop. A passed command proves only its assertions. Review the exact final diff and approve original Apply separately.`,'Start background agent');c.assertCurrent();
  const decision=await c.request('patch.autonomy.decide',{sessionId:c.session.id,grant,shownDigest:digest,decision:yes?'approve':'deny'});c.assertCurrent();if(!yes||!decision.accepted)return;
  const job:Job={sessionId:c.session.id,grantId:grant.id,context:{...c,modelDigest:model.modelDigest},controller:new AbortController(),done:Promise.resolve(),stage:'Starting bounded background agent',taskId:null,proof:null,finished:false,contextUpdates:[],contextVersionUsed:0,acceptingContext:true};this.job=job;this.deps.changed();
  job.done=runAgentLoop({context:{...c,modelDigest:model.modelDigest},grant,instruction,templateDigest:snapshot.digest,signal:job.controller.signal,onFinalizing:()=>{job.acceptingContext=false;},onContextUsed:(version,taskId)=>{job.contextVersionUsed=version;if(version)this.deps.ui.info(`Context v${version} was included in the completed model request for ${taskId}.`);this.deps.changed();},redact:this.deps.redact,onRevision:showEachDiff?view=>this.deps.openPatch(view.revision.id):undefined,onProgress:(stage,taskId)=>{job.stage=stage;job.taskId=taskId;this.deps.changed();}}).then(async proof=>{
   job.proof=proof;job.stage=`Agent ${proof.state}: ${proof.reason}`;
   await this.saveProof(proof);if(proof.state==='verified'&&!showEachDiff){c.assertCurrent();await this.deps.openPatch(proof.revision!.revision.id);}
   if(!this.disposed){if(proof.state==='verified')this.deps.ui.info(job.stage);else this.deps.ui.warn(job.stage);}
  }).catch(error=>{job.stage=`Agent evidence failure: ${this.deps.redact(error instanceof Error?error.message:'Unknown failure')}`;if(!this.disposed)this.deps.ui.warn(job.stage);}).finally(()=>{job.finished=true;this.deps.changed();});
  this.deps.ui.info('Agent is running in the background. Open Agents to check status, wait, cancel, inspect proof or review its final diff.');
 }
 private async together():Promise<void>{
  const c=await this.deps.context();c.assertCurrent();if(c.session.mode!=='ORCHESTRATOR')throw Error('Switch to ORCHESTRATOR for multiple background agents.');
  const available=await this.templates.list(),selected:TemplateSnapshot[]=[];
  for(let n=0;n<6;n++){
   const choice=await this.deps.ui.pick([{label:selected.length?'Done selecting agents':'Cancel',value:null},...available.filter(t=>!selected.some(s=>s.template.id===t.template.id)).map(t=>({label:t.template.name,description:t.template.role,value:t}))],{title:'Choose cooperating agents',placeHolder:'Up to six templates. Existing scheduler enforces scopes, dependencies, budgets and concurrency.'});c.assertCurrent();if(!choice)break;selected.push(choice);
  }
  if(!selected.length)return;
  if(selected.some(s=>!s.template.tools.includes('project_context')||s.template.role==='writer'&&!s.template.tools.includes('propose_edits')||s.template.role==='judge'&&!s.template.tools.includes('review')))throw Error('Selected template tools do not permit its role.');
  if(selected.filter(s=>s.template.role==='judge').length>1)throw Error('Choose at most one independent judge template.');
  const instruction=await this.deps.ui.input({title:'Shared multi-agent task',prompt:'Describe the shared task; next review scopes, assigned models and total cost.'});c.assertCurrent();if(!instruction)return;
  const scope=await this.deps.chooseFiles();c.assertCurrent();if(!scope?.length)return;
  await this.deps.collaborate({instruction,scope,templates:selected.map(s=>({id:s.template.id,role:s.template.role,instruction:templateInstruction(s,instruction)}))});
 }
 private async proofDirectory():Promise<string>{
  const root=join(this.deps.storage,'agent-proofs');await mkdir(root,{recursive:true,mode:0o700});const stat=await lstat(root);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Proof folder must be a real directory.');
  if((await readdir(root)).length>=128)throw Error('Proof archive limit reached. Back up existing proof files before starting more tasks.');
  return root;
 }
 private async saveProof(proof:AgentProof):Promise<void>{
  const root=await this.proofDirectory();
  const text=this.deps.redact(JSON.stringify(proof,null,2)+'\n');if(Buffer.byteLength(text)>128*1024)throw Error('Proof exceeds the immutable evidence limit. Inspect the retained runtime records.');
  const file=await open(join(root,proof.grantId+'.json'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await file.writeFile(text);await file.sync();}finally{await file.close();}
 }
 private async showProof():Promise<void>{
  let text:string,key:string;
  if(this.job?.proof){text=this.deps.redact(JSON.stringify(this.job.proof,null,2));key=this.job.proof.grantId;}
  else{
   const root=join(this.deps.storage,'agent-proofs');let names:string[];try{names=(await readdir(root)).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).sort();}catch{this.deps.ui.info('No completed saved proof. Running/interrupted tasks remain in the existing workflow history.');return;}
   if(names.length>128)throw Error('Proof archive exceeds its read limit.');const name=await this.deps.ui.pick(names.map(n=>({label:n,value:n})),{title:'Saved execution proof',placeHolder:'Read-only metadata; opening proof never resumes or applies a task.'});if(!name)return;
   const path=join(root,name),stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024)throw Error('Invalid saved proof file.');text=this.deps.redact(await readPrivateText(path,128*1024));key=name;
  }
  if(this.documents.size>=16)this.documents.delete(this.documents.keys().next().value!);const uri=vscode.Uri.from({scheme:SCHEME,path:`/${key}/proof.json`});this.documents.set(uri.toString(),text);await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:false});
 }
 dispose():void{this.disposed=true;this.job?.controller.abort();this.provider.dispose();this.documents.clear();}
}
