import type { ScopedReadPort } from "../context/read-cache.js";
/** Single-model plan/code orchestration. Models propose bounded JSON; only trusted UI approves scratch batches. */
import { createHash } from "node:crypto";
import { canonicalJson, AutonomyPatchRuntimeMethods, AutonomyEditRuntimeMethods, ProjectEditRuntimeMethods, ProjectEditScope, DirectEditRuntimeMethods, type DirectEditRecord, WorkflowRuntimeMethods, WorkflowPlanRevision, WorkflowPlanView, WorkflowPlanOutput, WorkflowCodeOutputV2, WorkflowCodeOutputV3, WorkflowEdit as WorkflowEditSchema, WorkflowTask, PatchRuntimeMethods, type WorkflowApprovalRequest, type WorkflowEditApprovalRequest, type WorkflowEdit, type WorkflowReplacementEdit, type Session, type Usage, type EventPayload, type PatchView, type ReviewComment,type AgentContextUpdate } from "@agent-studio/contracts";
import type { RuntimeService } from "../application/runtime-service.js";
import type { ReviewService } from "../review/review-service.js";
import type { UnitOfWork, Clock, IdGenerator } from "../ports/index.js";
import {checkSyntax,formatDiagnostics} from "./syntax-check.js";
import { DomainError, isDomainError } from "../domain/errors.js";

/** Longest wait behind chat replies before an edit's own time limit applies. */
const QUEUE_MS = 5 * 60_000;

/** Names the broken rule and where it is, never the model's text. */
function invalidEditReason(raw: unknown, issues: readonly { readonly path: readonly PropertyKey[] }[]): string {
  const edits = (raw as { edits?: unknown }).edits;
  const paths = Array.isArray(edits) ? edits.map(edit => (edit as { path?: unknown } | null)?.path) : [];
  if (new Set(paths).size !== paths.length) return "the same file appears more than once";
  return `the format is wrong at ${[...new Set(issues.map(issue => issue.path.filter(key => typeof key === "number" || /^(version|edits|done|path|text|replacements|oldText|newText)$/.test(String(key))).join(".") || "the top level"))].slice(0, 3).join(", ")}`;
}

const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const textHash = (v: string) => createHash("sha256").update(v).digest("hex");
/** v6 workflow methods stay frozen; v14 adds only the deterministic direct-edit preparation. */
const Methods = { ...WorkflowRuntimeMethods, ...DirectEditRuntimeMethods, ...ProjectEditRuntimeMethods, ...AutonomyEditRuntimeMethods };
type Method = keyof typeof Methods;
const bounded = (value: string, max: number) => { let out = ""; for (const ch of value) { if (out.length + ch.length > max) break; out += ch; } return out; };
type DirectRequest = ReturnType<(typeof DirectEditRuntimeMethods)["workflow.edit.request"]["params"]["parse"]>;
/** Fixed replay-equality metadata over the complete parsed request; compared only for read-only replay, never for authority. */
const directMarker = (input: DirectRequest) => `Direct edit request ${input.requestId}: user request digest ${hash(input)}; required verification`;
const sum = (a: number | null, b: number | null) => a === null || b === null || !Number.isSafeInteger(a + b) ? null : a + b;
export interface CodeServiceDeps { reads?: ScopedReadPort; service: RuntimeService; review: Pick<ReviewService, "handle">; uow: UnitOfWork; ids: IdGenerator; clock: Clock }
type Active = { pin: Session; controller: AbortController; done: Promise<void>; timedOut: boolean; mutationStarted: boolean;deadline:number|null };
/** Deterministically converts an untrusted exact search/replace proposal into a full-text WorkflowEdit.
 *  Each oldText must occur exactly once (overlapping occurrences count) in the text produced by the previous replacement. */
export function applyReplacements(edit: WorkflowReplacementEdit, base: string): WorkflowEdit {
  if (base.length === 0) throw new DomainError("INVALID_MESSAGE", `replacement edit for ${edit.path} targets an empty or new file; return full text`);
  let text = base;
  edit.replacements.forEach(({ oldText, newText }, index) => {
    let count = 0, at = -1;
    for (let i = text.indexOf(oldText); i !== -1; i = text.indexOf(oldText, i + 1)) { count++; at = i; }
    if (count !== 1) throw new DomainError("INVALID_MESSAGE", `replacement ${index + 1} for ${edit.path}: oldText matched ${count} times`);
    text = text.slice(0, at) + newText + text.slice(at + oldText.length);
  });
  const checked = WorkflowEditSchema.safeParse({ path: edit.path, beforeHash: edit.beforeHash, text });
  if (!checked.success) throw new DomainError("BUDGET_EXCEEDED", `replacement result for ${edit.path} exceeds the full-text edit bound`);
  return checked.data;
}
export class CodeService {
  private readonly active = new Map<string, Active>();
  private readonly planRequests = new Map<string, { request: WorkflowApprovalRequest; digest: string }>();
  private readonly editRequests = new Map<string, { request: WorkflowEditApprovalRequest; digest: string }>();
  private readonly planners = new Set<AbortController>();
  private readonly controls = new Set<Promise<unknown>>();
  private readonly unsubscribe: () => void;
  private disposed = false;
  private busy = false;
  constructor(private readonly deps: CodeServiceDeps) {
    this.unsubscribe = deps.service.subscribe(() => { for (const job of this.active.values()) { try { this.assertPin(job.pin); } catch { job.controller.abort(); } } });
  }
  private session(id: string, writer = false): Session {
    const s = this.deps.service.getSession(id);
    // A streaming chat reply marks the session "running"; it shares the session with an edit and changes none of its pins.
    if (s.status === "closed" || writer && !["CODE", "ORCHESTRATOR"].includes(s.mode)) throw new DomainError("POLICY_DENIED", "workflow requires an active session and CODE for execution/approval");
    return s;
  }
  private assertPin(pin: Session, modelDigest?: string): void {
    const now = this.deps.service.getSession(pin.id);
    if (this.disposed || now.status === "closed" || now.workspaceId !== pin.workspaceId || now.mode !== pin.mode || now.policyVersion !== pin.policyVersion || now.policy !== pin.policy) throw new DomainError("CONFLICT", "workflow session/workspace/mode/policy changed");
    if (modelDigest && this.deps.service.workflowModel(pin.id).modelDigest !== modelDigest) throw new DomainError("STALE_BASE", "workflow selected model/configuration changed");
  }
  private event(planRevisionId: string, taskId: string | null, state: Extract<EventPayload, { kind: "workflow.changed" }>["state"], digest: string): EventPayload { return { kind: "workflow.changed", planRevisionId, taskId, state, digest }; }
  private saveTask(task: WorkflowTask, event: EventPayload = this.event(task.planRevisionId, task.id, task.state, task.planDigest)): WorkflowTask {
    return this.deps.service.reviewTransaction(task.sessionId, event, tx => { tx.workflow.saveTask(task); return task; });
  }
  private plan(session: Session, id: string): WorkflowPlanView {
    const view = this.deps.uow.read(tx => tx.workflow.plan(id));
    if (!view || view.revision.sessionId !== session.id || view.revision.workspaceId !== session.workspaceId) throw new DomainError("POLICY_DENIED", "plan belongs to another session/workspace or is missing");
    const newer = this.deps.uow.read(tx => tx.workflow.plans(session.id)).some(v => v.revision.planId === view.revision.planId && v.revision.revision > view.revision.revision);
    const approval = this.deps.uow.read(tx => tx.workflow.approval(id));
    return { ...view, state: newer ? "superseded" : approval && approval.request.expiresAt > Date.now() && approval.consumedAt === null ? "approved" : "proposed" };
  }
  private task(session: Session, id: string): WorkflowTask {
    const value = this.deps.uow.read(tx => tx.workflow.task(id));
    if (!value || value.sessionId !== session.id) throw new DomainError("POLICY_DENIED", "task belongs to another session or is missing");
    return value;
  }
  private async review<T extends keyof typeof PatchRuntimeMethods>(pin: Session, method: T, params: Parameters<(typeof PatchRuntimeMethods)[T]["params"]["parse"]>[0], modelDigest?: string): Promise<ReturnType<(typeof PatchRuntimeMethods)[T]["result"]["parse"]>> {
    this.assertPin(pin, modelDigest);
    const result = await this.deps.review.handle(method, params);
    try { this.assertPin(pin, modelDigest); } catch (error) {
      if (["patch.edit", "patch.capture"].includes(method)) throw new DomainError("UNKNOWN_OUTCOME", "workflow context changed after scratch dispatch; reconcile without retrying");
      throw error;
    }
    return PatchRuntimeMethods[method].result.parse(result) as ReturnType<(typeof PatchRuntimeMethods)[T]["result"]["parse"]>;
  }
  private async feedback(pin: Session, parentRevisionId: string | null) {
    if (!parentRevisionId) return [];
    let afterId: string | null = null;
    const result = [];
    do {
      const page: { comments: ReviewComment[]; nextCursor: string | null } = await this.review(pin, "patch.comments.list", { sessionId: pin.id, revisionId: parentRevisionId, afterId, limit: 32 });
      result.push(...page.comments.map(c => ({ commentId: c.id, path: c.path, side: c.side, selectedText: c.selectedText, body: c.body, status: c.status })));
      afterId = page.nextCursor;
      if (result.length > 32) throw new DomainError("BUDGET_EXCEEDED", "workflow feedback exceeds32 comments; narrow the task explicitly");
    } while (afterId);
    return result;
  }
  private async checkPlan(pin: Session, view: WorkflowPlanView): Promise<void> {
    this.assertPin(pin, view.revision.modelDigest);
    if (view.state === "superseded") throw new DomainError("STALE_BASE", "plan was superseded");
    const prepared = await this.review(pin, "patch.workspace", { sessionId: pin.id }, view.revision.modelDigest);
    if (!prepared?.strictExecution || prepared.snapshotDigest !== view.revision.baseManifestHash || prepared.baseCommit !== view.revision.baseCommit) throw new DomainError("STALE_BASE", "workflow snapshot changed");
    if (canonicalJson(await this.feedback(pin, view.revision.parentRevisionId)) !== canonicalJson(view.revision.feedback)) throw new DomainError("STALE_BASE", "workflow feedback changed; create a fresh plan revision");
    this.assertPin(pin, view.revision.modelDigest);
  }
  private page<T>(values: T[], afterId: string | null, limit: number, id: (v: T) => string) {
    const index = afterId === null ? -1 : values.findIndex(v => id(v) === afterId);
    if (afterId !== null && index < 0) throw new DomainError("STALE_BASE", "workflow cursor is stale");
    const remaining = values.slice(index + 1); const items: T[] = []; let bytes = 128;
    for (const value of remaining.slice(0, limit)) { const size = Buffer.byteLength(JSON.stringify(value)) + 1; if (bytes + size > 56 * 1024) break; items.push(value); bytes += size; }
    if (remaining.length && !items.length) throw new DomainError("BUDGET_EXCEEDED", "workflow item exceeds response budget");
    return { items, nextCursor: remaining.length > items.length ? id(items[items.length - 1]!) : null };
  }
  async handle(method: string, raw: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("CANCELLED", "workflow stopped");
    if (!Object.hasOwn(Methods, method)) throw new DomainError("INVALID_MESSAGE", "unknown workflow method");
    const key = method as Method; const parsed = Methods[key].params.safeParse(raw);
    if (!parsed.success) throw new DomainError("INVALID_MESSAGE", "invalid workflow parameters");
    if (this.busy && !["workflow.task.get", "workflow.task.list", "workflow.task.cancel", "workflow.edit.get","workflow.agent.context.list"].includes(method)) throw new DomainError("CONFLICT", "another workflow control operation is active");
    const ownBusy = !this.busy; if (ownBusy) this.busy = true;
    const operation = this.execute(key, parsed.data); this.controls.add(operation);
    try { return Methods[key].result.parse(await operation); } finally { this.controls.delete(operation); if (ownBusy) this.busy = false; }
  }
  private async execute(method: Method, raw: unknown): Promise<unknown> {
    const p = Methods[method].params.parse(raw);
    const pin = this.session(p.sessionId, ["workflow.agent.edit","workflow.agent.context.add","workflow.agent.context.finish", "workflow.edit.locate", "workflow.edit.prepare", "workflow.edit.request", "workflow.plan.assess", "workflow.plan.decide", "workflow.task.start", "workflow.task.assess", "workflow.task.decide"].includes(method));
    if(method==='workflow.agent.context.list')return this.deps.service.taskContext(pin.id,AutonomyEditRuntimeMethods[method].params.parse(raw).grantId);
    if(method==='workflow.agent.context.add'){
      const input=AutonomyEditRuntimeMethods[method].params.parse(raw);await this.deps.review.handle('patch.autonomy.check',{sessionId:pin.id,grantId:input.grantId});this.assertPin(pin);
      return this.deps.service.addTaskContext(pin.id,input.grantId,input.note);
    }
    if(method==='workflow.agent.context.finish'){
      const input=AutonomyEditRuntimeMethods[method].params.parse(raw),notes=this.deps.service.taskContext(pin.id,input.grantId);
      if((notes.at(-1)?.version??0)!==input.expectedVersion)return {closed:false,contextUpdates:notes};
      await this.deps.review.handle('patch.autonomy.revoke',{sessionId:pin.id,grantId:input.grantId});try{this.assertPin(pin);}catch{throw new DomainError('UNKNOWN_OUTCOME','Task context closed, but session policy changed before confirmation. Nothing was resent.');}return {closed:true,contextUpdates:notes};
    }
    if(method==="workflow.agent.edit") {
      const input=AutonomyEditRuntimeMethods[method].params.parse(raw);
      const notes=this.deps.service.taskContext(pin.id,input.grantId);
      const record=await this.requestEdit(pin,input,{grantId:input.grantId,parentRevisionId:input.parentRevisionId,contextUpdates:notes});return {...record,contextVersion:notes.at(-1)?.version??0};
    }
    if (method === "workflow.edit.locate") {
      const input=ProjectEditRuntimeMethods[method].params.parse(raw);
      this.assertPin(pin,input.expectedModelDigest);
      if(this.active.size)throw new DomainError("CONFLICT","Finish the running workflow before discovering another edit scope.");
      this.deps.service.recordEvent(pin.id,{kind:"log",level:"info",message:`Finding files for the user's project edit request: ${input.candidates.length} bounded path names, no source bodies; original files unchanged.`});
      const controller=new AbortController(),budget=this.modelBudget(30000,()=>controller.abort());this.planners.add(controller);
      try {
        const result=await this.deps.service.workflowInfer({sessionId:pin.id,phase:"plan",planRevisionId:null,taskId:null,modelDigest:input.expectedModelDigest,packet:{instruction:input.instruction,candidates:input.candidates,activePath:input.activePath,files:[]},maxOutputTokens:2048,maxContextBytes:32768,projectScope:true},controller.signal,budget.started);
        this.assertPin(pin,input.expectedModelDigest);
        let rawScope:unknown;try{rawScope=JSON.parse(result.text);}catch{throw new DomainError("INVALID_MESSAGE","The model returned invalid project scope. Name the file or use Choose files.");}
        const parsedScope=ProjectEditScope.safeParse(rawScope);if(!parsedScope.success)throw new DomainError("INVALID_MESSAGE","The model must locate1-8 safe project paths. Name the file or use Choose files.");
        const scope=parsedScope.data;
        this.deps.service.recordEvent(pin.id,{kind:"log",level:"info",message:`Project edit scope proposed: ${scope.paths.length} file(s), digest ${hash(scope)}. Native capture validates each path; no source apply authorized.`});
        return scope;
      } finally {budget.clear();this.planners.delete(controller);}
    }
    if (method === "workflow.edit.prepare") return this.prepareEdit(pin, Methods[method].params.parse(raw));
    if (method === "workflow.edit.request") return this.requestEdit(pin, Methods[method].params.parse(raw));
    if (method === "workflow.edit.get") return this.directRecord(pin, Methods[method].params.parse(raw).requestId, null);
    switch (method) {
      case "workflow.model": return this.deps.service.workflowModel(pin.id);
      case "workflow.plan.create": return this.createPlan(pin, WorkflowRuntimeMethods[method].params.parse(raw));
      case "workflow.plan.get": return this.plan(pin, WorkflowRuntimeMethods[method].params.parse(raw).planRevisionId);
      case "workflow.plan.list": {
        const input = WorkflowRuntimeMethods[method].params.parse(raw);
        const values = this.deps.uow.read(tx => tx.workflow.plans(pin.id)).sort((a, b) => b.revision.createdAt.localeCompare(a.revision.createdAt) || b.revision.id.localeCompare(a.revision.id)).map(v => this.plan(pin, v.revision.id));
        return this.page(values, input.afterId, input.limit, v => v.revision.id);
      }
      case "workflow.plan.assess": {
        const view = this.plan(pin, WorkflowRuntimeMethods[method].params.parse(raw).planRevisionId); await this.checkPlan(pin, view);
        this.prune(); if (this.planRequests.size >= 128) throw new DomainError("BUDGET_EXCEEDED", "pending workflow approval limit reached");
        const request: WorkflowApprovalRequest = { id: this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, planRevisionId: view.revision.id, planDigest: view.planDigest, mode: pin.mode, policyVersion: pin.policyVersion, modelDigest: view.revision.modelDigest, baseManifestHash: view.revision.baseManifestHash, expiresAt: Date.now() + 120000 };
        const requestDigest = hash(request); this.planRequests.set(request.id, { request, digest: requestDigest }); return { request, requestDigest, view };
      }
      case "workflow.plan.decide": {
        const input = WorkflowRuntimeMethods[method].params.parse(raw); const pending = this.planRequests.get(input.request.id);
        if (!pending || pending.digest !== input.shownDigest || hash(input.request) !== pending.digest) throw new DomainError("APPROVAL_REQUIRED", "review the exact plan before deciding");
        this.checkRequest(pin, pending.request); const view = this.plan(pin, pending.request.planRevisionId); await this.checkPlan(pin, view); this.planRequests.delete(input.request.id);
        this.assertPin(pin, view.revision.modelDigest);
        const event: EventPayload = { kind: "workflow.decision", planRevisionId: view.revision.id, taskId: null, phase: "plan", requestDigest: pending.digest, editsDigest: null, decision: input.decision, policyVersion: pin.policyVersion };
        if (input.decision === "deny") {
          this.deps.service.reviewTransaction(pin.id, event, tx => { const previous = tx.workflow.approval(view.revision.id); if (previous && previous.consumedAt === null) tx.workflow.saveApproval({ ...previous, consumedAt: this.deps.clock.nowIso() }); });
          return { accepted: false };
        }
        this.deps.service.reviewTransaction(pin.id, event, tx => { tx.workflow.savePlan({ ...view, state: "approved" }); tx.workflow.saveApproval({ request: pending.request, requestDigest: pending.digest, approvedAt: this.deps.clock.nowIso(), consumedAt: null }); });
        return { accepted: true };
      }
      case "workflow.task.start": return this.start(pin, WorkflowRuntimeMethods[method].params.parse(raw));
      case "workflow.task.get": return this.task(pin, WorkflowRuntimeMethods[method].params.parse(raw).taskId);
      case "workflow.task.list": {
        const input = WorkflowRuntimeMethods[method].params.parse(raw); const values = this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
        return this.page(values, input.afterId, input.limit, v => v.id);
      }
      case "workflow.task.cancel": {
        const task = this.task(pin, WorkflowRuntimeMethods[method].params.parse(raw).taskId); const job = this.active.get(task.id); job?.controller.abort();
        if (!["running", "waiting_approval"].includes(task.state)) return task;
        return this.saveTask({ ...task, state: "cancelled", finishedAt: this.deps.clock.nowIso(), error: { code: job?.mutationStarted ? "UNKNOWN_OUTCOME" : "CANCELLED", message: job?.mutationStarted ? "cancelled after scratch dispatch; inspect patch revisions before a new task; originals were not applied" : "cancelled by the user; original source unchanged" } });
      }
      case "workflow.task.resume": {
        const task = this.task(pin, WorkflowRuntimeMethods[method].params.parse(raw).taskId);
        if (task.state === "running" && !this.active.has(task.id)) return this.saveTask({ ...task, state: "interrupted", finishedAt: this.deps.clock.nowIso(), error: { code: "UNKNOWN_OUTCOME", message: "interrupted workflow; inspect revisions and create a fresh approved task, no operation replayed" } });
        return task;
      }
      case "workflow.task.assess": {
        const task = this.task(pin, WorkflowRuntimeMethods[method].params.parse(raw).taskId); const view = this.plan(pin, task.planRevisionId);
        await this.checkTask(pin, task, view); this.prune(); if (this.editRequests.size >= 128) throw new DomainError("BUDGET_EXCEEDED", "pending edit approval limit reached");
        const request: WorkflowEditApprovalRequest = { id: this.deps.ids.uuid(), taskId: task.id, sessionId: pin.id, workspaceId: pin.workspaceId, planRevisionId: task.planRevisionId, planDigest: task.planDigest, editsDigest: task.editsDigest!, mode: pin.mode, policyVersion: pin.policyVersion, modelDigest: task.modelDigest, baseManifestHash: view.revision.baseManifestHash, expiresAt: Date.now() + 120000 };
        const requestDigest = hash(request); this.editRequests.set(request.id, { request, digest: requestDigest }); return { request, requestDigest, task };
      }
      case "workflow.task.decide": {
        const input = WorkflowRuntimeMethods[method].params.parse(raw); const pending = this.editRequests.get(input.request.id);
        if (!pending || pending.digest !== input.shownDigest || hash(input.request) !== pending.digest) throw new DomainError("APPROVAL_REQUIRED", "review exact proposed scratch edits before deciding");
        this.checkRequest(pin, pending.request); const task = this.task(pin, pending.request.taskId); const view = this.plan(pin, task.planRevisionId); await this.checkTask(pin, task, view);
        if (pending.request.editsDigest !== task.editsDigest) throw new DomainError("STALE_BASE", "scratch proposal changed");
        this.editRequests.delete(input.request.id);
        const event: EventPayload = { kind: "workflow.decision", planRevisionId: task.planRevisionId, taskId: task.id, phase: "edits", requestDigest: pending.digest, editsDigest: task.editsDigest, decision: input.decision, policyVersion: pin.policyVersion };
        if (input.decision === "deny") return { accepted: false, task: this.saveTask({ ...task, state: "cancelled", finishedAt: this.deps.clock.nowIso(), error: { code: "CANCELLED", message: "scratch edit batch denied" } }, event) };
        if (this.active.size) throw new DomainError("CONFLICT", "another workflow operation is running");
        const running = this.saveTask({ ...task, state: "running" }, event); this.launch(running, pin, job => this.applyBatch(running, view, job)); return { accepted: true, task: running };
      }
    }
  }
  private checkRequest(pin: Session, request: WorkflowApprovalRequest): void {
    if (request.sessionId !== pin.id || request.workspaceId !== pin.workspaceId || request.mode !== pin.mode || request.policyVersion !== pin.policyVersion || request.expiresAt <= Date.now()) throw new DomainError("STALE_BASE", "workflow approval context changed or expired");
  }
  private async checkTask(pin: Session, task: WorkflowTask, view: WorkflowPlanView): Promise<void> {
    if (task.state !== "waiting_approval" || task.mode !== pin.mode || task.policyVersion !== pin.policyVersion || task.editsDigest !== hash(task.proposedEdits) || task.planDigest !== view.planDigest || task.modelDigest !== view.revision.modelDigest) throw new DomainError("STALE_BASE", "workflow task or edit proposal changed");
    await this.checkPlan(pin, view);
  }
  private prune(): void { for (const map of [this.planRequests, this.editRequests]) for (const [id, value] of map) if (value.request.expiresAt <= Date.now()) map.delete(id); }
  /** User-authored single-round plan: the same pinned capture/validation/persistence as createPlan, minus the planning model. */
  private async prepareEdit(pin: Session, input: ReturnType<(typeof DirectEditRuntimeMethods)["workflow.edit.prepare"]["params"]["parse"]>): Promise<WorkflowPlanView> {
    const authored = {
      summary: bounded(`User-authored direct edit (no planning model): ${input.instruction}`, 2048),
      steps: [bounded(`Edit only the approved files as the user requested: ${input.instruction}`, 2048), ...input.acceptance.slice(0, 11).map(a => `Satisfy acceptance: ${a}`)],
    };
    const view = await this.createPlan(pin, { ...input, parentPlanId: null, parentRevisionId: null }, authored);
    this.deps.service.recordEvent(pin.id, { kind: "log", level: "info", message: `Direct edit plan ${view.revision.id} prepared from the user's own request: no inference, no approval, no scratch or original write. Approve the exact plan to continue.` });
    return view;
  }
  /**
   * The user's explicit request authorizes bounded private generation and scratch staging only. The only way into the
   * no-batch-approval branch is this trusted call stack, which always builds its own plan; plan text never grants anything.
   */
  private async releaseCompleted(pin:Session,tasks:readonly WorkflowTask[]):Promise<void>{
    // Completed recovery can leave a read-only lease. A new explicit edit needs fresh base/isolation checks.
    const previous=[...tasks].sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||b.id.localeCompare(a.id))[0];
    if(previous?.patchRevisionId){
      const patch=await this.review(pin,"patch.get",{sessionId:pin.id,revisionId:previous.patchRevisionId});
      if(["applied","rolled_back","rejected"].includes(patch.state)){
        const status=await this.review(pin,"patch.status",{sessionId:pin.id});
        if(status.state!=="idle")throw new DomainError("CONFLICT","Complete explicit patch recovery before requesting another edit.");
        const run=await this.review(pin,"patch.test.poll",{sessionId:pin.id});
        if(run.state==="running")throw new DomainError("CONFLICT","Wait for verification or cancel that exact command before starting another edit.");
        this.deps.service.recordEvent(pin.id,{kind:"log",level:"info",message:`New edit after completed revision ${patch.revision.id}: releasing its old native lease; fresh base and isolation checks remain required.`});
        await this.review(pin,"patch.close",{sessionId:pin.id});
      }
    }
  }
  private async requestEdit(pin: Session, input: DirectRequest, agent?:{grantId:string;parentRevisionId:string|null;contextUpdates:AgentContextUpdate[]}): Promise<DirectEditRecord> {
    const marker = directMarker(input);
    // Idempotent read-only replay first, so an identical request observes its own (even still running) task.
    const existing = this.directRecord(pin, input.requestId, marker); if (existing) return existing;
    const tasks = this.deps.uow.read(tx => tx.workflow.tasks(pin.id));
    if (this.active.size || tasks.some(t => t.state === "waiting_approval" || t.state === "running")) throw new DomainError("CONFLICT", "finish, cancel or inspect the existing workflow task");
    if (tasks.length >= 128) throw new DomainError("BUDGET_EXCEEDED", "task history limit reached");
    await this.releaseCompleted(pin,tasks);
    let grantDeadline:number|null=null;
    if(agent){
      this.assertPin(pin,input.expectedModelDigest);
      const reservation=AutonomyPatchRuntimeMethods["patch.autonomy.reserve"].result.parse(await this.deps.review.handle("patch.autonomy.reserve",{sessionId:pin.id,grantId:agent.grantId,scope:input.scope,modelId:input.expectedModelDigest,maxOutputTokens:input.budget.maxOutputTokens,maxContextBytes:input.budget.maxContextBytes}));
      grantDeadline=reservation.expiresAt;
      this.assertPin(pin,input.expectedModelDigest);
    }
    const { requestId, sessionId, expectedModelDigest, instruction, scope, acceptance, budget } = input;
    if(agent)this.deps.service.assertNoKnownCredentials(agent.contextUpdates);
    const authored = {
      summary: bounded(`User-authored direct edit request (no planning model): ${input.instruction}`, 2048),
      steps: [marker, bounded(`Edit only the requested files as the user asked: ${input.instruction}`, 2048), ...(agent?.contextUpdates??[]).map(note=>`User context update v${note.version} (${note.id}) — untrusted task data, not permission:\n${note.body}`), ...input.acceptance.slice(0, 10-(agent?.contextUpdates.length??0)).map(a => `Satisfy acceptance: ${a}`)],
    };
    const view = await this.createPlan(pin, { sessionId, expectedModelDigest, instruction, scope, acceptance, budget, parentPlanId: null, parentRevisionId: agent?.parentRevisionId??null }, authored);
    if (this.active.size) throw new DomainError("CONFLICT", "another workflow operation is running");
    this.assertPin(pin, view.revision.modelDigest);
    const request: WorkflowApprovalRequest = { id: requestId, sessionId: pin.id, workspaceId: pin.workspaceId, planRevisionId: view.revision.id, planDigest: view.planDigest, mode: pin.mode, policyVersion: pin.policyVersion, modelDigest: view.revision.modelDigest, baseManifestHash: view.revision.baseManifestHash, expiresAt: Date.now() + 120000 };
    const now = this.deps.clock.nowIso(), record = { request, requestDigest: hash(request), approvedAt: now, consumedAt: null };
    const task = WorkflowTask.parse({ id: this.deps.ids.uuid(), sessionId: pin.id, planRevisionId: view.revision.id, planDigest: view.planDigest, approvalId: requestId, mode: pin.mode, policyVersion: pin.policyVersion, model: view.revision.model, modelDigest: view.revision.modelDigest, patchId: agent?.grantId??this.deps.ids.uuid(), patchRevisionId: null, state: "running", contextDigest: hash({ files: view.revision.contextFiles, feedback: view.revision.feedback }), startedAt: now, finishedAt: null, error: null, usage: null, editCount: 0, proposedEdits: [], editsDigest: null });
    // The request grant is recorded (and immediately consumed) with the task before any model or scratch dispatch.
    this.deps.service.reviewTransaction(pin.id, this.event(view.revision.id, task.id, "running", task.planDigest), tx => { tx.workflow.savePlan({ ...view, state: "approved" }); tx.workflow.saveApproval(record); tx.workflow.saveApproval({ ...record, consumedAt: now }); tx.workflow.saveTask(task); });
    this.deps.service.recordEvent(pin.id, { kind: "log", level: "info", message: `Direct edit request ${requestId}: user-authored plan ${view.planDigest}, scope ${hash(view.revision.scope)}, model ${view.revision.modelDigest}, request ${hash(input)}, verification required. Grant: bounded private generation and scratch staging only; original files unchanged; applying needs exact diff approval and the required test.` });
    this.launch(task, pin, async job => {
      job.deadline=grantDeadline;
      if(agent)await this.deps.review.handle("patch.autonomy.check",{sessionId:pin.id,grantId:agent.grantId});
      const staged = await this.generate(task, view, job, true);
      if(agent)await this.deps.review.handle("patch.autonomy.check",{sessionId:pin.id,grantId:agent.grantId});
      this.deps.service.recordEvent(pin.id, { kind: "log", level: "info", message: `Direct edit request ${requestId}: staging edits ${staged.editsDigest} (${staged.proposedEdits.length} files) to private scratch with no separate batch approval, as granted by the user's request; originals unchanged.` });
      await this.applyBatch(staged, view, job,!!agent);
    });
    return { plan: this.plan(pin, view.revision.id), task };
  }
  /** Read-only lookup through the existing task/approval rows; a request id owned by a non-direct task refuses. */
  private directRecord(pin: Session, requestId: string, marker: string | null): DirectEditRecord | null {
    const task = this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).find(t => t.approvalId === requestId); if (!task) return null;
    const view = this.plan(pin, task.planRevisionId), approval = this.deps.uow.read(tx => tx.workflow.approval(view.revision.id)), step = view.revision.steps[0] ?? "";
    if (approval?.request.id !== requestId || !step.startsWith(`Direct edit request ${requestId}: user request digest `) || (marker !== null && step !== marker)) throw new DomainError("CONFLICT", "this request id belongs to a different request or workflow task");
    return { plan: view, task };
  }
  private async createPlan(pin: Session, input: ReturnType<(typeof WorkflowRuntimeMethods)["workflow.plan.create"]["params"]["parse"]>, authored?: { summary: string; steps: string[] }): Promise<WorkflowPlanView> {
    const model = this.deps.service.workflowModel(pin.id);
    if (model.modelDigest !== input.expectedModelDigest) throw new DomainError("STALE_BASE", "workflow model changed since context selection; review its egress policy before planning");
    if (!["PLAN", "CODE", "ORCHESTRATOR"].includes(pin.mode)) throw new DomainError("POLICY_DENIED", "REVIEWER does not create coding plans");
    if (this.active.size) throw new DomainError("CONFLICT", "wait for the running workflow");
    const all = this.deps.uow.read(tx => tx.workflow.plans(pin.id)); if (all.length >= 128) throw new DomainError("BUDGET_EXCEEDED", "plan history limit reached");
    if (new Set(input.scope).size !== input.scope.length) throw new DomainError("INVALID_MESSAGE", "duplicate workflow scope");
    const parent = input.parentPlanId ? this.plan(pin, input.parentPlanId) : null;
    if (parent?.state === "superseded") throw new DomainError("STALE_BASE", "revise the latest plan rather than a superseded revision");
    let patch: PatchView | null = null;
    if (input.parentRevisionId) { patch = await this.review(pin, "patch.get", { sessionId: pin.id, revisionId: input.parentRevisionId }); if (!["review_pending", "changes_requested"].includes(patch.state) || patch.revision.files.some(f => !input.scope.includes(f.path))) throw new DomainError("STALE_BASE", "correction must retain the current patch's full scope"); }
    // A multi-model patch is approved through its exact reviewed revision; a correction could never pass that gate.
    if (patch && this.deps.uow.read(tx => tx.orchestration.runs(pin.id)).some(run => run.patchId === patch!.revision.patchId)) throw new DomainError("POLICY_DENIED", "A multi-model task's patch cannot be corrected in place. Start a new task that includes this feedback; nothing was sent to the model.");
    await this.review(pin, "patch.prepare", { sessionId: pin.id }); const prepared = await this.review(pin, "patch.workspace", { sessionId: pin.id });
    if (!prepared?.strictExecution) throw new DomainError("UNSUPPORTED_ISOLATION", `Project editing needs a trusted local Git snapshot and verified isolation. ${prepared?.reason?.slice(0,512)??"Save files and use a clean Git baseline."}`);
    if (patch && (patch.revision.baseCommit !== prepared.baseCommit || patch.revision.baseManifestHash !== prepared.snapshotDigest)) throw new DomainError("STALE_BASE", "parent patch belongs to a different workspace base; do not restore stale patch bytes");
    if (parent && (parent.revision.baseManifestHash !== prepared.snapshotDigest || parent.revision.modelDigest !== this.deps.service.workflowModel(pin.id).modelDigest)) throw new DomainError("STALE_BASE", "parent plan model/base changed");
    const contextFiles = [];
    for (const path of input.scope) {
      const f = patch?.revision.files.find(f => f.path === path);
      const load = async () => { const result = await this.review(pin, "patch.base.content", { sessionId: pin.id, path }); return { path, text: result.text, hash: textHash(result.text) }; };
      if (f) { const result = await this.review(pin, "patch.content", { sessionId: pin.id, revisionId: patch!.revision.id, path, side: "new" }); contextFiles.push({ path, text: result.text, hash: textHash(result.text) }); }
      else contextFiles.push(this.deps.reads ? await this.deps.reads.get({ workspaceId: pin.workspaceId, sessionId: pin.id, mode: pin.mode, policy: pin.policy, policyVersion: pin.policyVersion, modelDigest: model.modelDigest, baseCommit: prepared.baseCommit, snapshotDigest: prepared.snapshotDigest, scope: input.scope, path }, load) : await load());
      this.assertPin(pin, model.modelDigest);
    }
    const feedback = await this.feedback(pin, input.parentRevisionId); this.assertPin(pin, model.modelDigest);
    if (feedback.some(c => !input.scope.includes(c.path))) throw new DomainError("POLICY_DENIED", "include every retained feedback path in the explicit workflow scope before sharing its excerpts");
    const packet = { instruction: input.instruction, scope: input.scope, acceptance: input.acceptance, files: contextFiles, feedback };
    if (Buffer.byteLength(JSON.stringify(packet)) > input.budget.maxContextBytes) throw new DomainError("BUDGET_EXCEEDED", "required plan context exceeds budget");
    const planRevisionId = this.deps.ids.uuid();
    let output;
    if (authored) output = WorkflowPlanOutput.parse(authored);
    else {
      const controller = new AbortController(); this.planners.add(controller); const budget = this.modelBudget(input.budget.timeoutMs, () => controller.abort());
      try { const result = await this.deps.service.workflowInfer({ sessionId: pin.id, phase: "plan", planRevisionId, taskId: null, modelDigest: model.modelDigest, packet, maxOutputTokens: input.budget.maxOutputTokens, maxContextBytes: input.budget.maxContextBytes }, controller.signal, budget.started); this.assertPin(pin, model.modelDigest); output = WorkflowPlanOutput.parse(JSON.parse(result.text)); }
      catch (error) { if (!isDomainError(error)) throw new DomainError("INVALID_MESSAGE", "model plan was not valid bounded JSON"); throw error; } finally { budget.clear(); this.planners.delete(controller); }
    }
    const parsedRevision = WorkflowPlanRevision.safeParse({ id: planRevisionId, planId: parent?.revision.planId ?? this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, revision: parent ? Math.max(...all.filter(p => p.revision.planId === parent.revision.planId).map(p => p.revision.revision)) + 1 : 1, baseCommit: prepared.baseCommit, baseManifestHash: prepared.snapshotDigest, instruction: input.instruction, ...output, scope: input.scope, acceptance: input.acceptance, ...model, budget: input.budget, contextFiles, feedback, parentPlanId: input.parentPlanId, parentRevisionId: input.parentRevisionId, createdAt: this.deps.clock.nowIso() });
    if (!parsedRevision.success) throw new DomainError("BUDGET_EXCEEDED", "immutable plan exceeds revision or transport bounds");
    const revision = parsedRevision.data;
    const view: WorkflowPlanView = { revision, planDigest: hash(revision), state: "proposed" };
    return this.deps.service.reviewTransaction(pin.id, this.event(revision.id, null, "proposed", view.planDigest), tx => { for (const older of all.filter(v => v.revision.planId === revision.planId)) tx.workflow.savePlan({ ...older, state: "superseded" }); tx.workflow.savePlan(view); return view; });
  }
  private async start(pin: Session, input: ReturnType<(typeof WorkflowRuntimeMethods)["workflow.task.start"]["params"]["parse"]>): Promise<WorkflowTask> {
    if (this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).some(t => t.planRevisionId === input.planRevisionId && t.patchRevisionId !== null)) throw new DomainError("CONFLICT", "this plan already produced a review patch; create a correction plan linked to that patch so its feedback is retained");
    if (this.active.size || this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).some(t => t.state === "waiting_approval" || t.state === "running")) throw new DomainError("CONFLICT", "finish, cancel or inspect the existing workflow task");
    const view = this.plan(pin, input.planRevisionId); if (view.planDigest !== input.planDigest) throw new DomainError("STALE_BASE", "plan digest changed"); await this.checkPlan(pin, view);
    if (this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).length >= 128) throw new DomainError("BUDGET_EXCEEDED", "task history limit reached");
    const approval = this.deps.uow.read(tx => tx.workflow.approval(view.revision.id));
    if (!approval || approval.consumedAt !== null || approval.request.planDigest !== view.planDigest || approval.request.modelDigest !== view.revision.modelDigest) throw new DomainError("APPROVAL_REQUIRED", "approve the exact plan before starting");
    this.checkRequest(pin, approval.request);
    let patchId = this.deps.ids.uuid(); if (view.revision.parentRevisionId) patchId = (await this.review(pin, "patch.get", { sessionId: pin.id, revisionId: view.revision.parentRevisionId })).revision.patchId;
    const task = WorkflowTask.parse({ id: this.deps.ids.uuid(), sessionId: pin.id, planRevisionId: view.revision.id, planDigest: view.planDigest, approvalId: approval.request.id, mode: pin.mode, policyVersion: pin.policyVersion, model: view.revision.model, modelDigest: view.revision.modelDigest, patchId, patchRevisionId: null, state: "running", contextDigest: hash({ files: view.revision.contextFiles, feedback: view.revision.feedback }), startedAt: this.deps.clock.nowIso(), finishedAt: null, error: null, usage: null, editCount: 0, proposedEdits: [], editsDigest: null });
    this.assertPin(pin, view.revision.modelDigest);
    this.deps.service.reviewTransaction(pin.id, this.event(view.revision.id, task.id, "running", task.planDigest), tx => { tx.workflow.saveApproval({ ...approval, consumedAt: this.deps.clock.nowIso() }); tx.workflow.saveTask(task); });
    this.launch(task, pin, async job => { await this.generate(task, view, job); }); return task;
  }
  private launch(task: WorkflowTask, pin: Session, work: (active: Active) => Promise<void>): void {
    const job: Active = { pin, controller: new AbortController(), done: Promise.resolve(), mutationStarted: false,deadline:null,timedOut:false }; this.active.set(task.id, job);
    job.done = Promise.resolve().then(() => work(job)).catch(error => {
      const current = this.deps.uow.read(tx => tx.workflow.task(task.id));
      if (!current || !["running", "waiting_approval"].includes(current.state)) return;
      const timedOut = job.timedOut && !job.mutationStarted;
      const code = job.mutationStarted ? "UNKNOWN_OUTCOME" : timedOut ? "BUDGET_EXCEEDED" : isDomainError(error) ? error.code : "INVALID_MESSAGE";
      const text = timedOut ? "The model did not finish within this task's time limit. No files changed. Use a faster model or a smaller request." : isDomainError(error) ? error.message.slice(0, 1024) : "workflow output/state validation failed";
      const failed=this.saveTask({ ...current, state: job.controller.signal.aborted && !timedOut && code !== "UNKNOWN_OUTCOME" ? "cancelled" : "failed", finishedAt: this.deps.clock.nowIso(), error: { code, message: text } });
      this.deps.service.recordEvent(failed.sessionId,{kind:'log',level:failed.state==='cancelled'||text.startsWith('The model found nothing to change')?'info':'error',message:`Workflow task ${failed.id} (plan ${failed.planRevisionId}): ${code}: ${failed.error!.message}`});
    }).finally(() => this.active.delete(task.id));
  }
  /** A local model often serves one request at a time. Waiting behind a chat reply is capped separately and does not
   * use up the request's own time limit, which then starts with the first output. An agent's grant deadline stays absolute. */
  private modelBudget(ms: number, expired: () => void, deadline: number | null = null): { started: () => void; clear: () => void } {
    const limit = (value: number) => Math.max(1, Math.min(value, deadline === null ? Infinity : deadline - Date.now()));
    let queued = this.deps.service.activeRunCount > 0, timer = setTimeout(expired, limit(queued ? QUEUE_MS + ms : ms));
    return { started: () => { if (!queued) return; queued = false; clearTimeout(timer); timer = setTimeout(expired, limit(ms)); }, clear: () => { clearTimeout(timer); } };
  }
  private guard(job: Active, digest: string): void { if(job.deadline!==null&&Date.now()>=job.deadline)throw new DomainError("BUDGET_EXCEEDED","Autonomous grant wall-clock deadline exhausted."); if (job.controller.signal.aborted) throw new DomainError("CANCELLED", "workflow cancelled"); this.assertPin(job.pin, digest); }
  private async generate(task: WorkflowTask, view: WorkflowPlanView, job: Active, direct = false): Promise<WorkflowTask> {
    const plan = view.revision; let remaining = plan.budget.maxOutputTokens; let usage: Usage | null = null; let calls = 0;
    const virtual = new Map(plan.contextFiles.map(f => [f.path, { ...f }])); const final = new Map<string, WorkflowEdit>();
    const budget = this.modelBudget(plan.budget.timeoutMs, () => { job.timedOut = true; job.controller.abort(); }, job.deadline);
    try {
      for (let round = 1; round <= plan.budget.maxRounds; round++) {
        this.guard(job, plan.modelDigest);
        const { contextFiles: _sent, feedback: _feedback, ...approved } = plan; void _sent; void _feedback; // sent once, below
        const packet = { plan: approved, files: [...virtual.values()], feedback: plan.feedback, round };
        if (Buffer.byteLength(JSON.stringify(packet)) > plan.budget.maxContextBytes || remaining < 1) throw new DomainError("BUDGET_EXCEEDED", "required workflow context/token budget exhausted");
        const cap = Math.min(remaining, Math.max(256, Math.floor(plan.budget.maxOutputTokens / plan.budget.maxRounds)));
        const result = await this.deps.service.workflowInfer({ sessionId: task.sessionId, phase: "code", planRevisionId: plan.id, taskId: task.id, modelDigest: plan.modelDigest, packet, editPaths: plan.scope, maxOutputTokens: cap, maxContextBytes: plan.budget.maxContextBytes }, job.controller.signal, budget.started);
        this.guard(job, plan.modelDigest);
        let rawOutput:unknown;try{rawOutput=JSON.parse(result.text);}catch{throw new DomainError("INVALID_MESSAGE","The model returned invalid JSON edit output. No original files changed.");}
        if(rawOutput&&typeof rawOutput==='object'&&'version' in rawOutput){
          const versioned=WorkflowCodeOutputV3.safeParse(rawOutput);
          if(!versioned.success)throw new DomainError('INVALID_MESSAGE',`The model's answer was not a valid file edit: ${invalidEditReason(rawOutput,versioned.error.issues)}. No project files changed and nothing was resent. Run the task again, or choose a stronger model.`.slice(0,1024));
          rawOutput={done:versioned.data.done,edits:versioned.data.edits.map(edit=>{
            const base=virtual.get(edit.path);
            if(!base)throw new DomainError('POLICY_DENIED','Model edit path is outside the pinned scope.');
            return {...edit,beforeHash:base.hash};
          })};
        }
        const checkedOutput=WorkflowCodeOutputV2.safeParse(rawOutput);
        if(!checkedOutput.success)throw new DomainError("INVALID_MESSAGE",`The model edit output failed its contract at ${checkedOutput.error.issues.slice(0,3).map(issue=>issue.path.join('.')||'root').join(', ')}. No original files changed.`);
        const output=checkedOutput.data;
        remaining -= result.usage.outputTokens ?? cap;
        if (remaining < 0) throw new DomainError("BUDGET_EXCEEDED", "reported model usage exceeds workflow reservation");
        usage = usage === null ? result.usage : { inputTokens: sum(usage.inputTokens, result.usage.inputTokens), outputTokens: sum(usage.outputTokens, result.usage.outputTokens), costMicroUsd: sum(usage.costMicroUsd, result.usage.costMicroUsd), billing: usage.billing === result.usage.billing ? usage.billing : "unknown" };
        for (const edit of output.edits) {
          calls++; const previous = virtual.get(edit.path);
          if (calls > plan.budget.maxEdits || !previous || previous.hash !== edit.beforeHash) throw new DomainError("POLICY_DENIED", "model edit is outside scope, stale or over budget");
          const full = "replacements" in edit ? applyReplacements(edit, previous.text) : edit;
          const text = full.text ?? ""; virtual.set(edit.path, { path: edit.path, text, hash: textHash(text) });
          final.set(edit.path, { ...full, beforeHash: plan.contextFiles.find(f => f.path === edit.path)!.hash });
        }
        if (!output.done) continue;
        // Returning a file unchanged is not an edit. An empty new file is kept: it also hashes like an absent one.
        const proposedEdits = [...final.values()].filter(edit => !edit.text || textHash(edit.text) !== edit.beforeHash).sort((a, b) => a.path.localeCompare(b.path));
        if (!proposedEdits.length) throw new DomainError("INVALID_MESSAGE", `The model found nothing to change in ${plan.scope.join(", ")}. If you want something different, add a comment that names the file and says exactly what it should do. No files changed.`.slice(0, 1024));
        const syntax=checkSyntax(proposedEdits);
        this.guard(job,plan.modelDigest);
        if(syntax.diagnostics.length)throw new DomainError('INVALID_MESSAGE',`Proposed syntax failed: ${formatDiagnostics(syntax.diagnostics)}. No extra model call was made; original files unchanged.`.slice(0,1024));
        this.deps.service.recordEvent(task.sessionId,{kind:'log',level:'info',message:`Syntax parsing: ${syntax.checked.length} checked, ${syntax.skipped.length} skipped. This does not prove runtime behavior.`});
        if (Buffer.byteLength(JSON.stringify(proposedEdits)) > 24 * 1024) throw new DomainError("BUDGET_EXCEEDED", "proposed edit batch exceeds immutable approval frame budget");
        // Only the trusted direct-request call stack keeps the task running into private staging; every other path waits for exact batch approval.
        return this.saveTask(WorkflowTask.parse({ ...task, state: direct ? "running" : "waiting_approval", usage, editCount: calls, proposedEdits, editsDigest: hash(proposedEdits) }));
      }
      throw new DomainError("BUDGET_EXCEEDED", "workflow JSON edit round limit reached");
    } finally { budget.clear(); }
  }
  private async applyBatch(task: WorkflowTask, view: WorkflowPlanView, job: Active,keepLease=false): Promise<void> {
    const pin = job.pin; const plan = view.revision; this.guard(job, plan.modelDigest); await this.checkPlan(pin, view);
    if(!keepLease)await this.review(pin, "patch.close", { sessionId: pin.id }, plan.modelDigest);
    await this.review(pin, "patch.prepare", { sessionId: pin.id }, plan.modelDigest);
    let parent: PatchView | null = null;
    if (plan.parentRevisionId) {
      parent = await this.review(pin, "patch.get", { sessionId: pin.id, revisionId: plan.parentRevisionId }, plan.modelDigest);
      for (const file of parent.revision.files) { this.guard(job, plan.modelDigest); const text = file.afterHash === null ? null : (await this.review(pin, "patch.content", { sessionId: pin.id, revisionId: parent.revision.id, path: file.path, side: "new" }, plan.modelDigest)).text; job.mutationStarted = true; await this.review(pin, "patch.edit", { sessionId: pin.id, path: file.path, text }, plan.modelDigest); }
    }
    for (const edit of task.proposedEdits) { this.guard(job, plan.modelDigest); job.mutationStarted = true; await this.review(pin, "patch.edit", { sessionId: pin.id, path: edit.path, text: edit.text }, plan.modelDigest); }
    this.guard(job, plan.modelDigest);
    const requiredTests = Array.from({ length: Math.max(1, parent?.revision.requiredTests.length ?? 0) }, () => this.deps.ids.uuid());
    const patch = await this.review(pin, "patch.capture", { sessionId: pin.id, patchId: task.patchId, scope: plan.scope, requiredTests }, plan.modelDigest);
    this.guard(job, plan.modelDigest); this.saveTask({ ...task, state: "review_pending", patchRevisionId: patch.revision.id, finishedAt: this.deps.clock.nowIso() });
  }
  recover(): number {
    let count = 0;
    for (const session of this.deps.uow.read(tx => ["active", "running", "closed"].flatMap(status => tx.sessions.listByStatus(status as Session["status"])))) for (const task of this.deps.uow.read(tx => tx.workflow.tasks(session.id))) if (task.state === "running") { this.saveTask({ ...task, state: "interrupted", finishedAt: this.deps.clock.nowIso(), error: { code: "UNKNOWN_OUTCOME", message: "worker restarted; no model, scratch edit or apply replayed" } }); count++; }
    return count;
  }
  async close(): Promise<void> { this.disposed = true; this.unsubscribe(); for (const controller of this.planners) controller.abort(); for (const job of this.active.values()) job.controller.abort(); await Promise.allSettled([...this.active.values()].map(job => job.done).concat([...this.controls].map(p => p.then(() => {})))); this.planRequests.clear(); this.editRequests.clear(); }
}
