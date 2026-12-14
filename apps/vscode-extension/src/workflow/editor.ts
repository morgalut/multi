/** Native plan/task controls. Privileged source application stays in the existing patch editor. */
import * as vscode from "vscode";
import { setTimeout as delay } from "node:timers/promises";
import { PatchPath, type ModelBinding, type Session, type WorkflowPlanView, type WorkflowTask } from "@agent-studio/contracts";
import type { RuntimeRequester } from "../rpc-client.js";
import type { ModelUi } from "../model-commands.js";
import { editorStateDigest } from "../comments/controls.js";
import { assertWorkflowPlanApproval, assertWorkflowEditApproval, confirmWorkflowAction, collectGuardedPages, formatWorkflowPlan, type WorkflowActionContext } from "./controls.js";

export const WORKFLOW_COMMANDS = {
  createPlan: "agentStudio.workflow.createPlan", reviewPlan: "agentStudio.workflow.reviewPlan", approvePlan: "agentStudio.workflow.approvePlan",
  runPlan: "agentStudio.workflow.runPlan", approveEdits: "agentStudio.workflow.approveEdits", cancelTask: "agentStudio.workflow.cancelTask",
  resumeTask: "agentStudio.workflow.resumeTask", status: "agentStudio.workflow.status", timeline: "agentStudio.workflow.timeline", reviewPatch: "agentStudio.workflow.reviewPatch",
} as const;
export interface WorkflowContext extends WorkflowActionContext {
  readonly version?: number;
  readonly session: Session;
  readonly workspaceRoot: string;
  readonly model: ModelBinding | null;
  readonly modelDigest?: string;
  readonly request: RuntimeRequester["request"];
}
const SCHEME = "agentstudio-plan";
const DEFAULT_BUDGET = Object.freeze({ maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 30000, maxEdits: 8, maxRounds: 1 });
function scopeFrom(text: string): string[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value) || value.length < 1 || value.length > 8 || value.some(p => !PatchPath.safeParse(p).success) || new Set(value).size !== value.length) throw new Error("Enter a JSON array of 1–8 unique portable relative paths.");
  return value as string[];
}
function requireWriter(c: WorkflowContext): void {
  c.assertCurrent();
  if (c.session.status !== "active" || !["CODE", "ORCHESTRATOR"].includes(c.session.mode)) throw new Error("Switch to CODE before approving a plan or executing a task.");
}
export class WorkflowEditor implements vscode.Disposable {
  private plan: WorkflowPlanView | undefined;
  private task: WorkflowTask | undefined;
  private busy = false;
  private readonly documents = new Map<string, string>();
  private readonly provider: vscode.Disposable;
  constructor(private readonly context: () => WorkflowContext, private readonly ui: ModelUi, private readonly handoff: (revisionId: string) => Promise<void>, private readonly output: vscode.OutputChannel, private readonly timeline: () => readonly { payload: { kind: string } }[], private readonly requestReviewComment?: (revisionId:string,paths:readonly string[])=>Promise<void>) {
    this.provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => {
      const content = this.documents.get(uri.toString()); if (content === undefined) throw new Error("Open this immutable plan again."); return content;
    } });
  }
  get processing():boolean{return this.busy||this.task?.state==='running';}
  state(): { plan: WorkflowPlanView | null; task: WorkflowTask | null } { return { plan: this.plan ?? null, task: this.task ?? null }; }
  /** Shared model/editor pin for the chat editing UI; no approval, inference or mutation. */
  async editContext(): Promise<WorkflowContext> {const c=await this.checkedContext();c.editorDigest();return c;}
  /** Trusted selected-finding handoff reuses these exact approval and execution controls. */
  async adoptPlan(view: WorkflowPlanView): Promise<void> {
    if (this.busy) throw new Error("Wait for the current workflow operation before opening a correction plan.");
    const c = await this.checkedContext(); c.assertCurrent(); c.editorDigest();
    if (view.revision.sessionId !== c.session.id || view.revision.workspaceId !== c.session.workspaceId || view.revision.modelDigest !== c.modelDigest) throw new Error("Correction plan belongs to a changed workflow context.");
    this.plan = await c.request("workflow.plan.get", { sessionId: c.session.id, planRevisionId: view.revision.id });
    c.assertCurrent(); this.task = undefined;
  }
  private async checkedContext(): Promise<WorkflowContext> {
    const c = this.context();
    c.assertCurrent();
    const effective = await c.request("workflow.model", { sessionId: c.session.id });
    c.assertCurrent();
    return { ...c, model: effective.model, modelDigest: effective.modelDigest, editorDigest: () => {
      c.assertCurrent();
      const docs = vscode.workspace.textDocuments.filter(d => {
        if ([SCHEME, "agentstudio-review"].includes(d.uri.scheme)) return false;
        return d.isUntitled ? d.isDirty : d.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === c.workspaceRoot;
      });
      return editorStateDigest(docs.map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
    } };
  }
  async run(name: keyof typeof WORKFLOW_COMMANDS): Promise<void> {
    // Cancellation and status must remain available while a generation/progress operation is pending.
    if (name === "cancelTask") { await this.cancel(); return; }
    if (name === "status") { await this.refresh(true); return; }
    if (name === "timeline") { this.showTimeline(); return; }
    if (this.busy) throw new Error("Another workflow operation is in progress. Cancel the current task or wait for it.");
    this.busy = true;
    try {
      if (name === "createPlan") await this.createPlan();
      else if (name === "reviewPlan") await this.reviewPlan();
      else if (name === "approvePlan") await this.approvePlan();
      else if (name === "runPlan") await this.runPlan();
      else if (name === "approveEdits") await this.approveEdits();
      else if (name === "resumeTask") await this.resume();
      else await this.reviewPatch();
    } finally { this.busy = false; }
  }
  private async choosePlan(): Promise<WorkflowPlanView | undefined> {
    const c = await this.checkedContext();
    let id = this.plan?.revision.sessionId === c.session.id ? this.plan.revision.id : undefined;
    if (!id) {
      id = await this.pickHistory(c, afterId => c.request("workflow.plan.list", { sessionId: c.session.id, afterId, limit: 16 }), p => ({ label: p.revision.id, description: `${p.state}; revision ${p.revision.revision}`, detail: p.revision.summary, value: p.revision.id }), "Workflow plan");
    }
    if (!id) return undefined;
    this.plan = await c.request("workflow.plan.get", { sessionId: c.session.id, planRevisionId: id }); c.assertCurrent(); return this.plan;
  }
  private async chooseTask(): Promise<WorkflowTask | undefined> {
    const c = await this.checkedContext(); let id = this.task?.sessionId === c.session.id ? this.task.id : undefined;
    if (!id) {
      id = await this.pickHistory(c, afterId => c.request("workflow.task.list", { sessionId: c.session.id, afterId, limit: 16 }), t => ({ label: t.id, description: t.state, detail: t.planDigest, value: t.id }), "Workflow task");
    }
    if (!id) return undefined;
    this.task = await c.request("workflow.task.get", { sessionId: c.session.id, taskId: id }); c.assertCurrent();
    this.plan = await c.request("workflow.plan.get", { sessionId: c.session.id, planRevisionId: this.task.planRevisionId }); c.assertCurrent(); return this.task;
  }
  private async pickHistory<T>(c: WorkflowContext, read: (afterId: string | null) => Promise<{ items: T[]; nextCursor: string | null }>, row: (item: T) => { label: string; description: string; detail: string; value: string }, title: string): Promise<string | undefined> {
    let cursor: string | null = null; const seen = new Set<string>();
    for (let page = 0; page < 128; page++) {
      c.assertCurrent(); const result = await read(cursor); c.assertCurrent();
      const choices = result.items.map(item => ({ ...row(item), value: { kind: "item" as const, id: row(item).value } }));
      const items: Array<{ label: string; description?: string; detail?: string; value: { kind: "item"; id: string } | { kind: "next" } }> = choices;
      if (result.nextCursor !== null) items.push({ label: "Next page", description: "Older persisted records", value: { kind: "next" } });
      const selected = await this.ui.pick(items, { title, placeHolder: "Select a persisted record. History reads never replay operations." });
      if (!selected) return undefined;
      if (selected.kind === "item") return selected.id;
      if (result.nextCursor === null || seen.has(result.nextCursor)) throw new Error("Workflow history cursor did not advance.");
      seen.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw new Error("Workflow history exceeded its bounded page limit.");
  }
  /** Explicit human feedback creates a new ordinary, fully approved correction workflow. */
  async fixReviewComments(revisionId:string,patchDigest:string,estimate:string):Promise<{plan:WorkflowPlanView;task:WorkflowTask}|undefined>{
    if(this.busy)throw Error('Finish the current workflow before correcting review comments.');
    this.busy=true;
    try{
      const c=await this.checkedContext();requireWriter(c);const editors=c.editorDigest();
      const patch=await c.request('patch.get',{sessionId:c.session.id,revisionId});c.assertCurrent();
      if(patch.patchDigest!==patchDigest||!['review_pending','changes_requested'].includes(patch.state))throw Error('The review revision changed; open the current diff again.');
      const readFeedback=async()=>{
        const comments=await collectGuardedPages(c,async afterId=>{const page=await c.request('patch.comments.list',{sessionId:c.session.id,revisionId,afterId,limit:32});return {items:page.comments,nextCursor:page.nextCursor};},128);
        if(Buffer.byteLength(JSON.stringify(comments))>DEFAULT_BUDGET.maxContextBytes)throw Error('Review feedback exceeds the correction context budget. All comments are retained; use a narrower patch or explicitly resolve satisfied feedback.');
        return comments;
      };
      let comments=await readFeedback();
      if(!comments.some(comment=>comment.status!=='resolved')){
        if(!this.requestReviewComment)throw Error('Add a file or line review comment before asking the model to fix it.');
        await this.requestReviewComment(revisionId,patch.revision.files.map(file=>file.path));
        c.assertCurrent();if(c.editorDigest()!==editors)throw Error('Project editors changed while writing feedback.');
        const current=await c.request('patch.get',{sessionId:c.session.id,revisionId});c.assertCurrent();
        if(current.patchDigest!==patchDigest||!['review_pending','changes_requested'].includes(current.state))throw Error('The review revision changed while writing feedback.');
        comments=await readFeedback();
        if(!comments.some(comment=>comment.status!=='resolved')){this.ui.info('No new review feedback was saved. The model was not called; original files are unchanged.');return;}
      }
      if(!await this.ui.confirm('Send these review comments to the selected model?',`${estimate}\n\nRevision ${revisionId}\nDigest ${patchDigest}\n\n${comments.filter(comment=>comment.status!=='resolved').map(comment=>`${comment.path}: ${comment.body}`).join('\n\n')}\n\nThe correction stays in scratch. Exact plan and scratch approvals remain required. Original replacement requires separate verification and Apply.`,'Create correction'))return;
      c.assertCurrent();if(c.editorDigest()!==editors)throw Error('Project editors changed while reviewing feedback.');
      this.plan=await c.request('workflow.plan.create',{sessionId:c.session.id,expectedModelDigest:c.modelDigest!,instruction:'Correct this exact patch according to its unresolved human file/line comments. Keep all retained feedback. Never resolve a user comment automatically. Show the corrected files for another diff review.',scope:patch.revision.files.map(file=>file.path),acceptance:['Address human review comments; preserve the declared file scope; original source remains unchanged until exact approval.'],budget:DEFAULT_BUDGET,parentPlanId:null,parentRevisionId:revisionId});this.task=undefined;c.assertCurrent();
      await this.reviewPlan();await this.approvePlan();c.assertCurrent();if(this.plan.state!=='approved')return;
      await this.runPlan();c.assertCurrent();if(this.state().task?.state!=='waiting_approval')return;
      await this.approveEdits();c.assertCurrent();const ready=this.state().task;if(ready?.state!=='review_pending'||!ready.patchRevisionId)return;
      await this.handoff(ready.patchRevisionId);
      this.ui.info('Revised diff ready. Review the changes, explicitly resolve satisfied blocking comments, verify this new revision, then approve Apply to replace original files.');
      return {plan:this.plan,task:ready};
    }finally{this.busy=false;}
  }
  private async createPlan(): Promise<void> {
    const c = await this.checkedContext(); c.assertCurrent(); c.editorDigest();
    if (!c.modelDigest) throw new Error("Workflow model identity is unavailable. Resolve the selected model before creating a plan.");
    const expectedModelDigest = c.modelDigest;
    if (!["PLAN", "CODE", "ORCHESTRATOR"].includes(c.session.mode)) throw new Error("Planning is unavailable in standalone REVIEWER mode.");
    let parentPlanId: string | null = null; let parentRevisionId: string | null = null;
    if (this.plan && this.task?.patchRevisionId && this.plan.revision.sessionId === c.session.id) {
      parentPlanId = this.plan.revision.id; parentRevisionId = this.task.patchRevisionId;
    }
    const instruction = await this.ui.input({ title: "Create implementation plan", prompt: parentRevisionId ? "Describe the correction. The selected workflow's patch and human feedback are retained." : "Describe the task. The selected model will receive only the declared file context.", validate: v => v.trim().length > 0 && v.length <= 4096 ? undefined : "Enter 1–4096 characters." });
    if (instruction === undefined) return;
    const scopeText = await this.ui.input({ title: "Plan file scope", prompt: "Enter a JSON array of workspace-relative files to read and edit.", placeHolder: '["src/hello.txt"]', validate: v => { try { scopeFrom(v); return undefined; } catch { return "Enter 1–8 unique portable relative paths as a JSON array."; } } });
    if (scopeText === undefined) return;
    const acceptanceText = await this.ui.input({ title: "Plan acceptance criteria", prompt: `State the required outcome. Model ${c.model?.modelId ?? "unavailable"}; billing ${c.model?.billing ?? "unknown"}; context and output are bounded.`, validate: v => v.trim().length > 0 && v.length <= 1024 ? undefined : "Enter 1–1024 characters." });
    if (acceptanceText === undefined) return;
    c.assertCurrent(); c.editorDigest();
    this.plan = await c.request("workflow.plan.create", { sessionId: c.session.id, expectedModelDigest, instruction, scope: scopeFrom(scopeText), acceptance: [acceptanceText], budget: DEFAULT_BUDGET, parentPlanId, parentRevisionId });
    c.assertCurrent(); this.task = undefined;
    this.ui.info(`Plan revision ${this.plan.revision.revision} proposed. Review it, switch to CODE, and approve the exact plan before running.`);
  }
  private async reviewPlan(): Promise<void> {
    const view = await this.choosePlan(); if (!view) return;
    if (this.documents.size >= 128 && ![...this.documents.keys()].some(k => k.includes(view.revision.id))) throw new Error("Plan preview limit reached. Restart the extension to release immutable previews.");
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${view.revision.baseManifestHash}/${view.revision.id}` });
    this.documents.set(uri.toString(), formatWorkflowPlan(view));
    const doc = await vscode.workspace.openTextDocument(uri); await vscode.window.showTextDocument(doc, { preview: false });
  }
  private async approvePlan(): Promise<void> {
    const view = await this.choosePlan(); if (!view) return;
    const c = await this.checkedContext(); requireWriter(c);
    const assessed = await c.request("workflow.plan.assess", { sessionId: c.session.id, planRevisionId: view.revision.id });
    assertWorkflowPlanApproval(c, view, assessed.request, assessed.requestDigest);
    const result = await confirmWorkflowAction(c, `${formatWorkflowPlan(view, true)}\n\nRequest: ${assessed.requestDigest}\nPolicy version: ${c.session.policyVersion}\nExpires: ${new Date(assessed.request.expiresAt).toISOString()}\n\nThis approves bounded scratch work. Generated edits and original application require separate review.`, detail => this.ui.confirm("Approve exact implementation plan?", detail, "Approve Plan"), () => c.request("workflow.plan.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" }), () => c.request("workflow.plan.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "deny" }));
    if (result?.accepted) { this.plan = await c.request("workflow.plan.get", { sessionId: c.session.id, planRevisionId: view.revision.id }); this.ui.info("Exact plan approved. Run the task to generate proposed scratch edits."); }
  }
  private async wait(c: WorkflowContext, task: WorkflowTask): Promise<WorkflowTask> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Agent Studio workflow", cancellable: true }, async (_progress, cancellation) => {
      const deadline = Date.now() + 130000;
      while (task.state === "running") {
        c.assertCurrent();
        if (cancellation.isCancellationRequested) return c.request("workflow.task.cancel", { sessionId: c.session.id, taskId: task.id });
        if (Date.now() > deadline) throw new Error("Workflow response timed out. Inspect its persisted status before another action.");
        await delay(100);c.assertCurrent();task = await c.request("workflow.task.get", { sessionId: c.session.id, taskId: task.id });c.assertCurrent();
      }
      c.assertCurrent();return task;
    });
  }
  private async runPlan(): Promise<void> {
    const view = await this.choosePlan(); if (!view) return;
    const c = await this.checkedContext(); requireWriter(c); c.editorDigest();
    const started=await c.request("workflow.task.start", { sessionId: c.session.id, planRevisionId: view.revision.id, planDigest: view.planDigest });c.assertCurrent();this.task=started;
    const finished=await this.wait(c,started);c.assertCurrent();this.task=finished;this.ui.info(`Task ${this.task.state}. Generated scratch edits require a separate exact approval.`);
  }
  private async approveEdits(): Promise<void> {
    const task = await this.chooseTask(); if (!task || !this.plan) return;
    const c = await this.checkedContext(); requireWriter(c);
    const assessed = await c.request("workflow.task.assess", { sessionId: c.session.id, taskId: task.id });
    assertWorkflowEditApproval(c, this.plan, task, assessed.task, assessed.request, assessed.requestDigest);
    const detail = `${formatWorkflowPlan(this.plan, true)}\n\nTask: ${task.id}\nBatch digest: ${task.editsDigest}\nRequest digest: ${assessed.requestDigest}\n\nExact generated scratch edits:\n${task.proposedEdits.map(e => `${JSON.stringify(e.path)}\nBefore hash: ${e.beforeHash}\n${e.text === null ? "DELETE FILE" : e.text}`).join("\n\n")}\n\nOnly these scratch edits are approved. Source application remains a separate native review.`;
    const result = await confirmWorkflowAction(c, detail, text => this.ui.confirm("Approve generated scratch edits once?", text, "Approve Scratch Edits Once"), () => c.request("workflow.task.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" }), async () => { const denied = await c.request("workflow.task.decide", { sessionId: c.session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "deny" }); c.assertCurrent(); this.task = denied.task; });
    if (result?.accepted) {const finished=await this.wait(c,result.task);c.assertCurrent();this.task=finished;this.ui.info(`Task ${this.task.state}. Open its patch for verification, comments and final approval.`); }
  }
  private async cancel(): Promise<void> {
    const task = await this.chooseTask(); if (!task) return;
    const c = await this.checkedContext(); this.task = await c.request("workflow.task.cancel", { sessionId: c.session.id, taskId: task.id }); this.ui.info(`Task ${this.task.state}.`);
  }
  private async resume(): Promise<void> {
    const task = await this.chooseTask(); if (!task) return;
    const c = await this.checkedContext(); this.task = await c.request("workflow.task.resume", { sessionId: c.session.id, taskId: task.id });
    this.ui.info(`Reconciled task ${this.task.state}. Resume does not replay model calls, scratch writes or source application.`);
  }
  async refresh(show = false): Promise<void> { const task = await this.chooseTask(); if (show && task) this.ui.info(`Task ${task.id}: ${task.state}${task.error ? `; ${task.error.code}: ${task.error.message}` : ""}`); }
  private async reviewPatch(): Promise<void> { const task = await this.chooseTask(); if (!task?.patchRevisionId) throw new Error("This task has no captured patch. Approve generated edits or reconcile its status first."); await this.handoff(task.patchRevisionId); }
  private showTimeline(): void {
    const taskId = this.task?.id; this.output.clear(); this.output.appendLine(`Workflow and context timeline${taskId ? ` for task ${taskId}` : ""} (retained session event window)`);
    for (const event of this.timeline()) {
      const payload = event.payload;
      if (!payload.kind.startsWith("workflow.") && !payload.kind.startsWith("context.") && !payload.kind.startsWith("harness.")) continue;
      if (taskId && payload.kind === "context.dispatch_prepared" && !("referenceId" in payload && [taskId, this.task?.planRevisionId].includes(payload.referenceId as string))) continue;
      if (taskId && !payload.kind.startsWith("context.") && !payload.kind.startsWith("harness.") && !("taskId" in payload && payload.taskId === taskId) && !("planRevisionId" in payload && payload.planRevisionId === this.task?.planRevisionId)) continue;
      this.output.appendLine(JSON.stringify(event));
    }
    this.output.show(true);
  }
  dispose(): void { this.provider.dispose(); }
}
