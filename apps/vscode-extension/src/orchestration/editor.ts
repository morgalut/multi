import { readableValue } from "../readable-text.js";
import {estimateTask} from '../task-estimate.js';
import { listModelConnections, listModelCatalog } from "../model-catalog.js";
import {stageModelChoices,assignTaskModels} from "../model-stages.js";
import type {ModelRef} from "@agent-studio/contracts";
/** Native task dashboard; model workers propose bounded text and never own editor/filesystem ports. */
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalJson, OrchestratorRuntimeMethods, type OrchestratorRun, type OrchestratorTaskResult, type ReviewerRecord,type AgentAllocation } from "@agent-studio/contracts";
import type { ClientResult } from "../rpc-client.js";
import type { WorkflowContext } from "../workflow/editor.js";
import type { ModelUi } from "../model-commands.js";
import { editorStateDigest } from "../comments/controls.js";
import { confirmWorkflowAction } from "../workflow/controls.js";
import { assertOrchestrationApproval, formatOrchestrationCost, formatOrchestrationLedger, promptOrchestrationConfig, requireOrchestrator } from "./controls.js";
const SCHEME = "agentstudio-orchestration";
const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const Config = OrchestratorRuntimeMethods["orchestrator.create"].params.omit({ sessionId: true, expectedModelDigests: true });
export const ORCHESTRATION_COMMANDS = {
  autonomous: "agentStudio.orchestrator.autonomous",
  create: "agentStudio.orchestrator.create", inspect: "agentStudio.orchestrator.inspect", approvePlan: "agentStudio.orchestrator.approvePlan",
  start: "agentStudio.orchestrator.start", pause: "agentStudio.orchestrator.pause", resume: "agentStudio.orchestrator.resume", cancel: "agentStudio.orchestrator.cancel",
  status: "agentStudio.orchestrator.status", approveEdits: "agentStudio.orchestrator.approveEdits", integrate: "agentStudio.orchestrator.integrate",
  reviewPatch: "agentStudio.orchestrator.reviewPatch", reviewerGate: "agentStudio.orchestrator.reviewerGate", selectRun: "agentStudio.orchestrator.selectRun",
} as const;
type Row = { readonly kind: "run" | "task" | "budget" | "gate"; readonly label: string; readonly detail: string; readonly task?: OrchestratorTaskResult };
function sampleConfig(selected?:ModelRef,dataPolicy:"local_only"|"cloud_allowed"="local_only"): string {
  const connectionId = "fa4e0000-0000-4000-8000-000000000001";
  const task = (id: string, path: string, modelId: string) => ({ id, role: "writer", dependsOn: [], readPaths: [path], writePaths: [path], instruction: `Propose a bounded correction to ${path}.`, priority: 0, maxOutputTokens: 2048, maxContextBytes: 16384, models: [selected??{ connectionId, modelId }] });
  return JSON.stringify({ instruction: "Propose independent scoped corrections, then independently judge the integrated result.", scope: ["src/a.ts", "src/b.ts"], tasks: [task("writer_a", "src/a.ts", "fake-orchestrator-a"), task("writer_b", "src/b.ts", "fake-orchestrator-b"), { id: "judge", role: "judge", dependsOn: ["writer_a", "writer_b"], readPaths: ["src/a.ts", "src/b.ts"], writePaths: [], instruction: "Judge the merged changes against the declared instructions; return an independent verdict.", priority: 0, maxOutputTokens: 2048, maxContextBytes: 32768, models: [selected??{ connectionId, modelId: "fake-orchestrator-judge" }] }], policy: { maxConcurrency: 2, maxPerProvider: 2, maxPerResource: 2, maxCalls: 6, maxTokens: 200000, maxCostMicroUsd: 600000, unknownCost: "reserve", unknownCostReserveMicroUsd: 100000, timeoutMs: 30000, maxAttempts: 1, dataPolicy } }, null, 2);
}
export function collaborationConfig(selected?:ModelRef, dataPolicy:"local_only"|"cloud_allowed"="local_only", seed?:{instruction:string;scope:string[];allocation?:AgentAllocation;maxAgents?:number;templates?:{id:string;role:"reader"|"writer"|"judge";instruction:string}[]}):string {
  const config=JSON.parse(sampleConfig(selected,dataPolicy));
  const scope=seed?.scope.length?seed.scope:["src/example.ts"];
  const task=(id:string,role:string,dependsOn:string[],instruction:string)=>({id,role,dependsOn,readPaths:scope,writePaths:role==="writer"?scope:[],instruction,priority:0,maxOutputTokens:4096,maxContextBytes:16384,models:[selected??{connectionId:"fa4e0000-0000-4000-8000-000000000001",modelId:"configure-real-model"}]});
  config.instruction=seed?.instruction??"Solve one shared coding task using two model analyses, one implementation and an independent judge. Replace this instruction and file scope before capture.";
  config.scope=scope;
  config.tasks=[task("analysis_a","reader",[],"Analyze the shared task and propose an implementation approach; do not emit edits."),task("analysis_b","reader",[],"Independently analyze the same task, risks and tests; do not emit edits."),task("implementation","writer",["analysis_a","analysis_b"],"Implement the shared task using the two analyses; return scoped proposed edits."),task("judge","judge",["implementation"],"Judge the merged implementation against the shared task and both analyses; return accept or reject.")];
  if(seed?.templates?.length){
    if(seed.templates.length>6||seed.templates.filter(t=>t.role==='judge').length>1)throw Error('Choose up to six templates and one judge.');
    config.tasks=seed.templates.map(t=>task('agent_'+t.id.slice(0,16)+'_'+digest(t.id).slice(0,8),t.role,[],t.instruction));
    if(!config.tasks.some((t:{role:string})=>t.role==='writer'))config.tasks.push(task('implementation','writer',[],config.instruction));
    if(!config.tasks.some((t:{role:string})=>t.role==='judge'))config.tasks.push(task('judge','judge',[],'Independently inspect the merged candidate against the user task; do not claim execution evidence from a model verdict.'));
    const readers=config.tasks.filter((t:{role:string})=>t.role==='reader').map((t:{id:string})=>t.id),writers=config.tasks.filter((t:{role:string})=>t.role==='writer').map((t:{id:string})=>t.id);
    for(const t of config.tasks)t.dependsOn=t.role==='writer'?readers:t.role==='judge'?writers:[];
  }
  if(seed?.allocation){config.tasks=seed.allocation.agents.map(t=>({...task(t.id,t.role,t.dependsOn,t.instruction),readPaths:t.readPaths,writePaths:t.writePaths}));}
  config.policy.maxCalls=config.tasks.length;config.policy.maxPerResource=1;
  if(seed?.allocation){config.policy.maxAttempts=3;config.policy.maxCalls=config.tasks.length*3;config.policy.timeoutMs=120000;config.policy.maxTokens=Math.min(2000000,config.tasks.reduce((sum:number,t:{maxContextBytes:number;maxOutputTokens:number})=>sum+t.maxContextBytes+t.maxOutputTokens,0)*3);config.policy.maxCostMicroUsd=Math.max(config.policy.maxCostMicroUsd,config.policy.maxCalls*config.policy.unknownCostReserveMicroUsd);}
  return JSON.stringify(config,null,2);
}
export class OrchestrationEditor implements vscode.TreeDataProvider<Row>, vscode.Disposable {
  private current: OrchestratorRun | undefined;
  private busy = false;
  private readonly documents = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<Row | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly provider: vscode.Disposable;
  constructor(private readonly context: () => WorkflowContext, private readonly ui: ModelUi, private readonly openPatch: (revisionId: string) => Promise<void>) {
    this.provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => { const content = this.documents.get(uri.toString()); if (content === undefined) throw new Error("Open this retained orchestration snapshot again."); return content; } });
  }
  async planAgents(instructionSeed?:string,scopeSeed?:string[]):Promise<void>{
    if(this.processing)throw Error('Finish or pause active orchestration before planning more agents.');
    const c=this.checkedContext();requireOrchestrator(c.session);const model=await c.request('workflow.model',{sessionId:c.session.id});c.assertCurrent();
    const instruction=instructionSeed??await this.ui.input({title:'Plan agents for a task',prompt:'Describe the task. The selected planning model will recommend a bounded team, not an unlimited number of agents.',validate:v=>v.trim().length>0&&v.length<=4096?undefined:'Enter 1–4096 characters.'});c.assertCurrent();if(!instruction)return;
    const scopeText=scopeSeed?JSON.stringify(scopeSeed):await this.ui.input({title:'Agent task file scope',prompt:'Portable project-relative files as a JSON array (1–8). No source bodies are sent to the planner before capture.',validate:value=>{try{const v=Config.shape.scope.parse(JSON.parse(value));return v.length?undefined:'Choose files.';}catch{return 'Enter 1–8 safe scoped project filenames.';}}});c.assertCurrent();if(!scopeText)return;const scope=Config.shape.scope.parse(JSON.parse(scopeText));
    const maxAgents=await this.ui.pick([2,4,8,12].map(value=>({label:`At most ${value} task agents`,value})),{title:'Agent count limit',placeHolder:'The model proposes the smallest sufficient team within this limit; the judge is included.'});c.assertCurrent();if(!maxAgents)return;
    const connections=await listModelConnections(c),catalog=await listModelCatalog(c);c.assertCurrent();
    const estimate=estimateTask([{id:'agent allocation',models:[model.model],maxOutputTokens:4096,maxContextBytes:32768}],connections,catalog,1,false);if(estimate.limited)throw Error(estimate.text);
    if(!await this.ui.confirm('Ask the planning model to allocate agents?',`${estimate.text}\n\nInstruction: ${JSON.stringify(instruction)}\nScope names: ${JSON.stringify(scope)}\nMaximum ${maxAgents} agents. One bounded planning call receives this instruction, filenames and the saved PLAN context if present. It cannot start workers, commands, downloads or file changes. Review the proposed roles, file scopes, models and full worker cost afterward.`,'Plan agents'))return;c.assertCurrent();
    const allocation=await c.request('orchestrator.suggest',{sessionId:c.session.id,expectedModelDigest:model.modelDigest,instruction,scope,maxAgents});c.assertCurrent();
    this.ui.info(`Planner proposed ${allocation.agents.length} agents (limit ${maxAgents}): ${allocation.summary}`);
    await this.run('create',true,false,{instruction,scope,allocation,maxAgents});
  }
  async clearFinished():Promise<void>{
    if(this.busy||this.current&&['running','paused','approved','proposed'].includes(this.current.state))throw Error('Complete or cancel this task graph before clearing its agents.');
    this.current=undefined;this.changed.fire(undefined);
  }
  get processing():boolean{return this.busy||this.current?.state==='running';}
  state(): { run: OrchestratorRun | null } { return { run: this.current ?? null }; }
  contextChanged(): void {
    try { const c = this.context(); if (this.current && (this.current.plan.sessionId !== c.session.id || this.current.plan.workspaceId !== c.session.workspaceId)) { this.current = undefined; this.changed.fire(undefined); } }
    catch { this.current = undefined; this.changed.fire(undefined); }
  }
  getChildren(row?: Row): Row[] {
    const run = this.current; if (!run) return [];
    if (!row) return [{ kind: "run", label: `${run.plan.instruction.slice(0, 80)}`, detail: `${run.state}; ${run.plan.id}` }];
    if (row.kind !== "run") return [];
    return [...run.tasks.map(task => ({ kind: "task" as const, label: task.id, detail: `${task.state}; ${task.routingReason}`, task })), { kind: "budget", label: "Reservations and usage", detail: formatOrchestrationLedger(run.ledger, run.plan.policy.maxCalls) }, { kind: "gate", label: "Review and source application", detail: `Patch ${run.patchRevisionId ?? "not captured"}; standalone review ${run.reviewerReviewId ?? "required after integration"}. Judge verdict does not approve source application.` }];
  }
  getTreeItem(row: Row): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label, row.kind === "run" ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    item.id = `${this.current?.plan.id ?? "none"}:${row.kind}:${row.task?.id ?? ""}`;
    if (row.kind === "task") item.description = `${row.task!.state} · ${this.current?.plan.tasks.find(t => t.id === row.task!.id)?.role ?? ""}`;
    else if (row.kind === "run" && this.current) item.description = this.current.state;
    const spec = row.task ? this.current?.plan.tasks.find(t => t.id === row.task!.id) : undefined;
    const selected = spec?.models.find(model => model.modelDigest === row.task?.modelDigest);
    item.tooltip = row.task ? `${row.detail}\nRole: ${spec?.role ?? "unknown"}; model: ${selected?.model.modelId ?? "not dispatched"}; provider: ${selected?.model.providerKind ?? "unknown"}; resource: ${selected?.resourceKey ?? "not selected"}\nAttempts: ${row.task.attempts}; verdict: ${row.task.verdict ?? "none"}; billed cost: ${formatOrchestrationCost(row.task.usage?.costMicroUsd ?? null)}` : row.detail;
    item.iconPath = new vscode.ThemeIcon(row.task?.state === "succeeded" ? "pass" : row.task?.state === "failed" ? "error" : row.kind === "gate" ? "shield" : "list-tree");
    item.command = { command: ORCHESTRATION_COMMANDS.inspect, title: "Inspect immutable orchestration evidence" };
    return item;
  }
  private checkedContext(): WorkflowContext {
    const c = this.context(); c.assertCurrent();
    return { ...c, editorDigest: () => {
      c.assertCurrent();
      return editorStateDigest(vscode.workspace.textDocuments.filter(d => d.isUntitled ? d.isDirty : d.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === c.workspaceRoot).map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
    } };
  }
  private adopt(run: OrchestratorRun): OrchestratorRun { this.current = run; this.changed.fire(undefined); return run; }
  async run(name: keyof typeof ORCHESTRATION_COMMANDS,guidedModels=false,collaborate=false,seed?:{instruction:string;scope:string[];allocation?:AgentAllocation;maxAgents?:number;templates?:{id:string;role:"reader"|"writer"|"judge";instruction:string}[]}): Promise<void> {
    if (["pause", "cancel", "status"].includes(name)) { await this.control(name as "pause" | "cancel" | "status"); return; }
    if (this.busy) throw new Error("Another orchestration action is in progress. Pause, cancel or inspect its status.");
    this.busy = true;
    try {
      if (name === "create") await this.create(guidedModels,collaborate,seed);
      else if (name === "selectRun") { this.current = undefined; await this.refresh(); }
      else if (name === "inspect") await this.inspect();
      else if (name === "autonomous" || name === "approvePlan" || name === "approveEdits") await this.approve(name === "approveEdits" ? "edits" : "plan",name === "autonomous");
      else if (name === "start" || name === "resume") await this.start(name);
      else if (name === "integrate") await this.integrate();
      else if (name === "reviewerGate") await this.reviewerGate();
      else { const run = await this.choose(); if (!run?.patchRevisionId) throw new Error("Integrate an approved merged batch before opening its patch."); await this.openPatch(run.patchRevisionId); }
    } finally { this.busy = false; }
  }
  private async choose(c = this.checkedContext()): Promise<OrchestratorRun | undefined> {
    let id = this.current?.plan.sessionId === c.session.id ? this.current.plan.id : undefined;
    if (!id) {
      let afterId: string | null = null; const seen = new Set<string>();
      for (let page = 0; page < 128; page++) {
        const result: ClientResult<"orchestrator.list"> = await c.request("orchestrator.list", { sessionId: c.session.id, afterId, limit: 16 }); c.assertCurrent();
        const items = result.items.map(r => ({ label: r.id, description: `${r.state}; ${r.completedTasks}/${r.taskCount} succeeded`, value: r.id }));
        if (result.nextCursor) items.push({ label: "Next page", description: "Older retained runs", value: "next" });
        const selected = await this.ui.pick(items, { title: "Orchestration history", placeHolder: "Select retained state; inspection never replays a run." }); c.assertCurrent();
        if (selected === undefined) return undefined;
        if (selected !== "next") { id = selected; break; }
        if (!result.nextCursor || seen.has(result.nextCursor)) throw new Error("Orchestration history cursor did not advance.");
        seen.add(result.nextCursor); afterId = result.nextCursor;
      }
    }
    if (!id) return undefined;
    const run = await c.request("orchestrator.get", { sessionId: c.session.id, runId: id }); c.assertCurrent(); return this.adopt(run);
  }
  async refresh(): Promise<void> { await this.choose(); }
  private async create(guidedModels=false,collaborate=false,seed?:{instruction:string;scope:string[];allocation?:AgentAllocation;maxAgents?:number;templates?:{id:string;role:"reader"|"writer"|"judge";instruction:string}[]}): Promise<void> {
    const c = this.checkedContext(); requireOrchestrator(c.session);
    const connections=await listModelConnections(c),available=await listModelCatalog(c);c.assertCurrent();
    const first=stageModelChoices("coding",available,connections)[0]?.value;
    if(!first&&(guidedModels||!connections.some(c=>c.kind==="fake")))throw new Error("Configure real models in Model Settings before assigning task stages.");
    await promptOrchestrationConfig(c, () => this.ui.input({ title: "Configure bounded orchestration", prompt: "Review JSON task scopes, dependencies, explicit configured model references and budgets. Together runs proposal workers; configured processes run only through separately approved writer verification grants. No source writes.", value: collaborate||seed?.templates?.length||seed?.allocation ? collaborationConfig(first?.model,first?.connection.dataPolicy??"local_only",seed) : sampleConfig(first?.model,first?.connection.dataPolicy??"local_only"), validate: value => { try { Config.parse(JSON.parse(value)); return undefined; } catch { return "Enter a valid bounded orchestration configuration; inspect task scopes, model references and limits."; } } }), async (value, pinned) => {
      const config = Config.parse(JSON.parse(value));
      if(seed?.maxAgents&&config.tasks.length>seed.maxAgents)throw Error('The edited task graph exceeds the agent-count limit. Reduce it or start a new plan with a higher limit.');
      if(guidedModels&&!await assignTaskModels(config.tasks,available,connections,this.ui,pinned.assertCurrent))return undefined;
      if(collaborate){const readers=config.tasks.filter(task=>task.role==="reader");if(readers.length<2||new Set(readers.map(task=>`${task.models[0]?.connectionId}:${task.models[0]?.modelId}`)).size<2)throw new Error("Choose at least two distinct analysis models for collaboration on the same task.");}
      const preview=estimateTask(config.tasks,connections,available,config.policy.maxCalls,true);
      const cloud=config.tasks.flatMap(task=>task.models).some(model=>connections.find(c=>c.id===model.connectionId)?.dataPolicy==='cloud_allowed');
      if(cloud&&config.policy.dataPolicy==='local_only'){
        if(!await this.ui.confirm('Allow scoped context to the selected cloud models?',`${preview.text}\n\nOnly the reviewed task scope will be captured. Selected cloud connections: ${config.tasks.flatMap(t=>t.models).map(m=>connections.find(c=>c.id===m.connectionId)).filter(c=>c?.dataPolicy==='cloud_allowed').map(c=>`${c!.label} (${c!.allowedHosts.join(', ')})`).join('; ')}. No cloud dispatch occurs before exact plan approval.`,'Allow scoped cloud context'))return;
        pinned.assertCurrent();config.policy.dataPolicy='cloud_allowed';
      }
      const models = config.tasks.flatMap(task => task.models);
      const targets = await pinned.request("orchestrator.models", { sessionId: pinned.session.id, models }); pinned.assertCurrent();
      if (targets.length !== models.length) throw new Error("Configured model target count changed.");
      const estimate=estimateTask(config.tasks,connections,available,config.policy.maxCalls,true);
      if(estimate.limited)throw Error(`Reduce the task scopes/output budgets or choose models with sufficient limits before capture.\n${estimate.text}`);
      if(estimate.costMicroUsd!==null&&estimate.costMicroUsd>config.policy.maxCostMicroUsd)throw Error('The estimated worker cost exceeds the reviewed run budget. Reduce the work or explicitly revise the budget before capture.');
      const detail = `Pre-dispatch model/cost estimate:\n${estimate.text}\n\nConfiguration:\n${JSON.stringify(config, null, 2)}\n\nResolved model/egress identities:\n${targets.map((t, i) => `${i + 1}: ${t.model.connectionId}/${t.model.modelId}; ${t.model.providerKind}; billing ${t.model.billing}; egress ${t.model.dataPolicy}; digest ${t.modelDigest}; resource ${t.resourceKey}`).join("\n")}\n\nCapture immutable scoped source and propose this plan. Exact plan execution, merged edits and original application each require separate approval.`;
      const result = await confirmWorkflowAction(pinned, detail, text => this.ui.confirm("Capture this scoped orchestration plan?", text, "Capture Plan"), () => pinned.request("orchestrator.create", { sessionId: pinned.session.id, ...config, expectedModelDigests: targets.map(t => t.modelDigest) }));
      if (result) { this.adopt(result); this.ui.info("Orchestration proposed. Inspect and approve its exact plan before starting."); }
    });
  }
  private async inspect(): Promise<void> {
    const run = await this.choose(); if (!run) return;
    const text = `Orchestration immutable snapshot\n${JSON.stringify(run, null, 2)}\n\nWorkers have no tools. Static/model evidence does not prove project correctness. Judge acceptance is not human approval. Unknown usage retains reserved budgets. Original source application remains a separate native gate.`;
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${run.plan.id}/${digest(run)}` });
    if (this.documents.size >= 128 && !this.documents.has(uri.toString())) throw new Error("Orchestration preview limit reached. Restart to release retained previews.");
    this.documents.set(uri.toString(), text); const document = await vscode.workspace.openTextDocument(uri); await vscode.window.showTextDocument(document, { preview: false });
  }
  private async approve(phase: "plan" | "edits", autonomous=false): Promise<void> {
    const c = this.checkedContext(); requireOrchestrator(c.session); const run = await this.choose(c); if (!run) return;
    const editors=c.editorDigest();
    const assessed = await c.request("orchestrator.assess", { sessionId: c.session.id, runId: run.plan.id, phase }); c.assertCurrent();
    assertOrchestrationApproval(c.session, run, assessed.request, assessed.requestDigest, phase);
    if (phase === "edits" && (digest(run.edits) !== run.editsDigest || canonicalJson(assessed.run) !== canonicalJson(run))) throw new Error("Merged edits or retained evidence changed. Inspect the current run again.");
    const autonomy=autonomous?`Autonomous approved-plan execution is enabled for THIS run only. Approval also starts its scheduled workers automatically. They continue through the approved dependencies and bounded retries, within the displayed call/token/cost/time limits. No extra tasks, tools, commands or cloud fallback are authorized. Stop at failure, cancellation, limit, or the merged-edit approval gate. A judge verdict is not proof of successful execution. Original Apply remains separate.\n\n`:"";
    const detail = `${autonomy}${phase === "plan" ? "Exact immutable plan" : "Exact merged scratch edits"}:\n${readableValue(phase === "plan" ? run.plan : { planDigest: run.planDigest, editsDigest: run.editsDigest, edits: run.edits, tasks: run.tasks, ledger: run.ledger })}\n\nRequest digest: ${assessed.requestDigest}\nExpires: ${new Date(assessed.request.expiresAt).toISOString()}\n\nApproval is manual even in Auto. Original source application remains a separate exact native approval.`;
    const result = await confirmWorkflowAction(c, detail, text => this.ui.confirm(phase === "plan" ? "Approve exact orchestration plan?" : "Approve exact merged scratch batch?", text, phase === "plan" ? "Approve Plan" : "Approve Merged Edits"), () => c.request("orchestrator.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" }), async () => { const denied = await c.request("orchestrator.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "deny" }); c.assertCurrent(); this.adopt(denied.run); });
    if (result) {
      this.adopt(result.run);
      if (!result.accepted) { this.ui.warn("Orchestration approval was not accepted. Inspect the retained run state before another action."); return; }
      if(autonomous){
        c.assertCurrent();
        if(result.run.plan.id!==run.plan.id||result.run.planDigest!==run.planDigest||result.run.state!=="approved"||c.editorDigest()!==editors)throw Error("Approved run or source editors changed; autonomous start refused. Inspect retained status.");
        await this.startRun(c,result.run);return;
      }
      this.ui.info(phase === "plan" ? "Exact plan approved; start explicitly." : "Merged scratch batch approved; integrate explicitly.");
    }
  }
  private async wait(c: WorkflowContext, run: OrchestratorRun): Promise<OrchestratorRun> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Agent Studio orchestration", cancellable: true }, async (_progress, cancellation) => {
      const deadline = Date.now() + run.plan.policy.timeoutMs + 10000;
      while (run.state === "running") {
        c.assertCurrent();
        if (cancellation.isCancellationRequested) return this.adopt(await c.request("orchestrator.cancel", { sessionId: c.session.id, runId: run.plan.id, planDigest: run.planDigest }));
        if (Date.now() > deadline) throw new Error("Orchestration response timed out. Inspect retained status before another action.");
        await delay(100); run = await c.request("orchestrator.get", { sessionId: c.session.id, runId: run.plan.id }); c.assertCurrent(); this.adopt(run);
      }
      return run;
    });
  }
  private async start(method: "start" | "resume"): Promise<void> {
    const c = this.checkedContext(); requireOrchestrator(c.session); const run = await this.choose(c); if (!run) return; c.editorDigest();
    await this.startRun(c,run,method);
  }
  private async startRun(c:WorkflowContext,run:OrchestratorRun,method:"start"|"resume"="start"):Promise<void>{
    c.assertCurrent();
    const next = await c.request(`orchestrator.${method}`, { sessionId: c.session.id, runId: run.plan.id, planDigest: run.planDigest }); c.assertCurrent();
    const finished = this.adopt(await this.wait(c, next));
    const message=`Orchestration ${finished.state}. ${finished.tasks.filter(t=>t.state==='succeeded').length}/${finished.plan.tasks.length} scheduled tasks succeeded; ${finished.ledger.calls}/${finished.plan.policy.maxCalls} calls. Project execution is not proven: workers have no command tools. Inspect retained task timestamps, model identities, reservations and judge evidence in Tasks → Multi-model: inspect. ${finished.state==='waiting_approval'?'Waiting for exact merged-edit approval; integration, revision-bound tests, standalone review and original Apply remain separate.':finished.error?`${finished.error.code}: ${finished.error.message}`:'No further work was dispatched.'}`;
    if(['failed','cancelled','interrupted'].includes(finished.state))this.ui.warn(message);else this.ui.info(message);
  }
  private async control(method: "pause" | "cancel" | "status"): Promise<void> {
    const c = this.checkedContext(); const run = await this.choose(c); if (!run) return;
    if (method === "status") { this.ui.info(`Orchestration ${run.plan.id}: ${run.state}${run.error ? `; ${run.error.code}: ${run.error.message}` : ""}`); return; }
    const result = await c.request(`orchestrator.${method}`, { sessionId: c.session.id, runId: run.plan.id, planDigest: run.planDigest }); c.assertCurrent(); this.adopt(result); this.ui.info(`Orchestration ${result.state}; inspect tasks to see what actually terminated.`);
  }
  private async integrate(): Promise<void> {
    const c = this.checkedContext(); requireOrchestrator(c.session); const run = await this.choose(c); if (!run?.editsDigest) throw new Error("Complete and approve a merged batch before integration.");
    const result = await confirmWorkflowAction(c, `Run ${run.plan.id}\nPlan ${run.planDigest}\nMerged edits ${run.editsDigest}\n\nMaterialize only the approved batch into the existing private native scratch and capture an immutable patch. No original source application. A standalone reviewer gate and revision-bound verification remain required.`, text => this.ui.confirm("Integrate approved scratch edits?", text, "Integrate Scratch"), () => c.request("orchestrator.integrate", { sessionId: c.session.id, runId: run.plan.id, planDigest: run.planDigest, editsDigest: run.editsDigest! }));
    if (result) { this.adopt(result); this.ui.info("Merged patch captured. Switch explicitly to REVIEWER and run the orchestration reviewer gate before source approval."); }
  }
  private async reviewerGate(): Promise<void> {
    const c = this.checkedContext(); if (c.session.mode !== "REVIEWER" || c.session.status !== "active") throw new Error("Switch explicitly to active REVIEWER mode before running the orchestration reviewer gate.");
    const run = await this.choose(c); if (!run?.patchRevisionId) throw new Error("This run has no immutable merged patch to review.");
    const model = await c.request("reviewer.model", { sessionId: c.session.id }); c.assertCurrent();
    const started = await confirmWorkflowAction(c, `Run ${run.plan.id}\nPatch ${run.patchRevisionId}\nPaths ${JSON.stringify(run.plan.scope)}\nReviewer model identity ${model.modelDigest}\n\nRun the accepted standalone deterministic read-only reviewer on both immutable patch sides, then attach the completed review as gate evidence. No model findings, memory promotion or source writes.`, text => this.ui.confirm("Review merged orchestration patch?", text, "Run Read-only Review"), () => c.request("reviewer.start", { sessionId: c.session.id, expectedModelDigest: model.modelDigest, scope: { kind: "patch", paths: run.plan.scope, patchRevisionId: run.patchRevisionId, selection: null }, includeModel: false, budget: { maxContextBytes: 32768, maxOutputTokens: 4096, timeoutMs: 30000 }, parentReviewId: null }));
    if (!started) return;
    let review: ReviewerRecord = started; const deadline = Date.now() + 40000;
    while (review.state === "running") { c.assertCurrent(); if (Date.now() > deadline) throw new Error("Standalone review is still pending; inspect its retained state before attaching another review."); await delay(100); review = await c.request("reviewer.get", { sessionId: c.session.id, reviewId: review.id }); }
    c.assertCurrent(); if (review.state !== "completed") throw new Error(`Standalone review ${review.state}; no gate was attached.`);
    const attached = await c.request("orchestrator.reviewerGate", { sessionId: c.session.id, runId: run.plan.id, reviewId: review.id }); c.assertCurrent(); this.adopt(attached);
    this.ui.info("Completed standalone review attached. Inspect its findings and exact native verification before any original-source approval.");
  }
  dispose(): void { this.provider.dispose(); this.changed.dispose(); }
}
