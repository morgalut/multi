import {changeProject} from './project-selection.js';
import {UserNotice} from './user-notice.js';
import { notify } from "./popup.js";
import {estimateTask} from './task-estimate.js';
import {readSessionPlan} from './plan-document.js';
import {join} from 'node:path';
import {writeFile,readFile,stat} from 'node:fs/promises';
import {SharedModels,SHARED_CONNECTION_PREFIX,refreshStableSettings} from './shared-models.js';
import {CREDENTIAL_PREFIX} from './credentials.js';
import { listModelConnections, listModelCatalog } from "./model-catalog.js";
import type { HarnessContext } from "./harness-controls.js";
/**
 * Extension-host composition root: runtime worker lifecycle, session controller and UI state.
 * Fails closed: if the worker cannot be started or the handshake fails, every feature is disabled and
 * the user is offered "Restart Runtime" / "Show Logs".
 */
import * as vscode from "vscode";
import { mkdir } from "node:fs/promises";
import { release } from "node:os";
import { randomUUID } from "node:crypto";
import {
  MCP_PROTOCOL_VERSION,
  ORCHESTRATOR_PROTOCOL_VERSION,
  CONTEXT_PROTOCOL_VERSION,
  HARNESS_PROTOCOL_VERSION,
  PATCH_PROTOCOL_VERSION,
  WORKFLOW_PROTOCOL_VERSION,
  REVIEWER_PROTOCOL_VERSION,
  canonicalJson,
  MODEL_PROTOCOL_VERSION,
  NativeSafetyConfig,
  SAFETY_PROTOCOL_VERSION,
  type Event,
  type ExecutionPolicy,
  type Mode,
  type ModelBinding,
  type ModelConnection,
  type ModelInfo,
  type ModelRef,
  type Session,
} from "@agent-studio/contracts";
import { McpControls, McpSecrets } from "./mcp-controls.js";
import type { PatchContext } from "./comments/controls.js";
import type { WorkflowContext } from "./workflow/editor.js";
import { CredentialVault, type ProvideOutcome } from "./credentials.js";
import { bindingLabel, type ModelFlowDeps, type ModelUi } from "./model-commands.js";
import { RpcRequestError } from "./rpc-client.js";
import { requireCommandSession, runIsolatedCommand, type SafetyCommandUi } from "./safety-command.js";
import { SessionController,SessionReplayBudgetError } from "./session-controller.js";
import {HISTORY_REPLAY_RECOVERY_MESSAGE} from "./webview/messages.js";
import { ensureSessionDir, sessionDbPath, workspaceKey } from "./storage.js";
import { describeWorkerExit, launchWorker, type WorkerConnection } from "./worker-launcher.js";
import type { RuntimeStatus, ViewState } from "./webview/messages.js";

export const MODEL_LABEL = "Configure a real API or local model using ⚙";
export const EXTENSION_BUILD = "0.1.21";

export { StructuredLog, type LineSink, type LogLevel } from "./structured-log.js";
import { StructuredLog } from "./structured-log.js";

export class AgentStudio implements vscode.Disposable {
  projectFailureHandler:((message:string)=>Promise<void>)|undefined;

  private status: RuntimeStatus = "stopped";
  private message: string | undefined;
  private connection: WorkerConnection | undefined;
  private controller: SessionController | undefined;
  private safetyConfig: NativeSafetyConfig | undefined;
  private isolatedCommandActive = false;
  private processView: ViewState["process"] = null;
  private processScope: {sessionId:string;connection:WorkerConnection;workspaceRoot:string} | undefined;
  private projectAttachment: {params: import("./rpc-client.js").ClientParams<"context.chat">;context: WorkflowContext} | undefined;
  private agentViewProvider:(()=>ViewState['agent'])|undefined;
  private editViewProvider: {view():import('./webview/messages.js').EditView|null;readonly busy:boolean}|undefined;
  private generation = 0;
  private starting: Promise<void> | undefined;
  private historyRecoveryGeneration:number|undefined;
  private connectionsCache: ModelConnection[] = [];
  private modelsCache: ModelInfo[] = [];
  private lastProvide: ProvideOutcome[] = [];
  readonly vault: CredentialVault;
  private readonly sharedModels:SharedModels;
  private sharedRefresh:Promise<void>|undefined;
  private sharedRevision=0;
  private readonly savedPlans=new Set<string>();
  private readonly savingPlans=new Map<string,Promise<void>>();
  private projectWorkBusy:()=>boolean=()=>false;
  private chatBlocked:()=>string|null=()=>null;
  private readonly planDocuments=new Map<string,string>();

  readonly mcpSecrets: McpSecrets;
  private mcpControls: McpControls | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [this.changed];
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly log: StructuredLog,
  ) {
    this.sharedModels=new SharedModels(context.secrets);
    this.disposables.push(vscode.workspace.registerTextDocumentContentProvider('agentstudio-session-plan',{provideTextDocumentContent:uri=>{const content=this.planDocuments.get(uri.toString());if(content===undefined)throw Error('Open the saved plan again.');return content;}}));
    this.mcpSecrets = new McpSecrets(context.secrets, log.redactor);
    this.vault = new CredentialVault(context.secrets, log.redactor, (level, m) => log.log(level, m));
    this.disposables.push(
      context.secrets.onDidChange(event=>{
        if(event.key.startsWith(SHARED_CONNECTION_PREFIX)||event.key.startsWith(CREDENTIAL_PREFIX)){this.sharedRevision++;if(this.status==='ready')void this.refreshSharedModels().catch(()=>this.log.log('warn','Shared model settings could not refresh. Retry from Model settings.'));}
      }),
      { dispose: log.onDiagnostic(() => this.changed.fire()) },
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        if (this.status === "restricted") void this.start();
      }),
    );
  }

  get runtimeStatus(): { status: RuntimeStatus; message?: string } {
    return this.message === undefined ? { status: this.status } : { status: this.status, message: this.message };
  }

  get session(): Session | null {
    return this.controller?.session ?? null;
  }

  get events(): readonly Event[] {
    return this.controller?.events ?? [];
  }

  get workerPid(): number | undefined {
    return this.connection?.pid;
  }
  get canResumeHistory():boolean{return this.status==="failed"&&this.historyRecoveryGeneration===this.generation&&!!this.connection&&!this.connection.rpc.closed&&!!this.controller?.historyReplayCanResume;}

  get dbPath(): string {
    return sessionDbPath(this.context.globalStorageUri.fsPath, this.workspaceId);
  }

  get workspaceId(): string {
    return workspaceKey(vscode.workspace.workspaceFolders?.[0]?.uri.toString());
  }

  /** Negotiated protocol version of the running worker (undefined when not running). */
  get protocolVersion(): number | undefined {
    return this.connection?.ack.version;
  }

  get modelsSupported(): boolean {
    return this.status === "ready" && (this.connection?.ack.version ?? 0) >= MODEL_PROTOCOL_VERSION;
  }

  get binding(): ModelBinding | null {
    return this.controller?.binding ?? null;
  }

  get connections(): readonly ModelConnection[] {
    return this.connectionsCache;
  }

  get models(): readonly ModelInfo[] {
    return this.modelsCache;
  }

  /** Outcome of the last credential hand-off (ids and statuses only; never secrets). */
  get credentialOutcomes(): readonly ProvideOutcome[] {
    return this.lastProvide;
  }

  viewState(): ViewState {
    const binding = this.binding;
    const label = bindingLabel(binding, this.connectionsCache, this.modelsCache);
    const model: ViewState["model"] = binding
      ? { label, providerKind: binding.providerKind, billing: binding.billing, dataPolicy: binding.dataPolicy, fallback: binding.fallback ? binding.fallback.modelId : null }
      : null;
    const base = { runtime: this.runtimeStatus, modelLabel: binding ? label : MODEL_LABEL, model };
    const state: ViewState = this.controller && this.status === "ready" ? this.controller.viewState(base) : { ...base, session: null, transcript: [], activity: [], historyWindowed: false, activeRun: null };
    // Durable events retain sequence order even if the wall clock changes. App diagnostics follow separately.
    state.activity = [...state.activity, ...this.log.diagnostics()].slice(-140).map(row=>({...row,title:this.log.redact(row.title),detail:this.log.redact(row.detail)}));
    const folder = vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0] : undefined;
    state.process = this.processView?.sessionId === state.session?.id ? this.processView : null;
    state.project = folder?.uri.scheme === "file" ? {name:folder.name.slice(0,128),root:folder.uri.fsPath} : null;
    let attachmentValid=true;
    if(this.projectAttachment)try{this.projectAttachment.context.assertCurrent();}catch{attachmentValid=false;}
    state.contextAttachment = this.projectAttachment ? {digest:this.projectAttachment.params.expectedPackDigest,paths:this.projectAttachment.params.requiredPaths,model:this.projectAttachment.context.model?.modelId??"selected model",valid:attachmentValid} : null;
    if(binding)state.taskEstimate=this.editEstimate(binding).text;
    state.agent=this.agentViewProvider?.()??null;
    state.edit=this.editViewProvider?.view()??null;
    const reviewBusy=this.projectWorkBusy();
    state.editBusy=(this.editViewProvider?.busy??false)||reviewBusy;
    state.chatBlocked=this.chatBlocked();
    if(state.edit&&reviewBusy)state.edit={...state.edit,busy:true};
    return state;
  }

  /** Starts (or returns the in-flight start of) the runtime. Never throws; failures set status "failed". */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    if(this.canResumeHistory)return Promise.resolve(); // Only the explicit recovery action advances its cursor.
    this.starting = this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  async restart(): Promise<void> {
    if (this.starting) await this.starting;
    await this.stop("restart requested");
    await this.start();
  }

  /** Explicit read-only recovery on the retained healthy worker; never replays an action. */
  resumeHistory():Promise<void>{
    if(!this.canResumeHistory||this.starting)return Promise.reject(new RpcRequestError("closed","UNKNOWN_OUTCOME","Retained session history is not available for resume; inspect the runtime state.","events.replay"));
    const gen=this.generation,conn=this.connection!,controller=this.controller!;
    this.starting=this.doResumeHistory(gen,conn,controller).finally(()=>{this.starting=undefined;});return this.starting;
  }
  private pauseHistory(gen:number,afterSeq:number):void{
    this.historyRecoveryGeneration=gen;this.log.write("history_replay_paused",{generation:gen,afterSeq,code:"UNKNOWN_OUTCOME"});this.setStatus("failed",HISTORY_REPLAY_RECOVERY_MESSAGE);this.reportFailure(HISTORY_REPLAY_RECOVERY_MESSAGE);
  }
  private async doResumeHistory(gen:number,conn:WorkerConnection,controller:SessionController):Promise<void>{
    const guard=()=>{if(gen!==this.generation||this.connection!==conn||this.controller!==controller||conn.rpc.closed||!vscode.workspace.isTrusted)throw new RpcRequestError("closed","UNKNOWN_OUTCOME","Runtime connection or workspace changed during history resume.","events.replay");};
    this.setStatus("starting","Resuming saved session history from its retained cursor.");
    try {
      guard();await controller.replay();guard();
      if(!controller.session)throw new RpcRequestError("closed","UNKNOWN_OUTCOME","Session history is still incomplete.","events.replay");
      if(conn.ack.version>=MODEL_PROTOCOL_VERSION){await controller.refreshBinding();guard();const [connections,models]=await Promise.all([listModelConnections(conn.rpc),listModelCatalog(conn.rpc)]);guard();this.connectionsCache=connections;this.modelsCache=models;}
      this.historyRecoveryGeneration=undefined;this.log.write("history_replay_resumed",{generation:gen,outcome:"caught_up"});this.setStatus("ready",undefined);
    } catch(error) {
      if(gen!==this.generation||this.connection!==conn||this.controller!==controller)throw error;
      if(error instanceof SessionReplayBudgetError&&!conn.rpc.closed&&controller.historyReplayCanResume){this.pauseHistory(gen,error.afterSeq);return;}
      await this.stop("history resume failed");this.setStatus("failed","Session history recovery failed; inspect the logs before restarting.");throw error;
    }
  }

  async stop(reason: string): Promise<void> {
    this.projectAttachment=undefined;
    this.processScope=undefined;
    if(this.processView?.run.state==="running")this.processView={...this.processView,uncertain:true};
    this.historyRecoveryGeneration=undefined;
    this.generation++;
    const conn = this.connection;
    this.connection = undefined;
    this.safetyConfig = undefined;
    this.controller?.dispose();
    this.controller = undefined;
    this.connectionsCache = [];
    this.modelsCache = [];
    this.lastProvide = [];
    this.mcpControls = undefined;
    if (conn) {
      this.log.log("info", `stopping runtime (${reason})`);
      const exit = await conn.stop();
      this.log.write("runtime_exit", { code: exit.code, signal: exit.signal, expected: true });
    }
    this.setStatus("stopped", undefined);
  }

  // ---- operations used by commands and the webview ----

  async setMode(mode: Mode): Promise<Session> {
    return this.require().setMode(mode);
  }

  async setPolicy(policy: ExecutionPolicy): Promise<Session> {
    return this.require().setPolicy(policy);
  }

  async togglePolicy(): Promise<Session> {
    return this.require().togglePolicy();
  }

  attachProjectContext(params: import("./rpc-client.js").ClientParams<"context.chat">, context: WorkflowContext): void {
    context.assertCurrent(); this.projectAttachment = {params,context}; this.changed.fire();
  }
  get hasProjectContext():boolean{return this.projectAttachment!==undefined;}
  clearProjectContext(): void {this.projectAttachment=undefined;this.changed.fire();}
  setEditViewProvider(provider:{view():import('./webview/messages.js').EditView|null;readonly busy:boolean}):void {this.editViewProvider=provider;this.changed.fire();}
  refreshView():void {this.changed.fire();}
  private async projectSavedPlan(show=false):Promise<void>{
    const controller=this.require(),session=controller.session,connection=this.connection;
    if(!session||!connection)throw Error('Open a session first.');
    if(!show&&this.savedPlans.has(session.id))return;
    const doc=await readSessionPlan(connection.rpc,session.id);
    if(this.controller!==controller||controller.session?.id!==session.id||this.connection!==connection)return;
    if(!doc){if(show)void notify('info','Send a request in PLAN first. Its first complete response is saved as PLAN.md; later questions reuse it.');return;}
    const directory=join(this.context.globalStorageUri.fsPath,'plans',this.workspaceId,session.id);
    await mkdir(directory,{recursive:true,mode:0o700});
    const file=join(directory,`${doc.runId}.md`);
    try{await writeFile(file,doc.markdown,{encoding:'utf8',mode:0o600,flag:'wx'});}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST'||(await stat(file)).size>16*1024||await readFile(file,'utf8')!==doc.markdown)throw new Error('Saved plan projection could not be verified. The immutable session record is unchanged.',{cause:error});}
    if(!this.savedPlans.has(session.id))this.log.log('info',`Saved PLAN.md for this session (run ${doc.runId}); follow-up questions reuse its contents.`);
    this.savedPlans.add(session.id);
    if(show){const uri=vscode.Uri.from({scheme:'agentstudio-session-plan',path:`/${session.id}/${doc.runId}/PLAN.md`});if(this.planDocuments.size>=64)this.planDocuments.clear();this.planDocuments.set(uri.toString(),doc.markdown);await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:false});}
  }
  editEstimate(model:ModelBinding):ReturnType<typeof estimateTask>{return estimateTask([
    {id:'File selection (up to 2 calls)',models:[model],maxContextBytes:32768,maxOutputTokens:2048},
    {id:'Code generation',models:[model],maxContextBytes:32768,maxOutputTokens:4096},
  ],this.connectionsCache,this.modelsCache,3);}
  correctionEstimate():string{const model=this.binding;if(!model)throw Error('Select a real model before correcting comments.');return estimateTask([{id:'Correction plan',models:[model],maxContextBytes:32768,maxOutputTokens:4096},{id:'Comment fixes',models:[model],maxContextBytes:32768,maxOutputTokens:4096}],this.connectionsCache,this.modelsCache,2).text;}
  setAgentViewProvider(provider:()=>ViewState['agent']):void{this.agentViewProvider=provider;}
  setProjectWorkGuard(busy:()=>boolean,chatBlocked:()=>string|null):void{this.projectWorkBusy=busy;this.chatBlocked=chatBlocked;}
  async changeProject():Promise<void>{
    await changeProject(()=>({sessionId:this.session?.id??null,workspaceId:this.workspaceId,busy:!!this.controller?.activeRun||!!this.editViewProvider?.busy||this.isolatedCommandActive||(!!this.processView?.uncertain&&this.processView.sessionId===this.session?.id)||this.projectWorkBusy()}),async()=>{
      const selected=await vscode.window.showOpenDialog({title:'Choose project folder',canSelectFiles:false,canSelectFolders:true,canSelectMany:false,openLabel:'Open project'});return selected?.[0];
    },async folder=>{if(folder.scheme!=='file')throw Error('Choose a local folder; remote project execution is unsupported.');await vscode.commands.executeCommand('vscode.openFolder',folder,false);});
  }
  async openSavedPlan():Promise<void>{await this.projectSavedPlan(true);}
  private savePlanProjection():void{
    const sessionId=this.session?.id;
    if(!sessionId||this.savingPlans.has(sessionId)||this.savingPlans.size>=4)return;
    const pending=this.projectSavedPlan().catch(()=>this.log.log('warn','Saved PLAN.md could not be projected. Open plan to retry; no project source was changed.')).finally(()=>{this.savingPlans.delete(sessionId);});
    this.savingPlans.set(sessionId,pending);
  }

  async send(text: string): Promise<{ runId: string }> {
    this.require();
    const blocked=this.chatBlocked();if(blocked)throw new UserNotice(blocked);
    await this.refreshSharedModels();
    const attached = this.projectAttachment;
    if(!attached)return this.require().send(text);
    // Attached files are captured through the same native review that a running edit uses.
    if(this.editViewProvider?.busy||this.projectWorkBusy())throw new UserNotice("Attached project files cannot be sent while a file edit is running. Remove the attachment to chat now, or wait for the edit. Your message and attachment are kept.");
    // Cleared first: an outdated attachment is refused once and never blocks the next message.
    this.projectAttachment=undefined;this.changed.fire();
    attached.context.assertCurrent();
    return attached.context.request("context.chat",{...attached.params,text});
  }

  async cancel(): Promise<boolean> {
    return this.require().cancel();
  }

  async newSession(): Promise<Session> {
    if(this.editViewProvider?.busy)throw new Error('Cancel or finish the edit request before starting another session.');
    if(this.isolatedCommandActive)throw new Error("Cancel or finish the isolated command before switching sessions.");
    this.clearProjectContext();
    return this.require().newSession();
  }

  async showSessionHistory(): Promise<void> {
    if(this.editViewProvider?.busy)throw new Error('Cancel or finish the edit request before switching conversations.');
    if(this.isolatedCommandActive)throw new Error("Cancel or finish the isolated command before opening another session.");
    const controller = this.require(), session = controller.session;
    const sessions = await controller.savedSessions();
    const selected = await vscode.window.showQuickPick(sessions.map(saved => ({
      label: `${saved.mode} · ${saved.policy}`,
      description: `${saved.createdAt}${saved.id === session?.id ? " · current" : ""}`,
      detail: saved.id,
      sessionId: saved.id,
    })), { title: "Saved conversations", placeHolder: "Choose a conversation from this workspace" });
    if (!selected) return;
    if (this.require() !== controller || controller.session?.id !== session?.id) throw new Error("The conversation changed while history was open. Open History again.");
    this.clearProjectContext();
    await controller.openSavedSession(selected.sessionId);
  }

  // ---- Stage 03 model gateway ----

  get mcpRpc(): WorkerConnection["rpc"] | undefined {
    return this.status === "ready" && (this.connection?.ack.version ?? 0) >= MCP_PROTOCOL_VERSION ? this.connection?.rpc : undefined;
  }

  /** Bound trusted UI port; model/webview messages never receive native patch authority. */
  patchContext(): PatchContext {
    const connection = this.connection;
    const config = this.safetyConfig;
    const session = this.session;
    if (this.status !== "ready" || !connection || !config || !session || connection.ack.version < PATCH_PROTOCOL_VERSION) {
      throw new Error("Patch review requires a trusted local workspace and runtime protocol v5 with the native broker.");
    }
    const assertCurrent = () => {
      const current = this.session;
      if (this.status !== "ready" || this.connection !== connection || this.localSafetyFolder()?.uri.fsPath !== config.workspaceRoot || !current || current.id !== session.id || current.mode !== session.mode || current.policy !== session.policy || current.policyVersion !== session.policyVersion) {
        throw new Error("The patch workspace, runtime, session or policy changed. Review the current revision again.");
      }
    };
    assertCurrent();
    return { session, workspaceRoot: config.workspaceRoot, request: connection.rpc.request.bind(connection.rpc), assertCurrent,
      editorDigest: () => { throw new Error("Patch actions require the editor version guard."); } };
  }

  /** Single-model workflow UI scope, including model/endpoint/capability cache identity. */
  workflowContext(exclusive = false): WorkflowContext {
    const base = this.patchContext();
    if ((this.connection?.ack.version ?? 0) < WORKFLOW_PROTOCOL_VERSION) throw new Error("Plan and code workflows require runtime protocol v6.");
    const connection = this.connection!;
    const model = this.binding;
    // Pin only the bound model. Refreshing or adding other models must not abort running work.
    const pinned = () => {
      const refs = [this.binding, this.binding?.fallback].flatMap(ref => ref ? [ref] : []);
      return canonicalJson({ model: this.binding, connections: this.connectionsCache.filter(row => refs.some(ref => ref.connectionId === row.id)),
        models: this.modelsCache.filter(row => refs.some(ref => ref.connectionId === row.connectionId && ref.modelId === row.modelId)).map(row => [row.connectionId, row.modelId, row.capabilityVersion]) });
    };
    const modelState = pinned();
    const assertCurrent = () => {
      base.assertCurrent();
      // A chat reply may start or end while an edit runs. Reviews and multi-model runs stay exclusive.
      if (!this.session || this.session.status === "closed" || exclusive && this.session.status !== base.session.status || pinned() !== modelState) throw new Error("The workflow model, capabilities or session state changed. Review the current plan again.");
    };
    assertCurrent();
    return { ...base, version: connection.rpc.version, model, assertCurrent, request: (method, params) => connection.rpc.request(method, params, method==="orchestrator.suggest"?75000:["workflow.edit.locate","workflow.plan.create","workflow.edit.prepare","workflow.edit.request"].includes(method) ? 440000 : undefined) };
  }

  harnessContext(): HarnessContext {
    const connection = this.connection, session = this.session;
    if (this.status !== "ready" || !connection || !session || connection.ack.version < HARNESS_PROTOCOL_VERSION) throw new Error("Harness compatibility requires runtime protocol v10 and an open session.");
    return { sessionId: session.id, request: connection.rpc.request.bind(connection.rpc), assertCurrent: () => {
      const current = this.session;
      if (this.status !== "ready" || this.connection !== connection || !current || current.id !== session.id || current.mode !== session.mode || current.policy !== session.policy || current.policyVersion !== session.policyVersion) throw new Error("The harness inspection session or policy changed.");
    } };
  }

  contextContext(): WorkflowContext {
    const context = this.workflowContext();
    if ((this.connection?.ack.version ?? 0) < CONTEXT_PROTOCOL_VERSION) throw new Error("Context preview requires runtime protocol v9.");
    return context;
  }

  /** Dedicated review keeps the same trusted workspace/model/session pin and exposes no writer to a model. */
  reviewerContext(): WorkflowContext {
    const context = this.workflowContext(true);
    if ((this.connection?.ack.version ?? 0) < REVIEWER_PROTOCOL_VERSION) throw new Error("Standalone review requires runtime protocol v7.");
    return context;
  }

  /** Multi-model orchestration retains the same immutable UI scope across prompts and approvals. */
  orchestrationContext(): WorkflowContext {
    const context = this.workflowContext(true);
    if ((this.connection?.ack.version ?? 0) < ORCHESTRATOR_PROTOCOL_VERSION) throw new Error("Multi-model orchestration requires runtime protocol v8.");
    return context;
  }

  configureMcp(ui: ModelUi): McpControls {
    const rpc = this.mcpRpc;
    if (!rpc) throw new Error("MCP requires a trusted workspace and runtime protocol v4.");
    if (!this.mcpControls) this.mcpControls = new McpControls({ rpc, secrets: this.mcpSecrets, ui,
      session: () => this.session,
      redirectUrl: id => `${vscode.env.uriScheme}://agent-studio-dev.agent-studio-vscode/mcp-oauth/${id}`,
      openExternal: async url => vscode.env.openExternal(vscode.Uri.parse(url)),
      assertCurrent: () => {
        if (this.mcpRpc !== rpc || !vscode.workspace.isTrusted) throw new Error("MCP worker or workspace changed.");
      } });
    return this.mcpControls;
  }

  /** Lightweight picker scope; available in PLAN without native execution configuration. */
  selectionContext(): {session: Session; assertCurrent: () => void} {
    const controller = this.require(), connection = this.connection, generation = this.generation;
    const scope = controller.captureSessionScope();
    return {session: scope.session, assertCurrent: () => {
      if (this.status !== "ready" || this.controller !== controller || this.connection !== connection || this.generation !== generation || !connection || connection.rpc.closed || !vscode.workspace.isTrusted) {
        throw new RpcRequestError("closed", "UNKNOWN_OUTCOME", "Session or runtime changed while a selection was pending. Inspect the persisted outcome and reopen the control.", "session.selection");
      }
      scope.assertCurrent();
    }};
  }

  /** Dependencies for the model flows in model-commands.ts, bound to the running worker. */
  modelDeps(ui: ModelUi): ModelFlowDeps {
    const rpc = this.requireModels();
    return { rpc:this.sharedModels.wrap(rpc), vault: this.vault, ui, newId: randomUUID, log: (level, m) => this.log.log(level, m) };
  }

  async setModel(model: ModelRef, fallback: ModelRef | null): Promise<ModelBinding> {
    this.requireModels();
    return this.require().setModel(model, fallback);
  }

  /** Re-reads connections and cached probe results (no network) and refreshes the UI. */
  async refreshModelCaches(): Promise<void> {
    const rpc = this.requireModels();
    const [connections, models] = await Promise.all([listModelConnections(rpc), listModelCatalog(rpc)]);
    this.connectionsCache = connections;
    this.modelsCache = models;
    this.changed.fire();
  }

  private requireModels(): WorkerConnection["rpc"] {
    this.require();
    const conn = this.connection;
    if (!conn || conn.ack.version < MODEL_PROTOCOL_VERSION) {
      throw new RpcRequestError("remote", "VERSION_MISMATCH", "The running Agent Studio runtime does not support model connections (protocol v3). Run 'Agent Studio: Restart Runtime'.", "models.connections.list");
    }
    return conn.rpc;
  }

  /** After a v3 handshake: load connections, hand stored keys to the worker, load cached models. Never fatal. */
  async refreshSharedModels():Promise<void>{
    if(this.sharedRefresh)return this.sharedRefresh;
    this.requireModels();const conn=this.connection!;
    const job=refreshStableSettings(()=>this.syncModels(conn,true),()=>this.sharedRevision);this.sharedRefresh=job;
    try{await job;}finally{if(this.sharedRefresh===job)this.sharedRefresh=undefined;}
  }
  private async syncModels(conn: WorkerConnection,strict=false): Promise<void> {
    if (conn.ack.version < MODEL_PROTOCOL_VERSION) return;
    try {
      await this.sharedModels.reconcile(conn.rpc,this.vault);
      if(this.connection!==conn)return;
      const connections = await listModelConnections(conn.rpc);
      this.connectionsCache = connections;
      this.lastProvide = await this.vault.provideAll(conn.rpc, connections);
      this.modelsCache = await listModelCatalog(conn.rpc);
      this.changed.fire();
      this.log.write("models_synced", {
        connections: connections.length,
        models: this.modelsCache.length,
        credentials: this.lastProvide.map((o) => ({ connectionId: o.connectionId, status: o.status, ...("code" in o ? { code: o.code } : {}) })),
      });
    } catch (e) {
      this.log.log("warn", `model connections unavailable: ${e instanceof RpcRequestError ? e.code : "INTERNAL"}`);
      if(strict)throw Error("Shared model settings are unavailable. Refresh Model settings before sending.",{cause:e});
    }
  }

  async controlProcess(cancel = false): Promise<void> {
    const scope = this.processScope;
    if(!scope || this.connection!==scope.connection || this.session?.id!==scope.sessionId || this.localSafetyFolder()?.uri.fsPath!==scope.workspaceRoot){
      if(this.processView&&this.processView.sessionId===this.session?.id){
        this.processView=null;this.changed.fire();
        throw new UserNotice("The runtime restarted, so the earlier command's outcome is unknown. It ran only in the private copy, and its card was cleared. Run it again if you still need it.");
      }
      throw new UserNotice("No command has been run in this project and session yet.");
    }
    // A finished command keeps its saved result even after a review takes over the native process.
    if(this.processView?.sessionId===scope.sessionId&&this.processView.run.state!=="running"&&!this.processView.uncertain){this.changed.fire();return;}
    if(cancel)await scope.connection.rpc.request("safety.cancel",{sessionId:scope.sessionId});
    const run = await scope.connection.rpc.request("safety.poll",{sessionId:scope.sessionId});
    if(this.connection!==scope.connection || this.session?.id!==scope.sessionId)throw new Error("Process scope changed; inspect its saved outcome.");
    this.processView={sessionId:scope.sessionId,argv:this.processView?.argv??[],run:{...run,stdout:this.log.redact(run.stdout),stderr:this.log.redact(run.stderr),error:run.error?this.log.redact(run.error):null}};
    this.changed.fire();
  }
  /** Only the extension's command palette route supplies UI callbacks for human approval. */
  async runIsolatedCommand(ui: SafetyCommandUi): Promise<void> {
    if (this.isolatedCommandActive) throw new Error("An isolated command is already being reviewed or run.");
    const connection = this.connection;
    const config = this.safetyConfig;
    const session = requireCommandSession(this.session);
    if (this.status !== "ready" || !config || !connection || connection.ack.version < SAFETY_PROTOCOL_VERSION) {
      throw new RpcRequestError("remote", "UNSUPPORTED_ISOLATION", "Isolated commands require a trusted single-folder local Linux workspace and a build with the native broker.", "safety.prepare");
    }
    const assertCurrent = () => {
      const folder = this.localSafetyFolder();
      const current = requireCommandSession(this.session);
      if (this.connection !== connection || folder?.uri.fsPath !== config.workspaceRoot || current.id !== session.id ||
        current.mode !== session.mode || current.policy !== session.policy || current.policyVersion !== session.policyVersion) {
        throw new Error("The workspace, session, or policy changed. Review a new isolated command before running it.");
      }
      if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === folder.uri.toString())) {
        throw new Error("Save or discard your workspace's unsaved editor changes before preparing an isolated command.");
      }
    };
    assertCurrent();
    this.isolatedCommandActive = true;
    try {
      this.processScope={sessionId:session.id,connection,workspaceRoot:config.workspaceRoot};
      const scrub = (run: import("@agent-studio/contracts").SafetyRunState) => ({...run,stdout:this.log.redact(run.stdout),stderr:this.log.redact(run.stderr),error:run.error?this.log.redact(run.error):null});
      const assertControl = () => {if(this.connection!==connection || this.session?.id!==session.id || this.localSafetyFolder()?.uri.fsPath!==config.workspaceRoot)throw new Error("Process connection or project changed; inspect its retained outcome.");};
      await runIsolatedCommand({ session, workspaceRoot: config.workspaceRoot, request: connection.rpc.request.bind(connection.rpc), assertCurrent, assertControl }, {...ui,onState:(run,trace,argv)=>{
        const safeArgv=argv.map(arg=>this.log.redact(arg));
        this.processView={sessionId:session.id,argv:safeArgv,run:scrub(run)};this.changed.fire();ui.onState?.(scrub(run),trace,safeArgv);
      },showResult:(run,trace)=>{ui.showResult(scrub(run),trace);}});
    } finally {
      this.isolatedCommandActive = false;
    }
  }

  dispose(): void {
    void this.stop("extension deactivated");
    for (const d of this.disposables) d.dispose();
  }

  /** Awaitable shutdown for deactivate(). */
  async shutdown(): Promise<void> {
    await this.stop("extension deactivated");
  }

  // ---- internals ----

  private require(): SessionController {
    if (this.status !== "ready" || !this.controller) {
      throw new RpcRequestError("closed", "INTERNAL", this.status === "restricted" ? "Agent Studio is disabled in Restricted Mode (untrusted workspace)." : "The Agent Studio runtime is not running.", "n/a");
    }
    return this.controller;
  }

  private setStatus(status: RuntimeStatus, message: string | undefined): void {
    this.status = status;
    this.message = message;
    this.changed.fire();
  }

  private localSafetyFolder(): vscode.WorkspaceFolder | undefined {
    if (!vscode.workspace.isTrusted || vscode.env.remoteName || process.platform !== "linux" || process.arch !== "x64" || /microsoft|wsl/i.test(release())) return undefined;
    const folders = vscode.workspace.workspaceFolders;
    return folders?.length === 1 && folders[0]?.uri.scheme === "file" ? folders[0] : undefined;
  }

  private async loadSafetyConfig(): Promise<NativeSafetyConfig | undefined> {
    const folder = this.localSafetyFolder();
    // Desktop VS Code (verified 1.147.0) reports global storage as `vscode-userdata:<absolute local path>`, the same
    // local directory the session DB already uses via fsPath. localSafetyFolder() has excluded remote hosts, and
    // the native broker independently requires a supported local filesystem for the scratch parent. Other
    // schemes (virtual or remote file systems) still disable strict execution.
    const storageScheme = this.context.globalStorageUri.scheme;
    if (!folder || this.context.extensionUri.scheme !== "file" || (storageScheme !== "file" && storageScheme !== "vscode-userdata")) return undefined;
    const native = vscode.Uri.joinPath(this.context.extensionUri, "native");
    try {
      const raw = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(native, "manifest.json"));
      const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as { target?: unknown; coreDigest?: unknown; shimDigest?: unknown };
      if (manifest?.target !== "x86_64-unknown-linux-gnu") return undefined;
      const config = NativeSafetyConfig.safeParse({
        workspaceRoot: folder.uri.fsPath,
        scratchParent: vscode.Uri.joinPath(this.context.globalStorageUri, "scratch").fsPath,
        corePath: vscode.Uri.joinPath(native, "agentstudio-core").fsPath,
        shimPath: vscode.Uri.joinPath(native, "agentstudio-exec-shim").fsPath,
        coreDigest: manifest.coreDigest, shimDigest: manifest.shimDigest, workspaceTrusted: true,
      });
      if (!config.success) return undefined;
      await mkdir(config.data.scratchParent, { recursive: true, mode: 0o700 });
      return config.data;
    } catch {
      return undefined;
    }
  }

  private async doStart(): Promise<void> {
    this.historyRecoveryGeneration=undefined;
    if (!vscode.workspace.isTrusted) {
      this.log.log("warn", "workspace is not trusted: runtime not started (Restricted Mode)");
      this.setStatus("restricted", "Trust this workspace to enable Agent Studio.");
      return;
    }
    const gen = ++this.generation;
    this.setStatus("starting", undefined);
    const storage = this.context.globalStorageUri.fsPath;
    const dbPath = this.dbPath;
    try {
      ensureSessionDir(storage);
      const safety = await this.loadSafetyConfig();
      if (gen !== this.generation) return;
      // Single writer per workspace DB is enforced by the runtime itself (SQLite exclusive lock held for the
      // worker's lifetime; a second worker exits 75). No extension-side lock file (review R-01).
      const conn = await launchWorker({
        allowTestModels: this.context.extensionMode === vscode.ExtensionMode.Test,
        execPath: process.execPath,
        workerPath: vscode.Uri.joinPath(this.context.extensionUri, "dist", "worker.js").fsPath,
        dbPath,
        ...(safety ? { safety } : {}),
        peer: { name: "agent-studio-vscode", build: EXTENSION_BUILD },
        onStderrLine: (l) => this.log.worker(l),
        log: (level, m) => this.log.log(level, m),
      });
      if (gen !== this.generation) {
        await conn.stop();
        return;
      }
      this.connection = conn;
      this.safetyConfig = safety;
      this.log.write("runtime_ready", { pid: conn.pid, protocolVersion: conn.ack.version, peer: conn.ack.peer });
      void conn.exited.then((exit) => {
        if (this.connection !== conn) return; // expected stop/restart
        const msg = describeWorkerExit(exit);
        this.log.write("runtime_exit", { code: exit.code, signal: exit.signal, expected: false });
        this.connection = undefined;
        this.processScope=undefined;
        if(this.processView?.run.state==="running")this.processView={...this.processView,uncertain:true};
        this.historyRecoveryGeneration=undefined;
        this.mcpControls = undefined;
        this.safetyConfig = undefined;
        this.controller?.dispose();
        this.controller = undefined;
        this.setStatus("failed", msg);
        this.reportFailure(msg);
      });
      // Keys first: a resumed session may run against a keyed connection right away.
      await this.syncModels(conn);
      if (gen !== this.generation) return;
      const controller = new SessionController(conn.rpc, this.workspaceId, {
        redact: text => this.log.redact(text),
        log: (level, m) => this.log.log(level, m),
        onEvent: (e, source) => {
          this.log.event(e, source);
          if(source==='live'&&e.payload.kind==='model.stream_finished'&&this.status==='ready')this.savePlanProjection();
          void this.mcpControls?.onEvent(e, source).catch(() => this.log.log("warn", "MCP approval could not complete; check current state before retrying."));
        },
        ...(conn.ack.version >= MODEL_PROTOCOL_VERSION ? { models: conn.rpc } : {}),
      });
      controller.onDidChange(() => {
        if(this.status==="ready"&&gen===this.generation&&this.connection===conn&&this.controller===controller&&!conn.rpc.closed&&controller.historyReplayCanResume)this.pauseHistory(gen,controller.events.at(-1)?.seq??0);
        else this.changed.fire();
      });
      this.controller = controller;
      await controller.start();
      if (gen !== this.generation) return;
      this.setStatus("ready", undefined);
    } catch (e) {
      if (gen !== this.generation) return;
      if(e instanceof SessionReplayBudgetError&&this.connection&&!this.connection.rpc.closed&&this.controller?.historyReplayCanResume){this.pauseHistory(gen,e.afterSeq);return;}
      const msg = e instanceof Error ? e.message : String(e);
      this.log.log("error", `runtime start failed: ${msg}`);
      const conn = this.connection;
      this.connection = undefined;
      this.safetyConfig = undefined;
      this.controller?.dispose();
      this.controller = undefined;
      if (conn) await conn.stop(500);
      this.setStatus("failed", msg);
      this.reportFailure(msg);
    }
  }

  private reportFailure(message: string): void {
    void notify("error", `Agent Studio is disabled: ${message}`, ...(this.canResumeHistory?["Resume Session History"]:[]),"Restart Runtime", "Show Logs").then((choice) => {
      if(choice==="Resume Session History"&&this.canResumeHistory)void vscode.commands.executeCommand("agentStudio.resumeHistory");
      if (choice === "Restart Runtime") void vscode.commands.executeCommand("agentStudio.restartRuntime");
      else if (choice === "Show Logs") void vscode.commands.executeCommand("agentStudio.showLogs");
    });
  }
}
