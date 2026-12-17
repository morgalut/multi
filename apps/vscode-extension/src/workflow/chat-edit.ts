/**
 * Chat direct-edit coordinator. A UI port over the existing runtime/patch owners, not a new writer, policy or event service.
 * The user's explicit request authorizes only bounded private generation and scratch staging (workflow.edit.request).
 * Original files change only through the existing exact PatchEditor approvals (verify -> apply/rollback/reject).
 */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { DIRECT_EDIT_PROTOCOL_VERSION, PatchPath, type PatchView, type WorkflowPlanView, type WorkflowTask } from "@agent-studio/contracts";
import { requireWriterSession } from "../safety-command.js";
import { ScopeSelectionError } from "./project-scope.js";
import { RpcRequestError } from "../rpc-client.js";
import type { ModelUi } from "../model-commands.js";
import type { PatchEditor } from "../comments/editor.js";
import type { EditActionRequest, EditView, EditAnchor } from "../webview/messages.js";
import type { WorkflowContext } from "./editor.js";

export const DIRECT_EDIT_VERSION = DIRECT_EDIT_PROTOCOL_VERSION;
export const EDIT_BUDGET = Object.freeze({ maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 120000, maxEdits: 8, maxRounds: 1 as const });
export const OBSERVE = Object.freeze({ deadlineMs: 430000, maxPolls: 1720, maxFailedReads: 8, delayMs: 250 });
type Record_ = { plan: WorkflowPlanView; task: WorkflowTask };
export interface ChatEditDeps {
  readonly prepareRetry?:()=>Promise<void>;
  readonly continuePlanning?: (instruction:string)=>Promise<void>;
  readonly context: () => Promise<WorkflowContext>;
  readonly readContext?:()=>Promise<WorkflowContext>;
  readonly externalBusy?:()=>boolean;
  readonly currentSessionId: () => string | undefined;
  readonly chooseFiles: (instruction:string,manual:boolean,report?:(detail:string)=>void) => Promise<string[] | undefined>;
  readonly estimate?: (model:NonNullable<WorkflowContext["model"]>) => {text:string;limited:boolean};
  readonly patch: Pick<PatchEditor, "run" | "openRevision" | "state" | "addFileComment">;
  readonly revise?: (revisionId:string,patchDigest:string)=>Promise<Record_|undefined>;
  readonly ui: ModelUi;
  readonly changed: () => void;
  readonly redact: (text: string) => string;
  /** Test seam only: monotonic clock and delay. */
  readonly timing?: { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> };
}
const ANCHOR = ["requestId", "sessionId", "planRevisionId", "planDigest", "taskId", "patchRevisionId"] as const;
/** Codes proving the worker refused before any effect; anything else (lost response, internal) is an unknown outcome. */
const UNCERTAIN_REMOTE = new Set(["UNKNOWN_OUTCOME", "INTERNAL", "PERSISTENCE_UNAVAILABLE", "PROTOCOL_ERROR"]);
const definite = (e: unknown) => e instanceof RpcRequestError && (e.kind === "invalid_params" || e.kind === "capacity" || e.kind === "remote" && !UNCERTAIN_REMOTE.has(e.code));
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
/** Schema failures (e.g. a discovered file list) carry a JSON issue dump; show the first issue instead. */
function reason(e: unknown): string {
  const issues = e instanceof Error && e.name === "ZodError" ? (e as Error & { issues?: unknown }).issues : undefined;
  const first = Array.isArray(issues) ? issues[0] as { message?: unknown; path?: unknown } | undefined : undefined;
  if (!first) return message(e);
  const where = Array.isArray(first.path) && first.path.length ? ` at ${first.path.join(".")}` : "";
  return `Invalid project file list${where}: ${typeof first.message === "string" ? first.message : "rejected"}.`;
}
const AUTO_HINT = "Name the file, e.g. 'create tictactoe.html', or use Choose files.";
const MANUAL_HINT = "Use Choose files again and select 1-8 files inside the project.";
/** Only typed file discovery/selection refusals get a file hint; runtime, model, mode, context and IO errors do not. */
const fileSelectionFailure = (e: unknown) => e instanceof ScopeSelectionError || e instanceof SyntaxError || e instanceof Error && e.name === "ZodError";
const cut = (text: string, max: number) => { let out = ""; for (const ch of text) { if (out.length + ch.length > max) break; out += ch; } return out; };
function verification(view: PatchView | null): EditView["verification"] {
  if (!view || view.tests.length === 0) return "not_run";
  if (view.tests.some(t => t.state === "failed")) return "failed";
  return view.tests.every(t => t.state === "passed") ? "passed" : "pending";
}

export class ChatEditController {
  private current: EditView | null = null;
  private operating = false;
  private observing = false;
  private disposed = false;
  private observation = 0;
  private unsent: string | null = null;
  private correction:{requestId:string;taskId:string;planRevisionId:string}|null=null;
  constructor(private readonly deps: ChatEditDeps) {}
  get busy(): boolean { return this.operating || this.observing; }
  /** The card for the current session only; a foreign session sees nothing. */
  view(): EditView | null { return this.current && this.current.sessionId === this.deps.currentSessionId() ? { ...this.current, busy: this.busy } : null; }
  collaborationSeed(anchor:EditAnchor):{instruction:string;scope:string[]}{
    const view=this.view();
    if(!view||ANCHOR.some(key=>view[key]!==anchor[key]))throw Error('This failed edit card changed. Review the current card before choosing two models.');
    if(this.busy||view.uncertain||!['failed','refused'].includes(view.state))throw Error('Finish or reconcile the current edit before configuring two models.');
    return {instruction:view.instruction,scope:[...view.paths]};
  }
  dispose(): void { this.disposed = true; this.observation++; this.current = null; }

  /** Explicit chat edit request: pick bounded scope, then one private generation/staging request. Never resent automatically. */
  async request(text: string, manual=false): Promise<void> {
    const instruction = text.trim();
    if (!instruction || instruction.length > 4096) throw new Error("Describe the edit in 1-4096 characters.");
    const prior = this.view();
    if (this.operating || this.observing || prior && (prior.uncertain || ["requesting", "generating", "staging"].includes(prior.state))) throw new Error("Finish, cancel or refresh the current edit request first.");
    if(this.disposed)throw Error('This editing controller is closed.');
    const requestId=randomUUID(),startedAt=new Date().toISOString(),previous=this.current;
    let sent=false, context:WorkflowContext|undefined, validatedPaths:string[]=[], estimateText:string|undefined;
    try{await this.exclusive(async () => {
      const c = await this.writer();context=c;
      if ((c.version ?? 0) < DIRECT_EDIT_VERSION) throw new Error("Direct file editing requires runtime protocol v14. Restart Agent Studio to update the runtime.");
      c.editorDigest();
      const model = c.modelDigest && c.model ? { model: c.model, modelDigest: c.modelDigest } : await c.request("workflow.model", { sessionId: c.session.id });
      c.assertCurrent();
      const estimate=model.model?this.deps.estimate?.(model.model):undefined;
      estimateText=estimate?.text;
      if(estimate?.limited)throw Error(`The selected model cannot fit this task’s bounded context/output reservation. Use two models to split the work, reduce scope or choose a larger model.\n${estimate.text}`);
      if(!manual)this.set({requestId,sessionId:c.session.id,planRevisionId:null,planDigest:null,taskId:null,patchRevisionId:null,instruction:this.deps.redact(instruction),paths:[],model:cut(model.model?`${model.model.providerKind}/${model.model.modelId}`:'selected model',256),...(estimateText?{estimate:cut(estimateText,4096)}:{}),state:'locating',busy:true,stale:false,uncertain:false,editCount:0,verification:'not_run',testsRequired:true,error:null,startedAt,progressStartedAt:startedAt,progressDetail:estimate?cut(estimate.text,512):'Finding relevant files in the open project'});
      const picked = await this.deps.chooseFiles(instruction,manual,detail=>{if(this.current?.requestId===requestId)this.patchView({progressDetail:cut(this.deps.redact(detail),512)});});
      if (!picked) {this.current=previous;this.notify();return;}
      if(this.disposed)throw Error('This editing controller is closed.');
      const paths = [...picked];
      if (paths.length < 1 || paths.length > 8 || new Set(paths).size !== paths.length || paths.some(p => !PatchPath.safeParse(p).success)) throw new ScopeSelectionError("Choose 1-8 unique files inside the workspace.");
      validatedPaths=paths;
      c.assertCurrent();
      c.editorDigest(); // Refuses unsaved files. Opening or closing a clean file is harmless: content is read later, from the Git snapshot.
      const args = { sessionId: c.session.id, requestId, expectedModelDigest: model.modelDigest, instruction, scope: paths, acceptance: [cut(`Only the selected files change, as the user asked: ${instruction}`, 1024)], budget: { ...EDIT_BUDGET }, verification: "required" as const };
      sent=true;
      // Keep the request id before sending, so a lost response can be reconciled read-only.
      this.set({ requestId: args.requestId, sessionId: c.session.id, planRevisionId: null, planDigest: null, taskId: null, patchRevisionId: null, instruction: this.deps.redact(instruction), paths, startedAt,progressStartedAt:new Date().toISOString(),progressDetail:'Preparing the scoped editing request', model: cut(model.model ? `${model.model.providerKind}/${model.model.modelId}` : "default", 256), ...(estimateText?{estimate:cut(estimateText,4096)}:{}),state: "requesting", busy: true, stale: false, uncertain: false, editCount: 0, verification: "not_run", testsRequired: true, error: null });
      let record: Record_;
      try { record = await c.request("workflow.edit.request", args); }
      catch (error) {
        if (definite(error)) { this.patchView({ state: "refused", error: message(error) }); throw error; }
        this.patchView({ state: "unknown", uncertain: true, error: "The edit request outcome is unknown. Use Refresh to check it; it was not resent." });
        return;
      }
      this.adopt(record);
    });}catch(error){
      if(!sent){this.current=previous;this.failBeforeSend(requestId,context,instruction,validatedPaths,error,fileSelectionFailure(error)?manual?MANUAL_HINT:AUTO_HINT:null);}
      throw error;
    }
    await this.observe();
  }

  async commentFile(anchor:EditAnchor,path:string):Promise<void>{
    const view=this.view();if(!view||ANCHOR.some(key=>view[key]!==anchor[key]))throw Error('This file review card changed. Open the current diff again.');
    if(this.busy||this.deps.externalBusy?.()||view.uncertain||view.stale||!view.patchRevisionId||!['review_pending','changes_requested'].includes(view.state))throw Error('Finish or reconcile this edit before adding a review comment.');
    await this.exclusive(async()=>{const patch=await this.open(view.patchRevisionId!,false);if(!patch.revision.files.some(file=>file.path===path))throw Error('This file is outside the displayed revision.');await this.deps.patch.addFileComment(view.patchRevisionId!,path);this.selected(view.patchRevisionId!);});
  }
  /** Project a review action taken from the diff editor onto the matching card. */
  syncReview():void{const id=this.current?.patchRevisionId;if(id&&this.deps.patch.state().selected?.revision.id===id)this.selected(id);}
  adoptCorrection(record:Record_):void{
    const t=record.task,p=record.plan;
    if(t.sessionId!==this.deps.currentSessionId()||p.revision.sessionId!==t.sessionId||t.planRevisionId!==p.revision.id||t.planDigest!==p.planDigest||!t.patchRevisionId||t.state!=='review_pending')throw Error('Correction result no longer matches this session and revision.');
    this.correction={requestId:t.approvalId,taskId:t.id,planRevisionId:p.revision.id};this.unsent=null;
    this.set({requestId:t.approvalId,sessionId:t.sessionId,planRevisionId:p.revision.id,planDigest:p.planDigest,taskId:t.id,patchRevisionId:t.patchRevisionId,instruction:this.deps.redact(p.revision.instruction),paths:[...p.revision.scope],model:cut(`${t.model.providerKind}/${t.model.modelId}`,256),state:t.state,busy:this.busy,stale:false,uncertain:false,editCount:t.editCount,verification:'not_run',testsRequired:true,error:null,startedAt:t.startedAt,progressDetail:'Revised diff ready; review feedback and verify before exact Apply'});
  }
  async action(input: EditActionRequest): Promise<void> {
    const view = this.view();
    if (!view || ANCHOR.some(key => view[key] !== input[key])) throw new Error("This edit card is out of date. Refresh it before acting.");
    if(this.deps.externalBusy?.()&&!['refresh','review'].includes(input.action))throw Error('Wait for the active correction or orchestration before another review action.');
    if(input.action==='plan'||input.action==='retry'){
      if(this.busy||view.uncertain||view.taskId!==null||!['failed','refused'].includes(view.state))throw Error('Only a retained request with no dispatched task can be planned or explicitly retried.');
      if(input.action==='plan'){if(!this.deps.continuePlanning)throw Error('Planning recovery is unavailable.');await this.deps.continuePlanning(view.instruction);return;}
      await this.deps.prepareRetry?.();await this.request(view.instruction);return;
    }
    if(view.requestId===this.unsent){if(input.action==='refresh'){this.deps.ui.info('This request failed before it was sent. Review the retained error and send a new request after fixing its cause.');return;}throw Error('This edit request was never sent, so there is nothing to act on. Request the edit again.');}
    if(input.action==='fixComments')return this.exclusive(async()=>{
      if(view.uncertain||view.stale||!view.patchRevisionId||!['review_pending','changes_requested'].includes(view.state)||!this.deps.revise)throw Error('Open the current review diff before fixing comments.');
      const patch=await this.open(view.patchRevisionId,false);const corrected=await this.deps.revise(view.patchRevisionId,patch.patchDigest);if(corrected)this.adoptCorrection(corrected);
    });
    if(input.action==='resolveComments')return this.exclusive(async()=>{if(view.uncertain||view.stale||!view.patchRevisionId)throw Error('Open the current review before resolving comments.');await this.open(view.patchRevisionId,false);await this.deps.patch.run('resolveComment');this.selected(view.patchRevisionId);});
    if (input.action === "refresh") return this.exclusive(() => this.refresh(view));
    if (view.uncertain && input.action !== "review") throw new Error("The edit request outcome is unknown. Refresh it before any change.");
    if (input.action === "cancel") return this.exclusive(() => this.cancel(view), true);
    if (this.observing) throw new Error("Wait for the edit to finish staging, or cancel it.");
    if (!view.patchRevisionId || !view.taskId) throw new Error("No staged diff is available for this edit yet.");
    const revisionId = view.patchRevisionId;
    if (input.action === "review") return this.exclusive(async () => { await this.open(revisionId); });
    return this.exclusive(async () => {
      const c = await this.writer(); this.sameSession(c, view);
      const record = await this.lookup(c, view.requestId);
      if (!record || record.task.id !== view.taskId || record.task.patchRevisionId !== revisionId || record.plan.planDigest !== view.planDigest) throw new Error("The edit request no longer matches this card. Refresh it.");
      if (input.action === "verify") return this.verify(c, revisionId);
      if (input.action === "apply") return this.apply(c, revisionId);
      return this.rollback(c, revisionId);
    });
  }

  /** Explicit resume from persisted task history; adopts metadata only, never regenerates or resends. */
  async resume(): Promise<void> {
    if (this.operating || this.observing) throw new Error("Finish the current edit operation first.");
    let running = false;
    await this.exclusive(async () => {
      const c = await (this.deps.readContext??this.deps.context)(); c.assertCurrent();
      const taskId = await this.pickTask(c); if (!taskId) return;
      const task = await c.request("workflow.task.get", { sessionId: c.session.id, taskId }); c.assertCurrent();
      if (task.sessionId !== c.session.id) throw new Error("That task belongs to another session.");
      const plan=await c.request('workflow.plan.get',{sessionId:c.session.id,planRevisionId:task.planRevisionId});c.assertCurrent();
      if(plan.revision.sessionId!==c.session.id||task.planDigest!==plan.planDigest)throw Error('The saved workflow task and plan do not match this session.');
      const record={plan,task};this.correction={requestId:task.approvalId,taskId:task.id,planRevisionId:plan.revision.id};
      this.set({ requestId: task.approvalId, sessionId: c.session.id, planRevisionId: null, planDigest: null, taskId: null, patchRevisionId: null, instruction: this.deps.redact(cut(record.plan.revision.instruction, 4096)), paths: [...record.plan.revision.scope], model: cut(`${record.plan.revision.model.providerKind}/${record.plan.revision.model.modelId}`, 256), state: "unknown", busy: false, stale: false, uncertain: false, editCount: 0, verification: "not_run", testsRequired: true, error: null });
      this.adopt(record); running = record.task.state === "running";
      if (!running) await this.showReady(c, record.task);
    });
    if (running) await this.observe();
  }

  // ---------------------------------------------------------------------------------------------------------------
  private async writer(): Promise<WorkflowContext> {
    const c = await this.deps.context(); c.assertCurrent();
    requireWriterSession(c.session, "Switch to CODE mode to edit files.");
    return c;
  }
  private sameSession(c: WorkflowContext, view: EditView): void { if (c.session.id !== view.sessionId) throw new Error("This edit belongs to another session."); }
  private async exclusive<T>(work: () => Promise<T>, duringObservation = false): Promise<T> {
    if (this.operating || this.observing && !duringObservation) throw new Error("Another edit operation is in progress.");
    this.operating = true; this.notify();
    try { return await work(); } finally { this.operating = false; this.notify(); }
  }
  private failBeforeSend(requestId: string, c: WorkflowContext | undefined, instruction: string, paths: string[], error: unknown, hint: string | null): void {
    const prior = this.current;
    if (prior && prior.requestId !== this.unsent && (prior.taskId !== null || prior.uncertain || !["failed", "refused"].includes(prior.state))) return;
    const sessionId = c?.session.id ?? this.deps.currentSessionId();
    if (!sessionId) return;
    const tail = hint ? ` ${hint}` : "";
    const text = cut(this.deps.redact(reason(error)), 1024 - tail.length) + tail;
    this.unsent = requestId;
    this.set({ requestId, sessionId, planRevisionId: null, planDigest: null, taskId: null, patchRevisionId: null, instruction: this.deps.redact(instruction), paths, model: cut(c?.model ? `${c.model.providerKind}/${c.model.modelId}` : "default", 256), state: definite(error) ? "refused" : "failed", busy: false, stale: false, uncertain: false, editCount: 0, verification: "not_run", testsRequired: false, error: text });
  }
  private notify(): void { if (!this.disposed) this.deps.changed(); }
  private set(view: EditView): void { if (this.disposed) return; this.current = view; this.notify(); }
  private patchView(change: Partial<EditView>): void { if (this.current) this.set({ ...this.current, ...((change.state&&change.state!==this.current.state)||(change.progressDetail&&change.progressDetail!==this.current.progressDetail)?{progressStartedAt:new Date().toISOString()}:{}), ...change, ...(change.error ? { error: cut(this.deps.redact(change.error), 1024) } : {}) }); }
  private adopt(record: Record_): void {
    const t = record.task;
    const state = t.state === "running" ? (t.editsDigest ? "staging" : "generating") : t.state;
    this.patchView({ planRevisionId: record.plan.revision.id, planDigest: record.plan.planDigest, taskId: t.id, patchRevisionId: t.patchRevisionId, state, progressDetail:state==='generating'?'Model generating proposed file changes':state==='staging'?'Capturing the immutable review diff':state==='review_pending'?'Review the proposed changes before verification and Apply':`Task ${state}`, editCount: t.editCount, uncertain: false, stale: false, error: t.error ? t.error.message : null });
  }
  private async lookup(c: WorkflowContext, requestId: string): Promise<Record_ | null> {
    let record:Record_|null;
    const correction=this.correction;
    if(correction?.requestId===requestId){const task=await c.request('workflow.task.get',{sessionId:c.session.id,taskId:correction.taskId});c.assertCurrent();const plan=await c.request('workflow.plan.get',{sessionId:c.session.id,planRevisionId:correction.planRevisionId});c.assertCurrent();if(task.planRevisionId!==plan.revision.id||task.planDigest!==plan.planDigest)throw Error('Correction plan and task changed.');record={task,plan};}
    else record=await c.request("workflow.edit.get", { sessionId: c.session.id, requestId }); c.assertCurrent();
    if (record && (record.task.sessionId !== c.session.id || record.task.approvalId !== requestId)) throw new Error("Runtime returned a foreign edit record.");
    return record;
  }
  /** Read-only observation by workflow.edit.get only: monotonic deadline, bounded polls, no mutation retry. */
  private async observe(): Promise<void> {
    const view = this.current; if (!view || view.uncertain || !["generating", "staging"].includes(view.state)) return;
    const token = ++this.observation, now = this.deps.timing?.now ?? (() => performance.now()), sleep = this.deps.timing?.sleep ?? (ms => delay(ms));
    const deadline = now() + OBSERVE.deadlineMs; let failed = 0; this.observing = true; this.notify();
    try {
      for (let poll = 0; poll < OBSERVE.maxPolls && now() < deadline; poll++) {
        await sleep(OBSERVE.delayMs);
        if (this.disposed || token !== this.observation || this.current?.requestId !== view.requestId) return;
        let c: WorkflowContext, record: Record_ | null;
        try { c = await (this.deps.readContext??this.deps.context)(); c.assertCurrent(); this.sameSession(c, view); record = await this.lookup(c, view.requestId); failed = 0; }
        catch (error) {
          // One missed read proves nothing about the edit. A different session does.
          if (++failed < OBSERVE.maxFailedReads && this.deps.currentSessionId() === view.sessionId) continue;
          if (token === this.observation) this.patchView({ stale: true, error: `Stopped watching this edit: ${message(error)} Refresh to check it.` }); return; }
        if (this.disposed || token !== this.observation) return;
        // Null after a known record is not proof of cancellation.
        if (!record) { this.patchView({ uncertain: true, state: "unknown", error: "The runtime has no record of this request. Refresh to check it; it was not resent." }); return; }
        this.adopt(record);
        if (record.task.state !== "running") { await this.showReady(c, record.task); return; }
      }
      this.patchView({ error: "Still running after the watch window. Refresh to check it." });
    } finally { if (token === this.observation) { this.observing = false; this.notify(); } }
  }
  private async showReady(c: WorkflowContext, task: WorkflowTask): Promise<void> {
    if (task.state !== "review_pending" || !task.patchRevisionId) return;
    c.assertCurrent();
    try { await this.open(task.patchRevisionId, "all"); } catch (error) { this.patchView({ error: `Diff ready but could not be opened: ${message(error)}` }); }
  }
  /** Opens the real immutable native diff for exactly this revision and refuses any other native selection. */
  private async open(revisionId: string, showDiff: boolean|"all" = true): Promise<PatchView> {
    await this.deps.patch.openRevision(revisionId, showDiff);
    return this.selected(revisionId);
  }
  private selected(revisionId: string): PatchView {
    const view = this.deps.patch.state().selected;
    if (!view || view.revision.id !== revisionId) throw new Error("The patch review selection changed. Refresh this edit before acting.");
    this.patchView({ reviewBlockers:this.deps.patch.state().blockingComments??0, verification: verification(view), testsRequired: view.revision.requiredTests.length > 0, changeKind: view.revision.files.some(file => file.afterHash === null) ? "delete" : view.revision.files.every(file => file.beforeHash === null) ? "create" : "update", ...(["applied", "rolled_back", "rejected"].includes(view.state) ? { state: view.state === "rejected" ? "discarded" : view.state } : {}) });
    return view;
  }
  private async verify(c: WorkflowContext, revisionId: string): Promise<void> {
    const view = await this.open(revisionId, false);
    if (view.state !== "review_pending") throw new Error(`This diff is ${view.state}; it cannot be verified.`);
    this.patchView({progressDetail:"Verification requested: waiting for command input, approval or result"});
    c.assertCurrent(); await this.deps.patch.run("runTest"); this.selected(revisionId);
  }
  private async apply(c: WorkflowContext, revisionId: string): Promise<void> {
    let view = await this.open(revisionId, false);
    if (view.state !== "review_pending") throw new Error(`This diff is ${view.state}; it cannot be applied.`);
    if((this.deps.patch.state().blockingComments??0)>0){await this.deps.patch.run('apply');this.selected(revisionId);return;}
    if (verification(view) === "failed") throw new Error("Verification failed. The original files were not changed.");
    if (verification(view) !== "passed") {
      this.patchView({progressDetail:"Verification requested: waiting for command input, approval or result"});
      // One click continues with the suggested check; its exact command is still approved in its own dialog.
      c.assertCurrent(); await this.deps.patch.run("runTest", undefined, true); view = this.selected(revisionId);
      if (verification(view) !== "passed") { this.deps.ui.warn("The required verification has not passed. The original files were not changed."); return; }
    }
    c.assertCurrent(); view = await this.open(revisionId, false);
    if (view.state !== "review_pending" || verification(view) !== "passed") throw new Error("The diff changed before applying. The original files were not changed.");
    this.patchView({progressDetail:"Waiting for exact source Apply approval and completion"});
    await this.deps.patch.run("apply");
    const after = this.selected(revisionId);
    this.patchView({ state: after.state === "applied" ? "applied" : this.current?.state ?? "review_pending" });
    if (after.state !== "applied") this.deps.ui.info("Apply was not approved. The original files were not changed.");
  }
  private async rollback(c: WorkflowContext, revisionId: string): Promise<void> {
    const view = await this.open(revisionId, false);
    if (view.state !== "applied") throw new Error("Only an applied edit can be rolled back.");
    this.patchView({progressDetail:"Waiting for exact rollback approval and completion"});
    c.assertCurrent(); await this.deps.patch.run("rollback");
    const after = this.selected(revisionId); if (after.state === "rolled_back") this.patchView({ state: "rolled_back" });
  }
  private async cancel(view: EditView): Promise<void> {
    const c = await (this.deps.readContext??this.deps.context)(); c.assertCurrent(); this.sameSession(c, view);
    const record = await this.lookup(c, view.requestId);
    if (!record || record.task.id !== view.taskId) throw new Error("The edit request no longer matches this card. Refresh it.");
    if (record.task.state === "running") {
      this.observation++; this.observing = false; // stop watching first; cancel the exact owned task only
      try {
        const task = await c.request("workflow.task.cancel", { sessionId: c.session.id, taskId: record.task.id }); c.assertCurrent();
        this.adopt({ plan: record.plan, task });
      } catch (error) { void this.observe(); throw error; } // still running: keep watching it
      return;
    }
    if (record.task.state === "review_pending" && record.task.patchRevisionId) {
      // workflow.task.cancel is a no-op here: discard by rejecting the exact immutable revision (writer pin required).
      const w = await this.writer(); this.sameSession(w, view);
      const patch = await this.open(record.task.patchRevisionId, false);
      if (patch.state === "applied") throw new Error("This edit is applied. Use Roll back instead.");
      if (patch.state !== "review_pending") { this.patchView({ state: patch.state }); return; }
      await this.deps.patch.run("reject");
      const after = this.selected(record.task.patchRevisionId); this.patchView({ state: after.state === "rejected" ? "discarded" : this.current?.state ?? "review_pending" });
      return;
    }
    this.adopt(record);
  }
  /** Read-only: edit.get plus patch.get; never a model replay or resend. */
  private async refresh(view: EditView): Promise<void> {
    const c = await (this.deps.readContext??this.deps.context)(); c.assertCurrent(); this.sameSession(c, view);
    const record = await this.lookup(c, view.requestId);
    if (!record) {
      // A definite pre-task refusal has no durable task to reconcile. Preserve its cause.
      if (view.state === "refused" && !view.uncertain && !view.taskId) return;
      this.patchView({ state: view.taskId ? view.state : "unknown", error: "No runtime record for this request yet. Nothing was resent; refresh again later." }); return;
    }
    if (view.taskId && record.task.id !== view.taskId) throw new Error("The edit request no longer matches this card.");
    this.adopt(record);
    if (record.task.patchRevisionId) { const patch = await c.request("patch.get", { sessionId: c.session.id, revisionId: record.task.patchRevisionId }); c.assertCurrent(); this.patchView({ verification: verification(patch), ...(patch.state !== "review_pending" ? { state: patch.state === "rejected" ? "discarded" : patch.state,stale:patch.state==='superseded' } : {}) }); }
    if (record.task.state === "running") void this.observe();
  }
  private async pickTask(c: WorkflowContext): Promise<string | undefined> {
    let cursor: string | null = null; const seen = new Set<string>();
    for (let page = 0; page < 128; page++) {
      const result: { items: WorkflowTask[]; nextCursor: string | null } = await c.request("workflow.task.list", { sessionId: c.session.id, afterId: cursor, limit: 16 }); c.assertCurrent();
      const items: Array<{ label: string; description?: string; detail?: string; value: { kind: "item"; id: string } | { kind: "next" } }> = result.items.filter(t => t.sessionId === c.session.id).map(t => ({ label: t.id, description: t.state, detail: `${t.editCount} edit(s), started ${t.startedAt}`, value: { kind: "item", id: t.id } }));
      if (result.nextCursor !== null) items.push({ label: "Next page", description: "Older tasks", value: { kind: "next" } });
      const picked = await this.deps.ui.pick(items, { title: "Resume an edit or review correction", placeHolder: "Select a persisted task. Nothing is regenerated or resent." });
      if (!picked) return undefined;
      if (picked.kind === "item") return picked.id;
      if (result.nextCursor === null || seen.has(result.nextCursor)) throw new Error("Task history cursor did not advance.");
      seen.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw new Error("Task history exceeded its page limit.");
  }
}
