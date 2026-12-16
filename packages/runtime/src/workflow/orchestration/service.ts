/** Bounded text-only orchestration; exact human decisions precede native scratch materialization. */
import { createHash } from "node:crypto";
import { canonicalJson, AgentAllocation,AgentOrchestratorRuntimeMethods, OrchestratorRun, OrchestratorPlan, OrchestratorRuntimeMethods,  type OrchestratorApprovalRequest, type Session, type EventPayload, type PatchView } from "@agent-studio/contracts";
import type { ScopedReadPort } from "../../context/read-cache.js";
import type { RuntimeService } from "../../application/runtime-service.js";
import type { ReviewService } from "../../review/review-service.js";
import type { UnitOfWork, Clock, IdGenerator } from "../../ports/index.js";
import { DomainError, isDomainError } from "../../domain/errors.js";
import { OrchestratorScheduler, initialSchedulerSnapshot, validateOrchestratorPlan,validateTaskTopology } from "./scheduler.js";
import type { SchedulerSnapshot } from "./ports.js";
const Methods={...OrchestratorRuntimeMethods,...AgentOrchestratorRuntimeMethods};
type Method=keyof typeof Methods;
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const textHash = (value: string) => createHash("sha256").update(value).digest("hex");
export interface OrchestratorServiceDeps { reads?: ScopedReadPort; service: RuntimeService; review: Pick<ReviewService, "handle" | "withExclusive">; uow: UnitOfWork; ids: IdGenerator; clock: Clock }
type Active = { pin: Session; engine: OrchestratorScheduler; done: Promise<void>; cancellationRequested: boolean };
export class OrchestratorService {
  private disposed = false;
  private busy = false;
  private readonly active = new Map<string, Active>();
  private readonly controls = new Set<Promise<unknown>>();
  private readonly pending = new Map<string, { request: OrchestratorApprovalRequest; digest: string }>();
  private readonly unsubscribe: () => void;
  constructor(private readonly deps: OrchestratorServiceDeps) {
    this.unsubscribe = deps.service.subscribe(() => { for (const job of this.active.values()) { if (job.cancellationRequested) continue; try { this.pin(job.pin); } catch { job.cancellationRequested = true; job.engine.cancel(); } } });
  }
  private session(id: string, mode?: "ORCHESTRATOR" | "REVIEWER"): Session {
    const s = this.deps.service.getSession(id);
    if (mode && (s.status !== "active" || s.mode !== mode)) throw new DomainError("POLICY_DENIED", `an active ${mode} session is required`);
    return s;
  }
  private pin(pin: Session): void {
    const now = this.deps.service.getSession(pin.id);
    if (this.disposed || now.status !== "active" || now.workspaceId !== pin.workspaceId || now.mode !== pin.mode || now.policy !== pin.policy || now.policyVersion !== pin.policyVersion) throw new DomainError("STALE_BASE", "orchestration session/workspace/mode/policy changed");
  }
  private run(pin: Session, id: string): OrchestratorRun {
    const value = this.deps.uow.read(tx => tx.orchestration.run(id));
    if (!value || value.plan.sessionId !== pin.id || value.plan.workspaceId !== pin.workspaceId) throw new DomainError("POLICY_DENIED", "orchestration belongs to another session/workspace");
    return value;
  }
  private event(value: OrchestratorRun, change: string = value.state): EventPayload { return { kind: "orchestrator.changed", runId: value.plan.id, taskId: null, change }; }
  private save(value: OrchestratorRun, change?: string): OrchestratorRun {
    const parsed = OrchestratorRun.safeParse(value);
    if (!parsed.success) throw new DomainError("BUDGET_EXCEEDED", "orchestration evidence exceeds immutable record bounds");
    return this.deps.service.reviewTransaction(value.plan.sessionId, this.event(value, change), tx => { tx.orchestration.saveRun(parsed.data); return parsed.data; });
  }
  private noOtherWriter(pin: Session, runId?: string): void {
    if (this.deps.uow.read(tx => tx.workflow.tasks(pin.id)).some(t => ["running", "waiting_approval"].includes(t.state))) throw new DomainError("CONFLICT", "finish or cancel the existing single-model workflow first");
    if (this.deps.uow.read(tx => tx.orchestration.runs(pin.id)).some(r => r.plan.id !== runId && ["approved", "running", "paused", "waiting_approval"].includes(r.state))) throw new DomainError("CONFLICT", "finish or cancel the existing orchestration first");
  }
  private planPin(pin: Session, run: OrchestratorRun): void {
    this.pin(pin);
    if (run.plan.mode !== pin.mode || run.plan.policyVersion !== pin.policyVersion || run.plan.executionPolicy !== pin.policy) throw new DomainError("STALE_BASE", "approved orchestration policy changed; create a new plan");
  }
  private async targets(pin: Session, plan: OrchestratorPlan): Promise<void> {
    const old = plan.tasks.flatMap(t => t.models), current = await this.deps.service.orchestratorModels(pin.id, old.map(t => t.model)); this.pin(pin);
    if (current.length !== old.length || current.some((t, i) => canonicalJson(t) !== canonicalJson(old[i]))) throw new DomainError("STALE_BASE", "orchestration target configuration/capabilities changed");
  }
  private async source(pin: Session, workspace: { baseCommit: string; snapshotDigest: string }, scope: string[], modelDigest: string, path: string, request: (method: string, params: unknown) => Promise<unknown>, expectedHash?: string) {
    const load = async () => { const { text } = await request("patch.base.content", { sessionId: pin.id, path }) as { text: string }; this.pin(pin); return { path, text, hash: textHash(text) }; };
    const value = this.deps.reads ? await this.deps.reads.get({ workspaceId: pin.workspaceId, sessionId: pin.id, mode: pin.mode, policy: pin.policy, policyVersion: pin.policyVersion, modelDigest, baseCommit: workspace.baseCommit, snapshotDigest: workspace.snapshotDigest, scope, path }, load, undefined, expectedHash) : await load();
    if (expectedHash && value.hash !== expectedHash) throw new DomainError("STALE_BASE", "orchestration scoped source changed");
    this.pin(pin); return value;
  }
  private async fresh(pin: Session, run: OrchestratorRun): Promise<void> {
    this.planPin(pin, run); this.noOtherWriter(pin, run.plan.id); await this.targets(pin, run.plan);
    await this.deps.review.withExclusive(async request => {
      try {
        await request("patch.prepare", { sessionId: pin.id }); this.pin(pin);
        const workspace = await request("patch.workspace", { sessionId: pin.id }) as { strictExecution: boolean; baseCommit: string; snapshotDigest: string } | null;
        if (!workspace?.strictExecution || workspace.baseCommit !== run.plan.baseCommit || workspace.snapshotDigest !== run.plan.baseManifestHash) throw new DomainError("STALE_BASE", "orchestration base changed");
        for (const file of run.plan.files) await this.source(pin, workspace, run.plan.scope, hash(run.plan.tasks.flatMap(t => t.models.map(m => m.modelDigest))), file.path, request, file.hash);
      } finally { await request("patch.close", { sessionId: pin.id }); }
    });
    await this.targets(pin, run.plan); this.planPin(pin, run);
  }
  async handle(method: string, raw: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("CANCELLED", "orchestration stopped");
    if (!Object.hasOwn(Methods, method)) throw new DomainError("INVALID_MESSAGE", "unknown orchestration method");
    const key = method as Method, parsed = Methods[key].params.safeParse(raw);
    if (!parsed.success) throw new DomainError("INVALID_MESSAGE", "invalid orchestration parameters");
    const readOnly = ["orchestrator.models", "orchestrator.get", "orchestrator.list"].includes(method);
    if (this.busy && !readOnly) throw new DomainError("CONFLICT", "another orchestration control is pending");
    const own = !this.busy && !readOnly; if (own) this.busy = true;
    const operation = this.execute(key, parsed.data); this.controls.add(operation);
    try { return Methods[key].result.parse(await operation); } finally { this.controls.delete(operation); if (own) this.busy = false; }
  }
  private async execute(method: Method, raw: unknown): Promise<unknown> {
    const common = Methods[method].params.parse(raw), pin = this.session(common.sessionId);
    if(method==='orchestrator.suggest'){
      this.session(pin.id,'ORCHESTRATOR');const input=AgentOrchestratorRuntimeMethods[method].params.parse(raw);
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
      try{const result=await this.deps.service.workflowInfer({sessionId:pin.id,modelDigest:input.expectedModelDigest,planRevisionId:null,taskId:null,phase:'plan',agentAllocation:true,packet:{instruction:input.instruction,scope:input.scope,maxAgents:input.maxAgents},maxOutputTokens:4096,maxContextBytes:32768},controller.signal);this.pin(pin);
       const allocation=AgentAllocation.parse(JSON.parse(result.text));if(allocation.agents.length>input.maxAgents)throw new DomainError('BUDGET_EXCEEDED','Planner exceeded the selected agent count. Nothing was started.');validateTaskTopology(allocation.agents,input.scope);
       this.deps.service.recordEvent(pin.id,{kind:'log',level:'info',message:`Orchestrator proposed ${allocation.agents.length} agents within limit ${input.maxAgents}; no worker, process or source change started. Exact role/scope/model/cost review remains required.`});return allocation;
      }finally{clearTimeout(timer);}
    }
    switch (method) {
      case "orchestrator.models": { const p = OrchestratorRuntimeMethods[method].params.parse(raw); return this.deps.service.orchestratorModels(pin.id, p.models); }
      case "orchestrator.create": return this.create(this.session(pin.id, "ORCHESTRATOR"), OrchestratorRuntimeMethods[method].params.parse(raw));
      case "orchestrator.get": return this.run(pin, OrchestratorRuntimeMethods[method].params.parse(raw).runId);
      case "orchestrator.list": {
        const p = OrchestratorRuntimeMethods[method].params.parse(raw), runs = this.deps.uow.read(tx => tx.orchestration.runs(pin.id)).reverse(), index = p.afterId === null ? -1 : runs.findIndex(r => r.plan.id === p.afterId);
        if (p.afterId !== null && index < 0) throw new DomainError("STALE_BASE", "orchestration cursor changed");
        const values = runs.slice(index + 1, index + 1 + p.limit);
        return { items: values.map(r => ({ id: r.plan.id, state: r.state, planDigest: r.planDigest, createdAt: r.plan.createdAt, taskCount: r.plan.tasks.length, completedTasks: r.tasks.filter(t => t.state === "succeeded").length, patchRevisionId: r.patchRevisionId })), nextCursor: runs.length > index + 1 + values.length ? values.at(-1)!.plan.id : null };
      }
      case "orchestrator.assess": return this.assess(this.session(pin.id, "ORCHESTRATOR"), OrchestratorRuntimeMethods[method].params.parse(raw));
      case "orchestrator.decide": return this.decide(this.session(pin.id, "ORCHESTRATOR"), OrchestratorRuntimeMethods[method].params.parse(raw));
      case "orchestrator.start": { const p = OrchestratorRuntimeMethods[method].params.parse(raw), current = this.run(pin, p.runId); this.assertDigest(current, p.planDigest); return this.start(this.session(pin.id, "ORCHESTRATOR"), current); }
      case "orchestrator.pause": case "orchestrator.resume": case "orchestrator.cancel": {
        const p = OrchestratorRuntimeMethods[method].params.parse(raw), current = this.run(pin, p.runId); this.assertDigest(current, p.planDigest);
        const job = this.active.get(current.plan.id);
        if (method === "orchestrator.cancel") {
          if (job) { job.engine.cancel(); return this.run(pin, current.plan.id); }
          if (["proposed", "approved", "waiting_approval"].includes(current.state)) return this.save({ ...current, state: "cancelled", finishedAt: this.deps.clock.nowIso(), error: { code: "CANCELLED", message: "human cancelled; no operation replayed" } });
          return current;
        }
        this.session(pin.id, "ORCHESTRATOR"); this.planPin(pin, current);
        if (!job) throw new DomainError("CONFLICT", "no resumable live scheduler; interrupted runs require a new plan");
        if (method === "orchestrator.resume") { await this.targets(pin, current.plan); job.engine.resume(); } else job.engine.pause();
        return this.run(pin, current.plan.id);
      }
      case "orchestrator.integrate": { const p = OrchestratorRuntimeMethods[method].params.parse(raw), current = this.run(pin, p.runId); this.assertDigest(current, p.planDigest); if (current.editsDigest !== p.editsDigest) throw new DomainError("STALE_BASE", "merged bytes changed"); return this.integrate(this.session(pin.id, "ORCHESTRATOR"), current); }
      case "orchestrator.reviewerGate": return this.reviewerGate(this.session(pin.id, "REVIEWER"), OrchestratorRuntimeMethods[method].params.parse(raw));
    }
  }
  private assertDigest(run: OrchestratorRun, digest: string): void { if (run.planDigest !== digest) throw new DomainError("STALE_BASE", "orchestration plan changed"); }
  private async create(pin: Session, p: ReturnType<(typeof OrchestratorRuntimeMethods)["orchestrator.create"]["params"]["parse"]>): Promise<OrchestratorRun> {
    this.noOtherWriter(pin);
    const refs = p.tasks.flatMap(t => t.models), targets = await this.deps.service.orchestratorModels(pin.id, refs); this.pin(pin);
    if (p.expectedModelDigests.length !== targets.length || targets.some((t, i) => t.modelDigest !== p.expectedModelDigests[i])) throw new DomainError("STALE_BASE", "displayed orchestration targets changed before source capture");
    let offset = 0;
    const tasks = p.tasks.map(task => ({ ...task, models: targets.slice(offset, offset += task.models.length) }));
    const capture = await this.deps.review.withExclusive(async request => {
      try {
        await request("patch.prepare", { sessionId: pin.id }); this.pin(pin);
        const workspace = await request("patch.workspace", { sessionId: pin.id }) as { strictExecution: boolean; baseCommit: string; snapshotDigest: string; reason?: string | null } | null;
        if (!workspace?.strictExecution) throw new DomainError("UNSUPPORTED_ISOLATION", `orchestration requires a trusted clean local snapshot. ${workspace?.reason?.slice(0,512)??""}`.trim());
        const files = [];
        for (const path of p.scope) files.push(await this.source(pin, workspace, p.scope, hash(tasks.flatMap(t => t.models.map(m => m.modelDigest))), path, request));
        return { workspace, files };
      } finally { await request("patch.close", { sessionId: pin.id }); }
    });
    const parsed = OrchestratorPlan.safeParse({ id: this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, baseCommit: capture.workspace.baseCommit, baseManifestHash: capture.workspace.snapshotDigest, mode: pin.mode, policyVersion: pin.policyVersion, executionPolicy: pin.policy, instruction: p.instruction, scope: p.scope, tasks, files: capture.files, policy: p.policy, createdAt: this.deps.clock.nowIso() });
    if (!parsed.success) throw new DomainError("BUDGET_EXCEEDED", "orchestration immutable plan exceeds bounded context");
    validateOrchestratorPlan(parsed.data); await this.targets(pin, parsed.data); this.pin(pin);
    const snapshot = initialSchedulerSnapshot(parsed.data);
    return this.save({ plan: parsed.data, planDigest: hash(parsed.data), patchId: this.deps.ids.uuid(), ...snapshot, state: "proposed", patchRevisionId: null, reviewerReviewId: null, startedAt: null, finishedAt: null });
  }
  private checkRequest(pin: Session, request: OrchestratorApprovalRequest): void {
    if (request.sessionId !== pin.id || request.workspaceId !== pin.workspaceId || request.mode !== pin.mode || request.policyVersion !== pin.policyVersion || request.expiresAt <= Date.now()) throw new DomainError("STALE_BASE", "orchestration approval context changed or expired");
  }
  private async assess(pin: Session, p: ReturnType<(typeof OrchestratorRuntimeMethods)["orchestrator.assess"]["params"]["parse"]>) {
    const run = this.run(pin, p.runId);
    if (p.phase === "plan" ? run.state !== "proposed" : run.state !== "waiting_approval" || !run.editsDigest || !run.edits.length) throw new DomainError("CONFLICT", "orchestration is not awaiting this human decision");
    await this.fresh(pin, run);
    for (const [id, value] of this.pending) if (value.request.expiresAt <= Date.now()) this.pending.delete(id);
    if (this.pending.size >= 128) throw new DomainError("BUDGET_EXCEEDED", "pending orchestration approval quota reached");
    const request: OrchestratorApprovalRequest = { id: this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, runId: run.plan.id, planDigest: run.planDigest, editsDigest: p.phase === "plan" ? null : run.editsDigest, phase: p.phase, mode: pin.mode, policyVersion: pin.policyVersion, expiresAt: Date.now() + 60000 };
    const digest = hash(request); this.pending.set(request.id, { request, digest }); return { request, requestDigest: digest, run };
  }
  private async decide(pin: Session, p: ReturnType<(typeof OrchestratorRuntimeMethods)["orchestrator.decide"]["params"]["parse"]>) {
    const pending = this.pending.get(p.request.id), run = this.run(pin, p.request.runId); this.checkRequest(pin, p.request);
    if (!pending || pending.digest !== p.shownDigest || hash(p.request) !== pending.digest || canonicalJson(p.request) !== canonicalJson(pending.request) || run.planDigest !== p.request.planDigest || p.request.editsDigest !== (p.request.phase === "plan" ? null : run.editsDigest)) throw new DomainError("STALE_BASE", "orchestration approval does not bind the displayed proposal");
    if (p.request.phase === "plan" ? run.state !== "proposed" : run.state !== "waiting_approval") throw new DomainError("CONFLICT", "orchestration decision was already consumed");
    await this.fresh(pin, run); this.pending.delete(p.request.id);
    if (p.decision === "deny") return { accepted: false, run: this.save({ ...run, state: "cancelled", finishedAt: this.deps.clock.nowIso(), error: { code: "CANCELLED", message: "human denied the exact orchestration proposal" } }, "decision_denied") };
    const updated = p.request.phase === "plan" ? { ...run, state: "approved" as const } : run;
    return this.deps.service.reviewTransaction(pin.id, this.event(updated, `decision_${p.request.phase}_approved`), tx => { tx.orchestration.saveApproval({ request: p.request, requestDigest: pending.digest, approvedAt: this.deps.clock.nowIso(), consumedAt: null }); tx.orchestration.saveRun(updated); return { accepted: true, run: updated }; });
  }
  private approval(pin: Session, run: OrchestratorRun, phase: "plan" | "edits") {
    const approval = this.deps.uow.read(tx => tx.orchestration.approval(run.plan.id, phase));
    if (!approval || approval.consumedAt !== null || approval.request.planDigest !== run.planDigest || approval.request.editsDigest !== (phase === "plan" ? null : run.editsDigest)) throw new DomainError("APPROVAL_REQUIRED", `approve the exact orchestration ${phase} before dispatch`);
    this.checkRequest(pin, approval.request); return approval;
  }
  private async start(pin: Session, run: OrchestratorRun): Promise<OrchestratorRun> {
    if (run.state !== "approved") throw new DomainError("APPROVAL_REQUIRED", "approve the exact orchestration plan before starting");
    if (this.active.size) throw new DomainError("CONFLICT", "another scheduler is active");
    const approval = this.approval(pin, run, "plan"); await this.fresh(pin, run);
    const running = { ...run, state: "running" as const, startedAt: this.deps.clock.nowIso() };
    this.deps.service.reviewTransaction(pin.id, this.event(running), tx => { tx.orchestration.saveApproval({ ...approval, consumedAt: this.deps.clock.nowIso() }); tx.orchestration.saveRun(running); });
    const engine = new OrchestratorScheduler({ plan: run.plan, now: () => this.deps.clock.nowIso(), infer: async (input, signal) => {
      this.planPin(pin, run); await this.targets(pin, run.plan); this.noOtherWriter(pin, run.plan.id);
      const result = await this.deps.service.orchestratorInfer({ sessionId: pin.id, runId: run.plan.id, taskId: input.taskId, model: input.target.model, modelDigest: input.target.modelDigest, packet: input.packet, phase: input.phase, dataPolicy: input.dataPolicy, maxContextBytes: input.maxContextBytes, maxOutputTokens: input.maxOutputTokens }, signal);
      this.planPin(pin, run); await this.targets(pin, run.plan); return result;
    }, onChange: snapshot => this.updateSnapshot(pin, run.plan.id, snapshot) });
    const job: Active = { pin, engine, done: Promise.resolve(), cancellationRequested: false }; this.active.set(run.plan.id, job);
    job.done = Promise.resolve().then(() => engine.start()).then(() => {}).catch(error => {
      const current = this.run(pin, run.plan.id);
      if (["running", "paused"].includes(current.state)) this.save({ ...current, state: "failed", finishedAt: this.deps.clock.nowIso(), error: { code: isDomainError(error) ? error.code : "INVALID_MESSAGE", message: isDomainError(error) ? error.message.slice(0, 1024) : "orchestration output/evidence failed validation" } });
    }).finally(() => this.active.delete(run.plan.id));
    return this.run(pin, run.plan.id);
  }
  private updateSnapshot(pin: Session, runId: string, snapshot: SchedulerSnapshot): void {
    const current = this.run(pin, runId);
    const terminal = ["waiting_approval", "failed", "cancelled", "interrupted"].includes(snapshot.state);
    this.save({ ...current, ...snapshot, finishedAt: terminal ? this.deps.clock.nowIso() : null });
  }
  private async integrate(pin: Session, run: OrchestratorRun): Promise<OrchestratorRun> {
    if (run.state !== "waiting_approval" || !run.editsDigest || !run.edits.length || run.patchRevisionId !== null) throw new DomainError("CONFLICT", "orchestration has no unmaterialized merged batch");
    const approval = this.approval(pin, run, "edits"); await this.fresh(pin, run);
    const integrating = { ...run, state: "running" as const, finishedAt: null };
    this.deps.service.reviewTransaction(pin.id, this.event(integrating, "integration_started"), tx => { tx.orchestration.saveApproval({ ...approval, consumedAt: this.deps.clock.nowIso() }); tx.orchestration.saveRun(integrating); });
    let mutationStarted = false;
    try {
      const patch = await this.deps.review.withExclusive(async request => {
        await request("patch.close", { sessionId: pin.id }); await request("patch.prepare", { sessionId: pin.id }); this.planPin(pin, run);
        const workspace = await request("patch.workspace", { sessionId: pin.id }) as { baseCommit: string; snapshotDigest: string };
        if (workspace.baseCommit !== run.plan.baseCommit || workspace.snapshotDigest !== run.plan.baseManifestHash) throw new DomainError("STALE_BASE", "orchestration base changed before materialization");
        for (const edit of run.edits) { this.planPin(pin, run); mutationStarted = true; await request("patch.edit", { sessionId: pin.id, path: edit.path, text: edit.text }); }
        this.planPin(pin, run); mutationStarted = true;
        return await request("patch.capture", { sessionId: pin.id, patchId: run.patchId, scope: run.plan.scope, requiredTests: [this.deps.ids.uuid()] }) as PatchView;
      });
      this.planPin(pin, run);
      return this.save({ ...integrating, state: "review_pending", patchRevisionId: patch.revision.id, finishedAt: this.deps.clock.nowIso() }, "review_pending");
    } catch (error) {
      const code = mutationStarted ? "UNKNOWN_OUTCOME" : isDomainError(error) ? error.code : "INVALID_MESSAGE";
      this.save({ ...integrating, state: "failed", finishedAt: this.deps.clock.nowIso(), error: { code, message: mutationStarted ? "scratch materialization outcome requires inspection; no mutation was retried" : "orchestration integration refused before scratch edits" } });
      throw new DomainError(code, "orchestration integration failed; inspect retained patch/run evidence before any new plan");
    }
  }
  private reviewerGate(pin: Session, p: ReturnType<(typeof OrchestratorRuntimeMethods)["orchestrator.reviewerGate"]["params"]["parse"]>): OrchestratorRun {
    const run = this.run(pin, p.runId), review = this.deps.uow.read(tx => tx.reviewer.review(p.reviewId));
    if (run.state !== "review_pending" || !run.patchRevisionId || !review || review.state !== "completed" || review.sessionId !== pin.id || review.workspaceId !== pin.workspaceId || review.baseCommit !== run.plan.baseCommit || review.baseManifestHash !== run.plan.baseManifestHash || review.scope.kind !== "patch" || review.scope.patchRevisionId !== run.patchRevisionId || run.plan.scope.some(path => !review.scope.paths.includes(path)) || this.deps.uow.read(tx => tx.reviewer.findings(review.id)).length) throw new DomainError("APPROVAL_REQUIRED", "complete an exact whole-patch standalone REVIEWER review with no findings before attaching the gate");
    return this.save({ ...run, reviewerReviewId: review.id }, "reviewer_gate_attached");
  }
  recover(): number {
    let count = 0;
    for (const status of ["active", "running", "closed"] as const) for (const session of this.deps.uow.read(tx => tx.sessions.listByStatus(status))) for (const run of this.deps.uow.read(tx => tx.orchestration.runs(session.id))) if (["running", "paused"].includes(run.state)) {
      this.save({ ...run, state: "interrupted", finishedAt: this.deps.clock.nowIso(), error: { code: "UNKNOWN_OUTCOME", message: "runtime restarted; no child inference, reservation release or scratch mutation replayed" } }); count++;
    }
    return count;
  }
  async close(): Promise<void> { this.disposed = true; this.unsubscribe(); for (const job of this.active.values()) job.engine.cancel(); await Promise.allSettled([...this.controls, ...[...this.active.values()].map(job => job.done)]); this.pending.clear(); }
}
