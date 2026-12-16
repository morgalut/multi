/** Read-only source review. Models receive bounded data, never native or approval ports. */
import { FindingCandidate, ReviewerFinding, ReviewerModelOutput, ReviewerRecord, ReviewerRuntimeMethods, type ReviewerRuntimeMethod, type ReviewerScope, type ReviewerFile, type Session, type EventPayload, type WorkflowPlanView } from "@agent-studio/contracts";
import type { RuntimeService } from "../application/runtime-service.js";
import type { ReviewService } from "./review-service.js";
import type { CodeService } from "../workflow/code-service.js";
import type { UnitOfWork, Clock, IdGenerator } from "../ports/index.js";
import { DomainError, isDomainError } from "../domain/errors.js";
import { analyzeReviewFiles } from "./analyzers/static.js";
import { candidateKey, candidateRootKey, reviewerHash as hash, reviewerTextHash as textHash, validateCitation } from "./provenance.js";

export interface ReviewerServiceDeps { service: RuntimeService; review: Pick<ReviewService, "handle">; workflow: Pick<CodeService, "handle">; uow: UnitOfWork; ids: IdGenerator; clock: Clock }
type Active = { pin: Session; controller: AbortController; done: Promise<void> };
export class ReviewerService {
  private disposed = false;
  private busy = false;
  private readonly active = new Map<string, Active>();
  private readonly controls = new Set<Promise<unknown>>();
  private readonly unsubscribe: () => void;
  constructor(private readonly deps: ReviewerServiceDeps) {
    this.unsubscribe = deps.service.subscribe(() => { for (const job of this.active.values()) { try { this.pin(job.pin); } catch { job.controller.abort(); } } });
  }
  private session(id: string, reviewer = false): Session {
    const s = this.deps.service.getSession(id);
    if (s.status !== "active" || reviewer && s.mode !== "REVIEWER") throw new DomainError("POLICY_DENIED", "source review requires an active REVIEWER session");
    return s;
  }
  private pin(pin: Session, modelDigest?: string): void {
    const current = this.deps.service.getSession(pin.id);
    if (this.disposed || current.status !== "active" || current.workspaceId !== pin.workspaceId || current.mode !== pin.mode || current.policy !== pin.policy || current.policyVersion !== pin.policyVersion) throw new DomainError("CONFLICT", "review session/workspace/mode/policy changed");
    if (modelDigest && this.deps.service.workflowModel(pin.id).modelDigest !== modelDigest) throw new DomainError("STALE_BASE", "selected review model/configuration changed");
  }
  private record(pin: Session, id: string): ReviewerRecord {
    const value = this.deps.uow.read(tx => tx.reviewer.review(id));
    if (!value || value.sessionId !== pin.id || value.workspaceId !== pin.workspaceId) throw new DomainError("POLICY_DENIED", "review does not belong to this session/workspace");
    return value;
  }
  private finding(pin: Session, id: string): ReviewerFinding {
    const value = this.deps.uow.read(tx => tx.reviewer.finding(id));
    if (!value || value.sessionId !== pin.id || value.workspaceId !== pin.workspaceId) throw new DomainError("POLICY_DENIED", "finding does not belong to this session/workspace");
    this.record(pin, value.reviewId); return value;
  }
  private event(reviewId: string, findingId: string | null, change: Extract<EventPayload, { kind: "reviewer.changed" }>["change"]): EventPayload { return { kind: "reviewer.changed", reviewId, findingId, change }; }
  private save(record: ReviewerRecord): ReviewerRecord { return this.deps.service.reviewTransaction(record.sessionId, this.event(record.id, null, record.state), tx => { tx.reviewer.saveReview(record); return record; }); }
  private async read(pin: Session, method: string, params: unknown, modelDigest?: string): Promise<unknown> {
    // A closed list is deliberate: this application port cannot dispatch source/scratch mutations.
    if (!["patch.workspace", "patch.base.content", "patch.get", "patch.content"].includes(method)) throw new DomainError("POLICY_DENIED", "reviewer native port is read-only");
    this.pin(pin, modelDigest); const result = await this.deps.review.handle(method, params); this.pin(pin, modelDigest); return result;
  }
  private page<T>(items: T[], afterId: string | null, limit: number, id: (value: T) => string) {
    const index = afterId === null ? -1 : items.findIndex(value => id(value) === afterId);
    if (afterId !== null && index < 0) throw new DomainError("STALE_BASE", "review cursor changed");
    const rest = items.slice(index + 1), values: T[] = []; let bytes = 128;
    for (const value of rest.slice(0, limit)) { const size = Buffer.byteLength(JSON.stringify(value)) + 1; if (bytes + size > 56 * 1024) break; values.push(value); bytes += size; }
    if (rest.length && !values.length) throw new DomainError("BUDGET_EXCEEDED", "review item cannot fit the response budget");
    return { items: values, nextCursor: rest.length > values.length ? id(values[values.length - 1]!) : null };
  }
  async handle(method: string, raw: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("CANCELLED", "reviewer stopped");
    if (!Object.hasOwn(ReviewerRuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", "unknown reviewer method");
    const key = method as ReviewerRuntimeMethod, parsed = ReviewerRuntimeMethods[key].params.safeParse(raw);
    if (!parsed.success) throw new DomainError("INVALID_MESSAGE", "invalid reviewer parameters");
    if (this.busy && !["reviewer.get", "reviewer.finding.get", "reviewer.findings", "reviewer.list", "reviewer.cancel", "reviewer.memoryPolicy"].includes(method)) throw new DomainError("CONFLICT", "another review control operation is active");
    const own = !this.busy; if (own) this.busy = true;
    const operation = this.execute(key, parsed.data); this.controls.add(operation);
    try { return ReviewerRuntimeMethods[key].result.parse(await operation); } finally { this.controls.delete(operation); if (own) this.busy = false; }
  }
  private async execute(method: ReviewerRuntimeMethod, raw: unknown): Promise<unknown> {
    const p = ReviewerRuntimeMethods[method].params.parse(raw), pin = this.session(p.sessionId);
    switch (method) {
      case "reviewer.model": return this.deps.service.workflowModel(pin.id);
      case "reviewer.memoryPolicy": return { automaticPromotion: false, promotionSupported: false, eligibleVerification: ["reproduced"], reason: "Only accepted independently reproduced insights may become project memory. This read-only profile cannot establish execution proof; promotion is disabled and repository/model instructions are never promoted." };
      case "reviewer.start": return this.start(this.session(pin.id, true), ReviewerRuntimeMethods[method].params.parse(raw));
      case "reviewer.get": return this.record(pin, ReviewerRuntimeMethods[method].params.parse(raw).reviewId);
      case "reviewer.list": { const q = ReviewerRuntimeMethods[method].params.parse(raw); return this.page(this.deps.uow.read(tx => tx.reviewer.reviews(pin.id)).reverse(), q.afterId, q.limit, v => v.id); }
      case "reviewer.findings": { const q = ReviewerRuntimeMethods[method].params.parse(raw); this.record(pin, q.reviewId); return this.page(this.deps.uow.read(tx => tx.reviewer.findings(q.reviewId)), q.afterId, q.limit, v => v.id); }
      case "reviewer.finding.get": return this.finding(pin, ReviewerRuntimeMethods[method].params.parse(raw).findingId);
      case "reviewer.cancel": {
        const record = this.record(pin, ReviewerRuntimeMethods[method].params.parse(raw).reviewId); this.active.get(record.id)?.controller.abort();
        return record.state === "running" ? this.save({ ...record, state: "cancelled", finishedAt: this.deps.clock.nowIso(), error: { code: "CANCELLED", message: "review cancelled; no source or scratch edits dispatched" } }) : record;
      }
      case "reviewer.disposition": return this.disposition(pin, ReviewerRuntimeMethods[method].params.parse(raw));
      case "reviewer.handoff": return this.handoff(pin, ReviewerRuntimeMethods[method].params.parse(raw));
    }
  }
  private async capture(pin: Session, scope: ReviewerScope, modelDigest: string): Promise<Pick<ReviewerRecord, "baseCommit" | "baseManifestHash" | "files" | "snapshotDigest">> {
    const prepared = scope.kind === "patch" ? null : await this.read(pin, "patch.workspace", { sessionId: pin.id }, modelDigest) as { baseCommit: string; snapshotDigest: string; strictExecution: boolean; reason?: string | null } | null;
    let baseCommit = prepared?.baseCommit, baseManifestHash = prepared?.snapshotDigest;
    const files: ReviewerFile[] = [];
    if (scope.kind === "patch") {
      const patch = await this.read(pin, "patch.get", { sessionId: pin.id, revisionId: scope.patchRevisionId }, modelDigest) as { revision: { baseCommit: string; baseManifestHash: string; files: { path: string }[] } };
      baseCommit = patch.revision.baseCommit; baseManifestHash = patch.revision.baseManifestHash;
      for (const path of scope.paths) {
        if (!patch.revision.files.some(f => f.path === path)) throw new DomainError("POLICY_DENIED", "review path is outside the immutable patch diff");
        for (const side of ["old", "new"] as const) { const { text } = await this.read(pin, "patch.content", { sessionId: pin.id, revisionId: scope.patchRevisionId, path, side }, modelDigest) as { text: string }; files.push({ path, side, text, hash: textHash(text) }); }
      }
    } else {
      if (!prepared?.strictExecution) throw new DomainError("UNSUPPORTED_ISOLATION", `review requires a trusted clean local snapshot. ${prepared?.reason?.slice(0,512)??""}`.trim());
      for (const path of scope.paths) {
        const { text } = await this.read(pin, "patch.base.content", { sessionId: pin.id, path }, modelDigest) as { text: string };
        if (scope.selection) {
          const lines = text.split("\n"); if (scope.selection.endLine >= lines.length) throw new DomainError("INVALID_MESSAGE", "review selection is outside the immutable file");
          const selected = lines.slice(scope.selection.startLine, scope.selection.endLine + 1).join("\n");
          files.push({ path, side: "base", text: selected, hash: textHash(text), contentHash: textHash(selected), startLineOffset: scope.selection.startLine });
        } else files.push({ path, side: "base", text, hash: textHash(text) });
      }
    }
    if (!baseCommit || !baseManifestHash || Buffer.byteLength(JSON.stringify(files)) > 32 * 1024) throw new DomainError("BUDGET_EXCEEDED", "review snapshot exceeds the bounded context profile");
    const value = { workspaceId: pin.workspaceId, baseCommit, baseManifestHash, scope, files };
    return { baseCommit, baseManifestHash, files, snapshotDigest: hash(value) };
  }
  private async start(pin: Session, input: ReturnType<(typeof ReviewerRuntimeMethods)["reviewer.start"]["params"]["parse"]>): Promise<ReviewerRecord> {
    if (this.active.size) throw new DomainError("CONFLICT", "another source review is running");
    const model = this.deps.service.workflowModel(pin.id); if (model.modelDigest !== input.expectedModelDigest) throw new DomainError("STALE_BASE", "selected review model changed before context capture");
    const existing = this.deps.uow.read(tx => tx.reviewer.reviews(pin.id)); if (existing.length >= 128) throw new DomainError("BUDGET_EXCEEDED", "review history quota reached");
    const parent = input.parentReviewId ? this.record(pin, input.parentReviewId) : null;
    if (parent && (parent.scope.paths.length !== input.scope.paths.length || parent.scope.paths.some(path => !input.scope.paths.includes(path)))) throw new DomainError("POLICY_DENIED", "re-review must retain the full declared path scope");
    if (parent && input.scope.selection && (!parent.scope.selection || input.scope.selection.startLine > parent.scope.selection.startLine || input.scope.selection.endLine < parent.scope.selection.endLine)) throw new DomainError("POLICY_DENIED", "re-review cannot narrow previously reviewed line coverage");
    const snapshot = await this.capture(pin, input.scope, model.modelDigest); this.pin(pin, model.modelDigest);
    const parsed = ReviewerRecord.safeParse({ id: this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, ...snapshot, scope: input.scope, ...model, includeModel: input.includeModel, budget: input.budget, parentReviewId: input.parentReviewId, state: "running", createdAt: this.deps.clock.nowIso(), finishedAt: null, usage: null, error: null });
    if (!parsed.success) throw new DomainError("BUDGET_EXCEEDED", "review metadata exceeds the immutable record budget");
    const record = this.save(parsed.data); const job: Active = { pin, controller: new AbortController(), done: Promise.resolve() }; this.active.set(record.id, job);
    job.done = Promise.resolve().then(() => this.analyze(record, job)).catch(error => {
      const current = this.deps.uow.read(tx => tx.reviewer.review(record.id)); if (current?.state !== "running") return;
      this.save({ ...current, state: job.controller.signal.aborted ? "cancelled" : "failed", finishedAt: this.deps.clock.nowIso(), error: { code: isDomainError(error) ? error.code : "INVALID_MESSAGE", message: isDomainError(error) ? error.message.slice(0, 1024) : "review output failed schema/provenance validation" } });
    }).finally(() => this.active.delete(record.id)); return record;
  }
  private async analyze(record: ReviewerRecord, job: Active): Promise<void> {
    const guard = () => { if (job.controller.signal.aborted) throw new DomainError("CANCELLED", "review cancelled"); this.pin(job.pin, record.modelDigest); };
    const timer = setTimeout(() => job.controller.abort(), record.budget.timeoutMs);
    try {
      guard(); const candidates = analyzeReviewFiles(record.files).filter(c => !record.scope.selection || c.citation.startLine >= record.scope.selection.startLine && c.citation.endLine <= record.scope.selection.endLine);
      let usage = null;
      if (record.includeModel) {
        const files = record.files.map(file => ({ ...file, startLineOffset: file.startLineOffset ?? 0 }));
        const result = await this.deps.service.reviewInfer({ sessionId: record.sessionId, reviewId: record.id, modelDigest: record.modelDigest, packet: { reviewId: record.id, snapshotDigest: record.snapshotDigest, scope: record.scope, files }, ...record.budget }, job.controller.signal); guard(); usage = result.usage;
        const output = ReviewerModelOutput.parse(JSON.parse(result.text));
        candidates.push(...output.findings.map(c => ({ ...c, source: "model" as const, verification: "unverified" as const, introduced: "unknown" as const })));
      }
      guard();
      const oldCandidates = candidates.filter(c => c.citation.side === "old" && c.source === "deterministic");
      const old = new Set(oldCandidates.map(candidateKey)), possibleOldRoots = new Set(oldCandidates.map(candidateRootKey));
      const current = new Map<string, FindingCandidate>();
      for (const value of candidates) {
        const candidate = FindingCandidate.parse(value); validateCitation(record.files, record.scope, candidate.citation);
        if (candidate.verification === "reproduced") throw new DomainError("POLICY_DENIED", "citation/static analysis cannot establish execution proof");
        if (candidate.citation.side === "old") continue;
        const key = candidateKey(candidate);
        const introduced = record.scope.kind !== "patch" || candidate.source !== "deterministic" ? "unknown" : old.has(key) ? "pre_existing" : possibleOldRoots.has(candidateRootKey(candidate)) ? "unknown" : "introduced";
        if (!current.has(key) || candidate.source === "deterministic") current.set(key, { ...candidate, verification: candidate.source === "model" ? "unverified" : "supported", introduced });
      }
      if (current.size > 32) throw new DomainError("BUDGET_EXCEEDED", "finding quota exceeded");
      const previous = record.parentReviewId ? this.deps.uow.read(tx => tx.reviewer.findings(record.parentReviewId!)) : [];
      const findings = [...current].map(([fingerprint, candidate]) => {
        const predecessor = previous.find(f => f.fingerprint === fingerprint);
        return ReviewerFinding.parse({ ...candidate, id: this.deps.ids.uuid(), reviewId: record.id, sessionId: record.sessionId, workspaceId: record.workspaceId, snapshotDigest: record.snapshotDigest, fingerprint, lifecycle: predecessor?.lifecycle === "rejected" ? "rejected" : predecessor?.lifecycle === "resolved" ? "reopened" : "open", evidenceState: "current", dispositionReason: predecessor?.lifecycle === "rejected" ? predecessor.dispositionReason : null, supersedes: predecessor?.id ?? null, correctionPlanId: null, resolutionReviewId: null });
      });
      guard(); this.deps.service.reviewTransaction(record.sessionId, this.event(record.id, null, "completed"), tx => {
        for (const finding of findings) tx.reviewer.saveFinding(finding);
        for (const finding of previous) tx.reviewer.saveFinding({ ...finding, evidenceState: current.has(finding.fingerprint) ? "stale" : "not_observed" });
        tx.reviewer.saveReview({ ...record, state: "completed", finishedAt: this.deps.clock.nowIso(), usage });
      });
    } finally { clearTimeout(timer); }
  }
  private async fresh(pin: Session, record: ReviewerRecord): Promise<void> {
    const snapshot = await this.capture(pin, record.scope, record.modelDigest);
    if (snapshot.snapshotDigest !== record.snapshotDigest) throw new DomainError("STALE_BASE", "review evidence changed; re-review before disposition or correction");
  }
  private async disposition(pin: Session, input: ReturnType<(typeof ReviewerRuntimeMethods)["reviewer.disposition"]["params"]["parse"]>): Promise<ReviewerFinding> {
    const finding = this.finding(pin, input.findingId), record = this.record(pin, finding.reviewId);
    if (finding.fingerprint !== input.expectedFingerprint || record.state !== "completed") throw new DomainError("STALE_BASE", "finding identity/review changed");
    let updated: ReviewerFinding;
    if (input.disposition === "resolved") {
      if (!input.resolutionReviewId || !["accepted", "fixing", "reopened"].includes(finding.lifecycle)) throw new DomainError("APPROVAL_REQUIRED", "resolution requires an explicit completed re-review and human reason");
      const resolution = this.record(pin, input.resolutionReviewId); let ancestor = resolution.parentReviewId, depth = 0;
      while (ancestor && ancestor !== record.id && depth++ < 128) ancestor = this.record(pin, ancestor).parentReviewId;
      if (ancestor !== record.id || resolution.state !== "completed" || resolution.scope.kind === "selection" || !resolution.scope.paths.includes(finding.citation.path) || this.deps.uow.read(tx => tx.reviewer.findings(resolution.id)).some(f => f.fingerprint === finding.fingerprint)) throw new DomainError("STALE_BASE", "resolution lacks scoped descendant re-review evidence");
      await this.fresh(pin, resolution); updated = { ...finding, lifecycle: "resolved", dispositionReason: input.reason, resolutionReviewId: resolution.id, evidenceState: "not_observed" };
    } else {
      if (input.disposition === "accepted") { if (finding.evidenceState !== "current") throw new DomainError("STALE_BASE", "finding evidence is stale"); await this.fresh(pin, record); }
      updated = { ...finding, lifecycle: input.disposition === "disputed" ? "open" : input.disposition, verification: input.disposition === "disputed" ? "disputed" : finding.verification, dispositionReason: input.reason };
    }
    this.pin(pin); return this.deps.service.reviewTransaction(pin.id, { kind: "reviewer.disposition", reviewId: record.id, findingId: finding.id, fingerprint: finding.fingerprint, previousLifecycle: finding.lifecycle, lifecycle: updated.lifecycle, verification: updated.verification, reason: input.reason, resolutionReviewId: updated.resolutionReviewId }, tx => { tx.reviewer.saveFinding(updated); return updated; });
  }
  private async handoff(pin: Session, input: ReturnType<(typeof ReviewerRuntimeMethods)["reviewer.handoff"]["params"]["parse"]>): Promise<WorkflowPlanView> {
    if (pin.mode !== "PLAN") throw new DomainError("POLICY_DENIED", "switch explicitly to PLAN before creating a correction plan");
    const finding = this.finding(pin, input.findingId), record = this.record(pin, finding.reviewId);
    if (finding.fingerprint !== input.expectedFingerprint || finding.lifecycle !== "accepted" || finding.evidenceState !== "current" || finding.verification !== "supported" || finding.correctionPlanId !== null || record.state !== "completed" || input.expectedModelDigest !== record.modelDigest) throw new DomainError("APPROVAL_REQUIRED", "accept a current independently supported finding without an existing correction plan before handoff");
    await this.fresh(pin, record);
    const instruction = `[reviewer-rule:${finding.category}]\nInvestigate and correct finding ${finding.id}: ${finding.title}\nPath: ${JSON.stringify(finding.citation.path)}\nEvidence: ${finding.citation.excerpt}\nRoot cause: ${finding.rootCause}\nCorrection: ${finding.correction}\nStatic evidence is supported, not runtime proof. Preserve unrelated behavior and verify acceptance criteria.`;
    if (Buffer.byteLength(instruction) > 4096) throw new DomainError("BUDGET_EXCEEDED", "finding handoff exceeds the bounded plan instruction");
    // A correction keeps the whole parent patch, even when only part of it was reviewed.
    const scope = record.scope.kind === "patch" ? (await this.read(pin, "patch.get", { sessionId: pin.id, revisionId: record.scope.patchRevisionId }, record.modelDigest) as { revision: { files: { path: string }[] } }).revision.files.map(file => file.path) : [finding.citation.path];
    this.deps.service.reviewTransaction(pin.id, this.event(record.id, finding.id, "handoff"), tx => tx.reviewer.saveFinding({ ...finding, lifecycle: "fixing", dispositionReason: "Human selected this finding for correction planning; inspect workflow history after an uncertain result." }));
    try {
      const plan = await this.deps.workflow.handle("workflow.plan.create", { sessionId: pin.id, expectedModelDigest: input.expectedModelDigest, instruction, scope, acceptance: finding.acceptance, budget: { maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 120000, maxEdits: 8, maxRounds: 3 }, parentPlanId: null, parentRevisionId: record.scope.patchRevisionId }) as WorkflowPlanView;
      this.pin(pin, record.modelDigest); this.deps.service.reviewTransaction(pin.id, { kind: "reviewer.correction_linked", reviewId: record.id, findingId: finding.id, planRevisionId: plan.revision.id, planDigest: plan.planDigest }, tx => tx.reviewer.saveFinding({ ...finding, lifecycle: "fixing", correctionPlanId: plan.revision.id, dispositionReason: "Human selected this finding for the linked correction plan." })); return plan;
    } catch { throw new DomainError("UNKNOWN_OUTCOME", "correction planning outcome must be inspected in workflow history; no handoff was retried"); }
  }
  recover(): number { let count = 0; for (const state of ["active", "running", "closed"] as const) for (const session of this.deps.uow.read(tx => tx.sessions.listByStatus(state))) for (const record of this.deps.uow.read(tx => tx.reviewer.reviews(session.id))) if (record.state === "running") { this.save({ ...record, state: "interrupted", finishedAt: this.deps.clock.nowIso(), error: { code: "UNKNOWN_OUTCOME", message: "review interrupted by restart; no inference or commands replayed" } }); count++; } return count; }
  async close(): Promise<void> { this.disposed = true; this.unsubscribe(); for (const job of this.active.values()) job.controller.abort(); await Promise.allSettled([...this.controls, ...[...this.active.values()].map(job => job.done)]); }
}
