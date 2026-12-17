import {TerminalLog} from './terminal-log.js';
import {randomUUID,createHash} from 'node:crypto';
import {commandInputError} from './safety-command.js';
import {UserNotice} from './user-notice.js';
import { ask, registerPopupDocuments } from "./popup.js";
import {offerOrchestrator} from './orchestration/controls.js';
import {ToolsDashboard} from './tools/dashboard.js';
import {GitRepository,GitBranch,reviewedPublishPrompt} from './tools/publish.js';
import {projectRecovery} from './project-recovery.js';
import {openProjectGit} from './project-git-vscode.js';
import {AgentsEditor,AGENT_COMMANDS} from './agents/editor.js';
import {PatchPath} from '@agent-studio/contracts';
import {EditAnchor} from './webview/messages.js';
import {selectProjectFiles,automaticEditFiles} from './project-files.js';
import {ChatEditController} from './workflow/chat-edit.js';
import {EditActionRequest,EditAction} from './webview/messages.js';
import { ProjectAction } from "./webview/messages.js";
import {openModelSettings} from "./model-settings.js";
import { chatCommandPrefill } from "./chat-command.js";
import { inspectHarness, HARNESS_INSPECT_COMMAND } from "./harness-controls.js";
import { ContextEditor, CONTEXT_COMMANDS } from "./context/editor.js";
/**
 * Agent Studio VS Code extension. Integrates through native VS Code features only:
 * an activity-bar webview view, a status bar item, commands/keybindings and an output channel.
 * The extension delegates isolated execution to its bundled runtime worker and native broker.
 */
import * as vscode from "vscode";
import type { Event, McpServerConfig, McpServerStatus, McpToolInfo, Mode, ModelBinding, ModelConnection, ModelInfo, SafetyRunState, Session } from "@agent-studio/contracts";
import { addModelConnection, modelStatusText, modelStatusTooltip, refreshModels, removeModelConnection, selectModel, type ModelUi } from "./model-commands.js";
import { McpTree } from "./mcp-tree.js";
import { vscodeModelUi } from "./model-ui.js";
import { ScriptedModelUi, type ScriptedAnswer, type ScriptedPrompt } from "./scripted-model-ui.js";
import { AgentStudio, StructuredLog } from "./studio.js";
import { CHAT_VIEW_ID, ChatViewProvider, handleWebviewMessage, runOp, type WebviewMessageResult } from "./webview/provider.js";
import type { RuntimeStatus, ViewState } from "./webview/messages.js";
import { ScriptedApprovals, type ScriptedIsolatedCommand } from "./scripted-approval.js";
import { PatchEditor, PATCH_COMMANDS, type PatchThreadMetadata } from "./comments/editor.js";
import type { ReviewComment } from "@agent-studio/contracts";
import { WorkflowEditor, WORKFLOW_COMMANDS } from "./workflow/editor.js";
import { ReviewerEditor, REVIEWER_COMMANDS } from "./diagnostics/editor.js";
import { OrchestrationEditor, ORCHESTRATION_COMMANDS } from "./orchestration/editor.js";

export const COMMANDS = {
  setMode: {
    PLAN: "agentStudio.setMode.plan",
    CODE: "agentStudio.setMode.code",
    ORCHESTRATOR: "agentStudio.setMode.orchestrator",
    REVIEWER: "agentStudio.setMode.reviewer",
  } satisfies Record<Mode, string>,
  togglePolicy: "agentStudio.togglePolicy",
  selectMode: "agentStudio.selectMode",
  showLogs: "agentStudio.showLogs",
  newSession: "agentStudio.newSession",
  restartRuntime: "agentStudio.restartRuntime",
  resumeHistory:"agentStudio.resumeHistory",
  runIsolatedCommand: "agentStudio.runIsolatedCommand",
  // Stage 03 model gateway
  addModelConnection: "agentStudio.addModelConnection",
  removeModelConnection: "agentStudio.removeModelConnection",
  selectModel: "agentStudio.selectModel",
  refreshModels: "agentStudio.refreshModels",
  tools:"agentStudio.tools",
  mcpAdd: "agentStudio.mcp.add",
  mcpConnect: "agentStudio.mcp.connect",
  mcpDisconnect: "agentStudio.mcp.disconnect",
  mcpRemove: "agentStudio.mcp.remove",
  mcpCredential: "agentStudio.mcp.credential",
  mcpClassify: "agentStudio.mcp.classify",
  mcpImport: "agentStudio.mcp.import",
  mcpToggle: "agentStudio.mcp.toggle",
  mcpRefresh: "agentStudio.mcp.refresh",
  mcpConfigure: "agentStudio.mcp.configure",
  mcpSignIn: "agentStudio.mcp.signIn",
  mcpRefreshAuth: "agentStudio.mcp.refreshAuth",
  patch: PATCH_COMMANDS,
  workflow: WORKFLOW_COMMANDS,
  reviewer: REVIEWER_COMMANDS,
  orchestrator: ORCHESTRATION_COMMANDS,
  context: CONTEXT_COMMANDS,
  harnessInspect: HARNESS_INSPECT_COMMAND,
} as const;

const MODE_DESCRIPTIONS: Record<Mode, string> = {
  PLAN: "Read, analyze and plan; no source edits",
  CODE: "Implement in a scratch workspace; no original edits",
  ORCHESTRATOR: "Plan a task graph and delegate; scratch only",
  REVIEWER: "Read-only investigation and findings",
};

/** Exposed ONLY when the extension runs in ExtensionMode.Test (E2E). */
export interface AgentStudioTestApi {
  whenStarted(): Promise<void>;
  runtimeStatus(): { status: RuntimeStatus; message?: string };
  statusBarText(): string;
  session(): Session | null;
  events(): readonly Event[];
  viewState(): ViewState;
  viewResolved(): boolean;
  webviewClientReady(): boolean;
  workerPid(): number | undefined;
  dbPath(): string;
  outputLines(): readonly string[];
  send(text: string): Promise<{ runId: string }>;
  postWebviewMessage(raw: unknown): Promise<WebviewMessageResult>;
  /** Scripts the next agentStudio.runIsolatedCommand input box and modal answer (see scripted-approval.ts). */
  scriptIsolatedCommand(answer: ScriptedIsolatedCommand): void;
  isolatedCommandPrompts(): readonly string[];
  isolatedCommandResults(): readonly SafetyRunState[];
  /** Scripts the next model quick picks / input boxes / confirmations (see scripted-model-ui.ts). */
  scriptModelUi(answers: readonly ScriptedAnswer[]): void;
  modelUiPrompts(): readonly ScriptedPrompt[];
  modelUiMessages(): readonly string[];
  modelUiRemaining(): number;
  modelStatusBarText(): string;
  modelStatusBarTooltip(): string;
  binding(): ModelBinding | null;
  connections(): readonly ModelConnection[];
  models(): readonly ModelInfo[];
  protocolVersion(): number | undefined;
  mcpState(): Promise<{ servers: McpServerConfig[]; statuses: McpServerStatus[]; tools: McpToolInfo[] }>;
  patchState(): ReturnType<PatchEditor["state"]>;
  patchRevisions(): ReturnType<PatchEditor["revisions"]>;
  patchComments(): Promise<ReviewComment[]>;
  patchBusy():boolean;
  patchThreads(): readonly PatchThreadMetadata[];
  workflowState(): ReturnType<WorkflowEditor["state"]>;
  workflowRefresh(): Promise<void>;
  reviewerState(): ReturnType<ReviewerEditor["state"]>;
  reviewerRefresh(): Promise<void>;
  contextState(): ReturnType<ContextEditor["state"]>;
  agentsState(): ReturnType<AgentsEditor["state"]>;
  orchestrationState(): ReturnType<OrchestrationEditor["state"]>;
  orchestrationRefresh(): Promise<void>;
}

let studio: AgentStudio | undefined;

function statusBarText(s: AgentStudio): { text: string; tooltip: string; command: string } {
  const rt = s.runtimeStatus;
  const session = s.session;
  if (rt.status === "ready" && session) {
    return { text: `${session.mode} · ${session.policy}`, tooltip: `Agent Studio: ${session.mode} mode, ${session.policy} policy (v${session.policyVersion}). Click to change mode.`, command: COMMANDS.selectMode };
  }
  switch (rt.status) {
    case "starting":
      return { text: "$(sync~spin) Agent Studio", tooltip: "Agent Studio: starting runtime…", command: COMMANDS.showLogs };
    case "restricted":
      return { text: "$(shield) Agent Studio", tooltip: "Agent Studio is disabled in Restricted Mode.", command: COMMANDS.showLogs };
    case "failed":
      if(s.canResumeHistory)return {text:"$(history) Agent Studio",tooltip:"Saved history is paused at its safety budget. Click to resume from the retained cursor.",command:COMMANDS.resumeHistory};
      return { text: "$(error) Agent Studio", tooltip: `Agent Studio runtime unavailable: ${rt.message ?? "unknown"}. Click to restart.`, command: COMMANDS.restartRuntime };
    default:
      return { text: "$(circle-slash) Agent Studio", tooltip: "Agent Studio runtime stopped. Click to restart.", command: COMMANDS.restartRuntime };
  }
}

export async function selectMode(s: AgentStudio): Promise<Session | undefined> {
  return runOp(s, async () => {
    const scope = s.selectionContext(), current = scope.session;
    type Item = vscode.QuickPickItem & { mode?: Mode; toggle?: true };
    const items: Item[] = (Object.keys(MODE_DESCRIPTIONS) as Mode[]).map((m) => ({
      label: m,
      description: current?.mode === m ? "(current)" : "",
      detail: MODE_DESCRIPTIONS[m],
      mode: m,
    }));
    items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: `Execution policy: ${current?.policy ?? "?"} → ${current?.policy === "AUTO" ? "MANUAL" : "AUTO"}`, toggle: true });
    const pick = await vscode.window.showQuickPick(items, { title: "Agent Studio mode", placeHolder: "Mode applies to the next action; running work stays pinned." });
    scope.assertCurrent();
    if (!pick) return undefined;
    const result = pick.toggle ? await s.setPolicy(current.policy === "AUTO" ? "MANUAL" : "AUTO") : pick.mode ? await s.setMode(pick.mode) : undefined;
    scope.assertCurrent();
    return result;
  });
}

export function activate(context: vscode.ExtensionContext): AgentStudioTestApi | undefined {
  const channel = vscode.window.createOutputChannel("Agent Studio");
  const commandOutput = vscode.window.createOutputChannel("Agent Studio Isolated Command");
  const terminalLogs=new TerminalLog();context.subscriptions.push(terminalLogs);
  const log = new StructuredLog({appendLine:line=>{channel.appendLine(line);terminalLogs.appendLine(line);}});
  terminalLogs.show();
  const s = new AgentStudio(context, log);
  studio = s;
  const provider = new ChatViewProvider(context.extensionUri, s);
  // Test-only replacement for the human's clicks. Never constructed outside ExtensionMode.Test, which VS Code
  // sets only when a test runner loads the extension via --extensionTestsPath; an installed VSIX always runs in
  // ExtensionMode.Production. The approval still flows through the runtime and the native broker's receipt.
  const scripted = context.extensionMode === vscode.ExtensionMode.Test ? new ScriptedApprovals() : undefined;
  // Same gate for the model connection / selection prompts: constructed only in ExtensionMode.Test.
  const scriptedModels = context.extensionMode === vscode.ExtensionMode.Test ? new ScriptedModelUi() : undefined;
  const modelUi: ModelUi = scriptedModels ?? vscodeModelUi((t) => log.redact(t));
  let projectGitBusy=false;
  const patchEditor = new PatchEditor(() => s.patchContext(), modelUi,(action,revisionId,detail)=>s.log.write('patch_action',{action,revisionId,sessionId:s.session?.id??null,...(detail?{message:detail}:{})}));
  const workflowOutput = vscode.window.createOutputChannel("Agent Studio Workflow");
  const workflowEditor = new WorkflowEditor(() => s.workflowContext(), modelUi, revisionId => patchEditor.openRevision(revisionId), workflowOutput, () => s.events, async(revisionId,paths)=>{
    const path=paths.length===1?paths[0]:await modelUi.pick(paths.map(path=>({label:path,value:path})),{title:'Choose a file for review feedback',placeHolder:'Describe the correction before asking the model to revise this diff'});
    if(path!==undefined)await patchEditor.addFileComment(revisionId,path);
  });
  const editController:ChatEditController=new ChatEditController({externalBusy:()=>projectGitBusy||workflowEditor.processing||orchestration.processing||agents.processing,prepareRetry:async()=>{if(!['CODE','ORCHESTRATOR'].includes(s.session?.mode??''))await s.setMode('CODE');const c=s.workflowContext();await c.request('patch.close',{sessionId:c.session.id});c.assertCurrent();},continuePlanning:async instruction=>{if(s.viewState().activeRun)throw new UserNotice('Finish or stop the chat answer before continuing the plan.');if(s.session?.mode!=='PLAN')await s.setMode('PLAN');s.log.log('info','Planning from the retained request; editing awaits resolution of the recorded issue.');await s.send(instruction);},readContext:async()=>s.workflowContext(),revise:(id,digest)=>workflowEditor.fixReviewComments(id,digest,s.correctionEstimate()),estimate:model=>s.editEstimate(model),context:async()=>{await s.refreshSharedModels();return workflowEditor.editContext();},currentSessionId:()=>s.session?.id,chooseFiles:async(instruction,manual,report)=>{
    // Check Git and isolation first: an unusable project must not cost a file-selection model call.
    report?.('Checking the project baseline');await releaseFinishedReview(true);
    const ready=s.workflowContext(),sessionId=ready.session.id;await ready.request('patch.prepare',{sessionId});ready.assertCurrent();
    return manual?selectProjectFiles(()=>s.workflowContext(),modelUi,!!scriptedModels,true):automaticEditFiles(()=>workflowEditor.editContext(),instruction,report,fields=>s.log.write('project_edit_scope_narrowed',{sessionId:s.session?.id??null,...fields}));},patch:patchEditor,ui:modelUi,changed:()=>s.refreshView(),redact:text=>s.log.redact(text)});
  s.setEditViewProvider(editController);
  s.projectFailureHandler=async message=>{
    const recovery=projectRecovery(message);if(!recovery)return;
    const before=s.viewState(),retained=editController.view();
    const canPlan=!!retained&&!retained.taskId&&!retained.uncertain&&['failed','refused'].includes(retained.state);
    const items=[...(recovery.git?[{label:'Project Git',value:'git'}]:[]),...(canPlan?[{label:'Continue planning',value:'plan'}]:[]),{label:'Show Logs',value:'logs'}];
    const selected=scriptedModels?await scriptedModels.pick(items,{title:recovery.title,placeHolder:recovery.detail}):await ask('error',`Agent Studio: ${recovery.title}`,`${message}\n\n${recovery.detail}`,...items.map(item=>item.label)).then(label=>items.find(item=>item.label===label)?.value);
    if(!selected)return;const now=s.viewState();if(now.project?.root!==before.project?.root||now.session?.id!==before.session?.id)throw Error('Project or session changed while recovery was open.');
    if(selected==='logs'){await vscode.commands.executeCommand(COMMANDS.showLogs);return;}
    if(selected==='git'){await vscode.commands.executeCommand('agentStudio.projectActions','projectGit');return;}
    if(canPlan&&retained){const {requestId,sessionId,planRevisionId,planDigest,taskId,patchRevisionId}=retained;await vscode.commands.executeCommand('agentStudio.editAction',{action:'plan',requestId,sessionId,planRevisionId,planDigest,taskId,patchRevisionId});}
  };

  const reviewer = new ReviewerEditor(() => s.reviewerContext(), modelUi, plan => workflowEditor.adoptPlan(plan), () => patchEditor.state().selected?.revision.id ?? null);
  const contextEditor = new ContextEditor(() => s.contextContext(), modelUi,(params,scope)=>s.attachProjectContext(params,scope),()=>selectProjectFiles(()=>s.contextContext(),modelUi,!!scriptedModels));
  const orchestration = new OrchestrationEditor(() => s.orchestrationContext(), modelUi, revisionId => patchEditor.openRevision(revisionId));
  const agents:AgentsEditor=new AgentsEditor({context:async()=>{await s.refreshSharedModels();return workflowEditor.editContext();},sessionId:()=>s.session?.id,ui:modelUi,storage:context.globalStorageUri.fsPath,clearFinished:()=>orchestration.clearFinished(),planTask:async(instruction,scope)=>{if(s.session?.mode!=='ORCHESTRATOR')await s.setMode('ORCHESTRATOR');await orchestration.planAgents(instruction,scope);},chooseFiles:()=>selectProjectFiles(()=>s.workflowContext(),modelUi,!!scriptedModels,true),openPatch:id=>patchEditor.openRevision(id),collaborate:seed=>orchestration.run('create',true,false,seed),redact:text=>s.log.redact(text),changed:()=>s.refreshView(),externalBusy:()=>editController.busy||!!editController.view()?.uncertain||orchestration.processing||workflowEditor.processing||patchEditor.processing});
  s.setAgentViewProvider(()=>agents.view());
  s.setProjectWorkGuard(()=>projectGitBusy||agents.processing||orchestration.processing||workflowEditor.processing||patchEditor.processing,()=>agents.processing||orchestration.processing?'A background agent or multi-model task is running. Wait for it or cancel it before chatting.':null);
  const orchestrate=async(name:keyof typeof ORCHESTRATION_COMMANDS,guided=false)=>{
    const idle=()=>{if(editController.busy||agents.processing||workflowEditor.processing||patchEditor.processing)throw new UserNotice('Finish or cancel the active edit before starting a multi-model task.');if(editController.view()?.uncertain)throw Error('Refresh the unknown edit outcome before configuring another task.');};
    if(name==='create')idle();
    if(s.session&&!await offerOrchestrator(name,s.session,modelUi,()=>{idle();return s.setMode('ORCHESTRATOR');}))return;
    return orchestration.run(name,guided);
  };
  const configureCollaboration=async(seed?:{instruction:string;scope:string[]})=>{
    if(agents.processing)throw Error('Finish or cancel the active background agent before configuring another graph.');
    if(editController.busy)throw Error('Finish the active edit before configuring two models.');
    if(editController.view()?.uncertain)throw Error('Refresh the unknown edit outcome before configuring another task.');
    if(s.session?.mode!=='ORCHESTRATOR')await s.setMode('ORCHESTRATOR');
    return orchestration.run('create',true,true,seed);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('agentStudio.editFileComment',(raw:unknown)=>runOp(s,async()=>{const args=EditAnchor.extend({path:PatchPath}).parse(raw);const {path,...anchor}=args;await editController.commentFile(anchor,path);})),
    vscode.commands.registerCommand('agentStudio.patch.fixComments',(resource?:vscode.Uri)=>runOp(s,async()=>{const target=patchEditor.reviewTarget(resource);const result=await workflowEditor.fixReviewComments(target.revisionId,target.patchDigest,s.correctionEstimate());if(result)editController.adoptCorrection(result);s.refreshView();})),
  );
  context.subscriptions.push(vscode.commands.registerCommand('agentStudio.collaborateEdit',(raw:unknown)=>runOp(s,async()=>{const seed=editController.collaborationSeed(EditAnchor.parse(raw));return configureCollaboration(seed);})));

  const mcpTree = new McpTree(() => s.mcpRpc);
  let mcpReady = false;
  const initializeMcp = () => {
    if (!s.mcpRpc) { if (mcpReady) void mcpTree.refresh(); mcpReady = false; return; }
    s.configureMcp(modelUi);
    if (!mcpReady) { mcpReady = true; void mcpTree.refresh(); }
  };
  /** An applied, rolled-back or rejected review has nothing left to decide; free its native process for the next action. */
  async function releaseFinishedReview(ownEdit=false):Promise<void>{
    if(!ownEdit&&editController.busy)return; // a running edit owns the native review
    const view=patchEditor.state().selected;
    if(!view||!['applied','rolled_back','rejected'].includes(view.state)||patchEditor.processing||workflowEditor.processing||orchestration.processing||agents.processing)return;
    try{
      const c=s.patchContext(),sessionId=c.session.id;if(view.revision.sessionId!==sessionId)return;
      if((await c.request('patch.status',{sessionId})).state!=='idle'||(await c.request('patch.test.poll',{sessionId})).state==='running')return;
      c.assertCurrent();await c.request('patch.close',{sessionId});s.log.log('info',`Released finished review ${view.revision.id} before the next native action.`);
    }catch(error){s.log.log('info',`Finished review was not released: ${error instanceof Error?error.message:'unknown'}`);}
  }
  /** Writing needs CODE; offer the switch instead of failing. Declining changes nothing. */
  const offerCode=async():Promise<boolean>=>{
    const mode=s.session?.mode;if(!mode||mode==='CODE'||mode==='ORCHESTRATOR')return true;
    if(!await modelUi.confirm('Switch to CODE mode?',`This action needs CODE mode; the session is in ${mode}. Switching changes no files. Every command and every Apply still needs your approval.`,'Switch to CODE'))return false;
    await s.setMode('CODE');return true;
  };
  const mcpOp = (op: (controls: ReturnType<AgentStudio["configureMcp"]>) => Promise<void>) => runOp(s, async () => {
    try { await op(s.configureMcp(modelUi)); } finally { await mcpTree.refresh(); }
  });
  const toolsDashboard=new ToolsDashboard({storage:context.globalStorageUri.fsPath,ui:modelUi,redact:text=>s.log.redact(text),trace:(action,details)=>s.log.write(action,{sessionId:s.session?.id??null,...details}),context:()=>{
    const rpc=s.mcpRpc,sessionId=s.session?.id;if(!rpc||!sessionId||!vscode.workspace.isTrusted)throw Error('Open a trusted local project and an active session first.');
    return {rpc,assertCurrent(){if(s.mcpRpc!==rpc||s.session?.id!==sessionId)throw Error('Tools project/session changed. Open Tools again.');}};
  },action:async action=>{
    if(action==='github'){await mcpOp(c=>c.addHttp({name:'github',url:'https://api.githubcopilot.com/mcp/x/repos',auth:'bearer'}));return;}
    if(action==='publish'){
      if(!['CODE','ORCHESTRATOR'].includes(s.session?.mode??''))throw Error('Switch to CODE or ORCHESTRATOR to publish reviewed changes.');
      if(s.hasProjectContext)throw new UserNotice('Project files are attached to your next chat message. Send or remove them before publishing, so only the reviewed files are shared.');
      const c=s.patchContext(),selected=patchEditor.state().selected,binding=JSON.stringify(s.binding),provider=JSON.stringify(s.connections.find(v=>v.id===s.binding?.connectionId));
      if(!selected||selected.state!=='applied')throw Error('Review, verify and Apply a text revision before publishing its exact contents.');
      const model=s.models.find(m=>m.connectionId===s.binding?.connectionId&&m.modelId===s.binding?.modelId);
      if(model?.capabilities.toolCalling!=='supported')throw Error('Choose a model with verified tool-calling support.');
      const rpc=s.mcpRpc;if(!rpc)throw Error('MCP is unavailable.');const servers=await rpc.request('mcp.servers.list',{});c.assertCurrent();
      const server=await modelUi.pick(servers.filter(server=>server.enabled&&server.transport.kind==='http').map(server=>({label:server.label,description:server.transport.kind==='http'?new URL(server.transport.url).hostname:'local MCP',value:server})),{title:'GitHub publish server',placeHolder:'Choose an enabled HTTP MCP server for publishing'});if(!server)return;
      const repository=await modelUi.input({title:'Publish repository',prompt:'Exact owner/repository selected for these reviewed files.',validate:v=>GitRepository.safeParse(v).success?undefined:'Enter owner/repository.'});if(repository===undefined)return;
      const branch=await modelUi.input({title:'Publish branch',prompt:'Exact destination branch; no force push or automatic merge.',validate:v=>GitBranch.safeParse(v).success?undefined:'Enter a valid branch name.'});if(branch===undefined)return;
      const files=[];for(const file of selected.revision.files){if(file.afterHash===null)throw Error('This publisher supports text additions/updates; deletions need a separate reviewed tool workflow.');const content=await c.request('patch.content',{sessionId:c.session.id,revisionId:selected.revision.id,path:file.path,side:'new'});c.assertCurrent();files.push({path:file.path,content:content.text,sha256:file.afterHash});}
      const prompt=reviewedPublishPrompt({repository,branch,serverName:server.name,revisionId:selected.revision.id,files});if(s.log.redact(prompt)!==prompt)throw Error('Reviewed source contains credential-shaped data. Exclude it before sharing.');
      if(!await modelUi.confirm('Share this reviewed revision and start the GitHub agent?',`Model: ${s.binding?.modelId}; server: ${server.label}; destination: ${repository} / ${branch}\nRevision: ${selected.revision.id}; digest: ${selected.patchDigest}\n${files.map(f=>f.path+' '+f.sha256).join('\n')}\nOnly this immutable applied revision is shared; later local edits are excluded. Patch review will close before a separately confirmed MCP connection. Commit your reviewed local changes first: MCP still requires a clean Git baseline. Each tool mutation needs exact approval. API/model usage may incur your configured charges.`,'Start Publish Task'))return;
      await s.refreshSharedModels();c.assertCurrent();if(binding!==JSON.stringify(s.binding)||provider!==JSON.stringify(s.connections.find(v=>v.id===s.binding?.connectionId)))throw Error('Selected model/provider changed during publish review.');
      const current=await c.request('patch.get',{sessionId:c.session.id,revisionId:selected.revision.id});c.assertCurrent();if(current.state!=='applied'||current.patchDigest!==selected.patchDigest)throw Error('Reviewed revision changed before publish.');
      const currentServers=await rpc.request('mcp.servers.list',{});c.assertCurrent();if(JSON.stringify(currentServers.find(v=>v.id===server.id))!==JSON.stringify(server))throw Error('MCP configuration changed before publish.');
      await patchEditor.run('close');c.assertCurrent();
      await s.configureMcp(modelUi).connect(server);c.assertCurrent();
      const connected=await rpc.request('mcp.status.list',{}),available=await rpc.request('mcp.tools.list',{serverId:server.id});c.assertCurrent();
      if(!connected.some(status=>status.serverId===server.id&&status.state==='connected')||!available.some(tool=>tool.toolName==='push_files'))throw Error('Publish was not started. Connect the selected server with push_files after reviewing and committing the local Git baseline. No source was resent.');
      await s.refreshSharedModels();c.assertCurrent();if(!vscode.workspace.isTrusted||binding!==JSON.stringify(s.binding)||provider!==JSON.stringify(s.connections.find(v=>v.id===s.binding?.connectionId)))throw Error('Project trust or selected model/provider changed during MCP connection. Publish was not started.');
      s.log.write('reviewed_publish_requested',{sessionId:c.session.id,revisionId:selected.revision.id,patchDigest:selected.patchDigest,serverId:server.id,repository,branch,files:files.map(f=>({path:f.path,sha256:f.sha256})),promptDigest:createHash('sha256').update(prompt).digest('hex')});
      await vscode.commands.executeCommand('agentStudio.chat.focus');await s.send(prompt);return;
    }
    const names={add:COMMANDS.mcpAdd,connect:COMMANDS.mcpConnect,disconnect:COMMANDS.mcpDisconnect,credential:COMMANDS.mcpCredential,signIn:COMMANDS.mcpSignIn,configure:COMMANDS.mcpConfigure,classify:COMMANDS.mcpClassify,toggle:COMMANDS.mcpToggle,remove:COMMANDS.mcpRemove,import:COMMANDS.mcpImport};
    await vscode.commands.executeCommand(names[action]);
  }});context.subscriptions.push(toolsDashboard,vscode.commands.registerCommand(COMMANDS.tools,()=>runOp(s,()=>toolsDashboard.open())));
  const mcpEvents = new Set<string>();
  const refreshMcp = () => {
    initializeMcp();
    const event = s.events.at(-1);
    if (event?.payload.kind.startsWith("mcp.") && !mcpEvents.has(event.id)) {
      if (mcpEvents.size >= 4096) mcpEvents.clear();
      mcpEvents.add(event.id); void mcpTree.refresh();
    }
  };

  const status = vscode.window.createStatusBarItem("agentStudio.mode", vscode.StatusBarAlignment.Right, 100);
  status.name = "Agent Studio Mode";
  const refreshStatus = () => {
    const v = statusBarText(s);
    status.text = v.text;
    status.tooltip = v.tooltip;
    status.command = v.command;
  };
  refreshStatus();
  status.show();

  // Current model and billing class; opens the model picker. Hidden unless the runtime speaks protocol v3.
  const modelStatus = vscode.window.createStatusBarItem("agentStudio.model", vscode.StatusBarAlignment.Right, 99);
  modelStatus.name = "Agent Studio Model";
  modelStatus.command = COMMANDS.selectModel;
  const refreshModelStatus = () => {
    if (!s.modelsSupported) {
      modelStatus.hide();
      return;
    }
    modelStatus.text = modelStatusText(s.binding, s.models);
    modelStatus.tooltip = modelStatusTooltip(s.binding, s.connections);
    modelStatus.show();
  };
  refreshModelStatus();

  /** Runs a model flow, then re-reads connections/models so the status bar and sidebar stay current. */
  const modelOp = <T>(op: () => Promise<T>) => runOp(s, async () => {
    try{await s.refreshSharedModels();}catch{modelUi.warn("Shared API settings could not fully refresh. You can remove a connection or retry here; model requests remain blocked until synchronization succeeds.");}
    try {
      return await op();
    } finally {
      if (s.modelsSupported) await s.refreshModelCaches().catch(() => {});
    }
  });

  let settingsOpen=false;
  context.subscriptions.push(
    vscode.commands.registerCommand("agentStudio.modelSettings",()=>modelOp(async()=>{
      if(settingsOpen)return;settingsOpen=true;
      try{const scope=s.selectionContext();await openModelSettings({...s.modelDeps(modelUi),sessionId:scope.session.id,current:s.binding,assertCurrent:scope.assertCurrent,setModel:(model,fallback)=>s.setModel(model,fallback),configureTasks:()=>orchestrate("create",true),progress:async run=>vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:"Agent Studio local model",cancellable:true},async(progress,token)=>{const controller=new AbortController();const disposable=token.onCancellationRequested(()=>controller.abort());if(token.isCancellationRequested)controller.abort();try{return await run(controller.signal,message=>progress.report({message}));}finally{disposable.dispose();}})});}finally{settingsOpen=false;}
    })),
    channel,
    commandOutput,
    s,
    provider,
    status,
    modelStatus,
    mcpTree,
    patchEditor,
    editController,
    workflowEditor,
    workflowOutput,
    reviewer,
    orchestration,
    agents,
    ...Object.entries(AGENT_COMMANDS).map(([name,command])=>vscode.commands.registerCommand(command,()=>runOp(s,()=>agents.run(name as keyof typeof AGENT_COMMANDS)))),
    contextEditor,
    vscode.commands.registerCommand(HARNESS_INSPECT_COMMAND, () => runOp(s, () => inspectHarness(s.harnessContext(), modelUi))),
    ...Object.entries(CONTEXT_COMMANDS).map(([name, command]) => vscode.commands.registerCommand(command, () => runOp(s, () => contextEditor.run(name as keyof typeof CONTEXT_COMMANDS)))),
    registerPopupDocuments(),
    vscode.window.registerTreeDataProvider("agentStudio.orchestrator", orchestration),
    s.onDidChange(() => orchestration.contextChanged()),
    ...Object.entries(ORCHESTRATION_COMMANDS).map(([name, command]) => vscode.commands.registerCommand(command, () => runOp(s, () => {if((projectGitBusy||agents.processing)&&!["inspect","status","pause","cancel"].includes(name))throw Error("Finish or cancel the active background agent before another task graph.");return orchestrate(name as keyof typeof ORCHESTRATION_COMMANDS);}))),
    vscode.window.registerTreeDataProvider("agentStudio.reviewer", reviewer),
    s.onDidChange(() => reviewer.contextChanged()),
    ...Object.entries(REVIEWER_COMMANDS).map(([name, command]) => vscode.commands.registerCommand(command, (findingId?: unknown) => runOp(s, () => reviewer.run(name as keyof typeof REVIEWER_COMMANDS, typeof findingId === "string" ? findingId : undefined)))),
    ...Object.entries(WORKFLOW_COMMANDS).map(([name, command]) => vscode.commands.registerCommand(command, () => runOp(s, () => {if((projectGitBusy||agents.processing)&&!["status","timeline","reviewPlan","reviewPatch"].includes(name))throw Error("Finish or cancel the active background agent before another writer.");return workflowEditor.run(name as keyof typeof WORKFLOW_COMMANDS);}))),
    ...Object.entries(PATCH_COMMANDS).map(([name, command]) => vscode.commands.registerCommand(command, (resource?:vscode.Uri) => runOp(s, () => {if((projectGitBusy||workflowEditor.processing||agents.processing)&&['apply','rollback','finalize','draft','submit','runTest'].includes(name))throw Error('Wait for the active correction before another patch mutation.');return patchEditor.run(name as keyof typeof PATCH_COMMANDS,resource);} ).finally(()=>{editController.syncReview();s.refreshView();}))),
    vscode.window.registerTreeDataProvider("agentStudio.mcp", mcpTree),
    s.onDidChange(refreshMcp),
    vscode.commands.registerCommand(COMMANDS.mcpAdd, () => mcpOp(c => c.addHttp())),
    vscode.commands.registerCommand(COMMANDS.mcpConnect, () => mcpOp(async c => {await releaseFinishedReview();await c.connect();})),
    vscode.commands.registerCommand(COMMANDS.mcpDisconnect, () => mcpOp(c => c.disconnect())),
    vscode.commands.registerCommand(COMMANDS.mcpRemove, () => mcpOp(c => c.remove())),
    vscode.commands.registerCommand(COMMANDS.mcpCredential, () => mcpOp(c => c.setCredential())),
    vscode.commands.registerCommand(COMMANDS.mcpClassify, () => mcpOp(c => c.classify())),
    vscode.commands.registerCommand(COMMANDS.mcpToggle, () => mcpOp(c => c.toggleEnabled())),
    vscode.commands.registerCommand(COMMANDS.mcpConfigure, () => mcpOp(c => c.configure())),
    vscode.commands.registerCommand(COMMANDS.mcpSignIn, () => mcpOp(c => c.signIn())),
    vscode.commands.registerCommand(COMMANDS.mcpRefreshAuth, () => mcpOp(c => c.signIn(true))),
    vscode.window.registerUriHandler({ handleUri: async uri => {
      const match = /^\/mcp-oauth\/([0-9a-f-]{36})$/.exec(uri.path);
      if (!match || !s.mcpRpc) return;
      // A callback cannot grant policy; the runtime requires the live PKCE/state/config binding.
      await mcpOp(c => c.completeOAuth(match[1]!, uri.toString(true)));
    } }),
    vscode.commands.registerCommand(COMMANDS.mcpRefresh, () => mcpTree.refresh()),
    vscode.commands.registerCommand(COMMANDS.mcpImport, () => mcpOp(async c => {
      const files = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { JSON: ["json"] }, title: "Preview MCP configuration import" });
      const uri = files?.[0]; if (!uri) return;
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > 48 * 1024) throw new Error("MCP import exceeds the 48 KiB preview transport limit.");
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > 48 * 1024) throw new Error("MCP import exceeds the preview transport limit.");
      await c.importPreview(uri.toString(), new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    })),
    s.onDidChange(refreshStatus),
    s.onDidChange(refreshModelStatus),
    vscode.window.registerWebviewViewProvider(CHAT_VIEW_ID, provider),
    ...(Object.entries(COMMANDS.setMode) as [Mode, string][]).map(([mode, id]) => vscode.commands.registerCommand(id, () => runOp(s, () => s.setMode(mode)))),
    vscode.commands.registerCommand(COMMANDS.togglePolicy, () => runOp(s, () => s.togglePolicy())),
    vscode.commands.registerCommand(COMMANDS.selectMode, () => selectMode(s)),
    vscode.commands.registerCommand(COMMANDS.showLogs, () => terminalLogs.show()),
    ...(['agentStudio.editFiles','agentStudio.editSelectedFiles'] as const).map(command=>vscode.commands.registerCommand(command,(raw:unknown)=>runOp(s,async()=>{
      if(!s.session)throw Error('Open a session before requesting file edits.');
      if(!await offerCode())return;
      const text=raw===undefined?await modelUi.input({title:'Edit project files',prompt:'Describe the change. Files are found inside the open project; project files change only after Apply.'}):raw;
      if(text===undefined)return;if(typeof text!=='string')throw Error('Enter a text editing request.');
      await editController.request(text,command==='agentStudio.editSelectedFiles');
    }))),
    vscode.commands.registerCommand('agentStudio.editHistory',()=>runOp(s,()=>editController.resume())),
    vscode.commands.registerCommand('agentStudio.editAction',(raw:unknown)=>runOp(s,async()=>{
      let request=raw;
      if(request===undefined){
        const view=editController.view();if(!view)throw new UserNotice('No edit request is selected. Request an edit or open Edit history.');
        const action=await modelUi.pick(EditAction.options.map(value=>({label:{plan:'Continue planning',retry:'Retry after setup',review:'View diff',verify:'Run verification',apply:'Apply to project files',rollback:'Roll back',cancel:'Discard or cancel edits',refresh:'Refresh saved status',fixComments:'Fix review comments',resolveComments:'Resolve reviewed comment'}[value],value})),{title:'Edit controls',placeHolder:'Choose an action for this exact edit request.'});
        if(!action)return;
        request={action,requestId:view.requestId,sessionId:view.sessionId,planRevisionId:view.planRevisionId,planDigest:view.planDigest,taskId:view.taskId,patchRevisionId:view.patchRevisionId};
      }
      const action=EditActionRequest.parse(request);s.log.write('edit_action',{action:action.action,requestId:action.requestId,revisionId:action.patchRevisionId,sessionId:action.sessionId});
      await editController.action(action);
    })),
    vscode.commands.registerCommand("agentStudio.projectActions", (raw:unknown) => runOp(s, async()=>{
      const action=raw===undefined?"taskControls":ProjectAction.parse(raw);
      if(action==='projectGit'){
        if(projectGitBusy)throw Error('Project Git setup is already open.');projectGitBusy=true;const operationId=randomUUID(),requestId=editController.view()?.requestId??null;
        try{await openProjectGit(()=>{const folders=vscode.workspace.workspaceFolders;if(folders?.length!==1||folders[0]!.uri.scheme!=='file')throw Error('Open one local project folder for Git setup.');const state=s.viewState();return {root:folders[0]!.uri.fsPath,sessionId:s.session?.id??null,trusted:vscode.workspace.isTrusted,busy:editController.busy||workflowEditor.processing||orchestration.processing||agents.processing||patchEditor.processing||!!state.activeRun||state.process?.run.state==='running'||!!state.process?.uncertain};},modelUi,event=>s.log.write('project_git',{operationId,requestId,agentId:'human-ui',modelId:null,...event}));}
        finally{projectGitBusy=false;s.refreshView();}return;
      }
      if(action==='taskContext')return agents.addContext();
      if(action==='smartTask')return agents.planTask();
      if(action==='createAgent')return agents.run('create');
      if(action==='agents')return agents.run('manage');
      if(action==='editFiles')return vscode.commands.executeCommand('agentStudio.editFiles');
      if(action==='editSelectedFiles')return vscode.commands.executeCommand('agentStudio.editSelectedFiles');
      if(action==='editHistory')return editController.resume();
      if(action==="attachContext")return contextEditor.run("attach");
      if(action==="codeTask")return vscode.commands.executeCommand(WORKFLOW_COMMANDS.createPlan);
      if(action==="multiModelTask")return configureCollaboration();
      if(action==="tools")return vscode.commands.executeCommand(COMMANDS.tools);
      if(action==="runCommand")return vscode.commands.executeCommand(COMMANDS.runIsolatedCommand);
      if(action==="processes"||action==="cancelProcess")return s.controlProcess(action==="cancelProcess");
      const controls=[
        ["Code: approve plan",WORKFLOW_COMMANDS.approvePlan],["Code: run approved plan",WORKFLOW_COMMANDS.runPlan],["Code: approve proposed scratch edits",WORKFLOW_COMMANDS.approveEdits],["Code: open diff",WORKFLOW_COMMANDS.reviewPatch],["Code: cancel task",WORKFLOW_COMMANDS.cancelTask],
        ["Autonomous: approve and run bounded plan",ORCHESTRATION_COMMANDS.autonomous],["Multi-model: approve plan",ORCHESTRATION_COMMANDS.approvePlan],["Multi-model: start",ORCHESTRATION_COMMANDS.start],["Multi-model: inspect",ORCHESTRATION_COMMANDS.inspect],["Multi-model: pause",ORCHESTRATION_COMMANDS.pause],["Multi-model: resume",ORCHESTRATION_COMMANDS.resume],["Multi-model: cancel",ORCHESTRATION_COMMANDS.cancel],["Multi-model: approve edits",ORCHESTRATION_COMMANDS.approveEdits],["Multi-model: integrate scratch",ORCHESTRATION_COMMANDS.integrate],["Multi-model: reviewer gate",ORCHESTRATION_COMMANDS.reviewerGate],["Multi-model: open diff",ORCHESTRATION_COMMANDS.reviewPatch],
        ["Patch: run verification", "agentStudio.patch.runTest"],["Patch: approve and apply exact revision","agentStudio.patch.apply"],["Patch: roll back approved revision","agentStudio.patch.rollback"],
      ];
      const selected=await modelUi.pick(controls.map(([label,command])=>({label:label!,value:command!})),{title:"Task controls",placeHolder:"Choose a step; existing scope checks and exact approvals still apply."});
      if(selected)await vscode.commands.executeCommand(selected);
    })),
    vscode.commands.registerCommand(COMMANDS.newSession, () => runOp(s, () => s.newSession())),
    vscode.commands.registerCommand(COMMANDS.runIsolatedCommand, (raw?: unknown) => runOp(s, async () => {
      // Optional chat prefill: parsed host-side from chat text only; the human still submits the argv and approves it.
      const prefill = raw === undefined ? undefined : chatCommandPrefill(raw);
      if(!await offerCode())return;
      await releaseFinishedReview();
      return s.runIsolatedCommand({
      promptArgv: async () => scripted ? scripted.takeArgv() : vscode.window.showInputBox({
        title: "Isolated command arguments",
        prompt: prefill?.prompt ?? "Enter one command with quoted arguments, or a JSON argv array. Project paths use the private /work snapshot. Shell operators are not supported; Python/Node are not installed in this sandbox.",
        placeHolder: '["/bin/busybox", "printf", "hello"]',
        ...(prefill ? { value: prefill.value } : {}),
        validateInput: commandInputError,
        ignoreFocusOut: true,
      }),
      confirm: async (detail) => {
        log.write("command.approval_requested",{sessionId:s.session?.id??null,message:detail});
        if (scripted) return scripted.takeDecision(detail);
        const answer = await ask("warn", "Approve one isolated command?", detail, "Approve Once", "Deny");
        return answer === "Approve Once" ? "approve" : answer === "Deny" ? "deny" : undefined;
      },
      recordDecision: (trace, decision) => log.write("isolated_command_decision", { ...trace, decision }),
      progress: async (run) => vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: "Running isolated command",
        cancellable: true,
      }, (_progress, cancellation) => run(cancellation)),
      showResult: (result, trace) => {
        scripted?.recordResult(result);
        log.write("isolated_command_result", {
          ...trace,
          state: result.state, exitCode: result.exitCode, cancelled: result.cancelled,
          timedOut: result.timedOut, outputExceeded: result.outputExceeded,
          stdoutBytes: Buffer.byteLength(result.stdout), stderrBytes: Buffer.byteLength(result.stderr),
        });
        commandOutput.clear();
        commandOutput.appendLine(`State ${result.state}. Exit code ${result.exitCode ?? "unavailable"}.`);
        if (result.cancelled) commandOutput.appendLine("Cancelled.");
        if (result.timedOut) commandOutput.appendLine("Time limit reached.");
        if (result.outputExceeded) commandOutput.appendLine("Output limit reached.");
        if (result.error) commandOutput.appendLine(result.error);
        if (result.stdout) { commandOutput.appendLine("\nStandard output"); commandOutput.appendLine(result.stdout); }
        if (result.stderr) { commandOutput.appendLine("\nStandard error"); commandOutput.appendLine(result.stderr); }
        for(const [stream,text]of [['stdout',result.stdout],['stderr',result.stderr]] as const){if(text)terminalLogs.appendLine(JSON.stringify({ts:new Date().toISOString(),type:'command.'+stream,level:stream==='stderr'&&result.exitCode!==0?'warn':'info',message:log.redact(text),...trace}));}
        terminalLogs.show();
      },
    });})),
    vscode.commands.registerCommand(COMMANDS.addModelConnection, () => modelOp(() => addModelConnection(s.modelDeps(modelUi)))),
    vscode.commands.registerCommand(COMMANDS.removeModelConnection, () => modelOp(() => removeModelConnection(s.modelDeps(modelUi)))),
    vscode.commands.registerCommand(COMMANDS.refreshModels, () => modelOp(() => refreshModels(s.modelDeps(modelUi)))),
    vscode.commands.registerCommand(COMMANDS.selectModel, () => modelOp(() => {
      const deps = s.modelDeps(modelUi);
      const scope = s.selectionContext();
      return selectModel({ ...deps, sessionId: scope.session.id, current: s.binding, assertCurrent: scope.assertCurrent, setModel: (model, fallback) => {
        scope.assertCurrent();
        return s.setModel(model, fallback);
      } });
    })),
    vscode.commands.registerCommand(COMMANDS.restartRuntime, async () => {
      await s.restart();
      return s.runtimeStatus.status;
    }),
    vscode.commands.registerCommand(COMMANDS.resumeHistory,()=>runOp(s,()=>s.resumeHistory())),
  );

  log.write("activated", { extensionMode: vscode.ExtensionMode[context.extensionMode], vscode: vscode.version, trusted: vscode.workspace.isTrusted });
  const started = s.start();

  if (context.extensionMode !== vscode.ExtensionMode.Test || !scripted || !scriptedModels) return undefined;
  return {
    whenStarted: () => started,
    runtimeStatus: () => s.runtimeStatus,
    statusBarText: () => status.text,
    session: () => s.session,
    events: () => s.events,
    viewState: () => s.viewState(),
    viewResolved: () => provider.resolved,
    webviewClientReady: () => provider.clientReady,
    workerPid: () => s.workerPid,
    dbPath: () => s.dbPath,
    outputLines: () => log.lines(),
    send: (text) => s.send(text),
    postWebviewMessage: (raw) => handleWebviewMessage(s, raw),
    scriptIsolatedCommand: (answer) => scripted.enqueue(answer),
    isolatedCommandPrompts: () => scripted.prompts(),
    isolatedCommandResults: () => scripted.results(),
    scriptModelUi: (answers) => scriptedModels.enqueue(answers),
    modelUiPrompts: () => scriptedModels.prompts(),
    modelUiMessages: () => scriptedModels.messages(),
    modelUiRemaining: () => scriptedModels.remaining(),
    modelStatusBarText: () => (s.modelsSupported ? modelStatus.text : ""),
    modelStatusBarTooltip: () => (s.modelsSupported ? String(modelStatus.tooltip ?? "") : ""),
    binding: () => s.binding,
    connections: () => s.connections,
    models: () => s.models,
    protocolVersion: () => s.protocolVersion,
    patchState: () => patchEditor.state(),
    patchRevisions: () => patchEditor.revisions(),
    patchComments: () => patchEditor.comments(),
    patchBusy:()=>patchEditor.processing,
    patchThreads: () => patchEditor.threadMetadata(),
    workflowState: () => workflowEditor.state(),
    workflowRefresh: () => workflowEditor.refresh(),
    reviewerState: () => reviewer.state(),
    reviewerRefresh: () => reviewer.refresh(),
    contextState: () => contextEditor.state(),
    agentsState:()=>agents.state(),
    orchestrationState: () => orchestration.state(),
    orchestrationRefresh: () => orchestration.refresh(),
    mcpState: async () => {
      const rpc = s.mcpRpc;
      if (!rpc) return { servers: [], statuses: [], tools: [] };
      return { servers: await rpc.request("mcp.servers.list", {}), statuses: await rpc.request("mcp.status.list", {}), tools: await rpc.request("mcp.tools.list", { serverId: null }) };
    },
  };
}

export async function deactivate(): Promise<void> {
  const s = studio;
  studio = undefined;
  await s?.shutdown();
}
