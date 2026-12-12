/** Orchestration metadata over the existing sole SQLite transaction/event owner. */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, OrchestratorRun, OrchestratorApprovalRecord } from "@agent-studio/contracts";
import type { OrchestrationRepository } from "../workflow/orchestration/repository.js";
import { DomainError } from "../domain/errors.js";
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const identity = (v: OrchestratorRun) => ({ plan: v.plan, planDigest: v.planDigest, patchId: v.patchId });
const conflict = (message: string): never => { throw new DomainError("CONFLICT", message); };
type Row = Record<string, unknown>;
const transitions: Record<OrchestratorRun["state"], OrchestratorRun["state"][]> = {
  proposed: ["proposed", "approved", "cancelled"], approved: ["approved", "running", "cancelled", "interrupted"],
  running: ["running", "paused", "waiting_approval", "failed", "cancelled", "interrupted", "review_pending"],
  paused: ["paused", "running", "waiting_approval", "failed", "cancelled", "interrupted"],
  waiting_approval: ["waiting_approval", "running", "cancelled", "failed", "interrupted"],
  review_pending: ["review_pending"], failed: ["failed"], cancelled: ["cancelled"], interrupted: ["interrupted"],
};
function integrity(value: OrchestratorRun): void {
  if (hash(value.plan) !== value.planDigest || value.plan.files.some(f => createHash("sha256").update(f.text).digest("hex") !== f.hash)) conflict("orchestration plan and source hashes must bind immutable bytes");
  if (value.editsDigest !== null && hash(value.edits) !== value.editsDigest || value.editsDigest === null && value.edits.length) conflict("orchestration edit digest must bind exact proposed bytes");
  if (value.edits.some(e => !value.plan.scope.includes(e.path))) conflict("orchestration edits exceed the declared scope");
  if (value.tasks.some(t => !value.plan.tasks.some(spec => spec.id === t.id)) || new Set(value.tasks.map(t => t.id)).size !== value.tasks.length) conflict("orchestration task evidence must bind declared task identities");
}
export function orchestrationRepository(db: DatabaseSync, requireTx: () => void): OrchestrationRepository {
  const read = (row: Row): OrchestratorRun => { const value = OrchestratorRun.parse(JSON.parse(String(row["run_json"]))); integrity(value); if (row["identity_hash"] !== hash(identity(value))) conflict("orchestration immutable identity integrity failed"); return value; };
  const run = (id: string) => { const row = db.prepare("SELECT run_json,identity_hash FROM orchestration_runs WHERE id=?").get(id); return row ? read(row) : undefined; };
  const approvalById = (id: string) => { const row = db.prepare("SELECT record_json FROM orchestration_approvals WHERE id=?").get(id); return row ? OrchestratorApprovalRecord.parse(JSON.parse(String(row["record_json"]))) : undefined; };
  return {
    run,
    runs: sid => db.prepare("SELECT run_json,identity_hash FROM orchestration_runs WHERE session_id=? ORDER BY rowid").all(sid).map(read),
    saveRun: input => {
      requireTx(); const value = OrchestratorRun.parse(input), old = run(value.plan.id); integrity(value);
      const session = db.prepare("SELECT workspace_id FROM sessions WHERE id=?").get(value.plan.sessionId);
      if (!session || session["workspace_id"] !== value.plan.workspaceId) conflict("orchestration belongs to another session/workspace");
      if (old) {
        if (canonicalJson(identity(old)) !== canonicalJson(identity(value))) conflict("orchestration execution identity is immutable");
        if (!transitions[old.state].includes(value.state)) conflict("orchestration lifecycle cannot replay completed work");
        if (["failed", "cancelled", "interrupted"].includes(old.state) && canonicalJson(old) !== canonicalJson(value)) conflict("terminal orchestration evidence is immutable");
        if (old.editsDigest !== null && (old.editsDigest !== value.editsDigest || canonicalJson(old.edits) !== canonicalJson(value.edits))) conflict("presented orchestration edit proposals are immutable");
        if (old.patchRevisionId !== null && old.patchRevisionId !== value.patchRevisionId || old.reviewerReviewId !== null && old.reviewerReviewId !== value.reviewerReviewId) conflict("orchestration patch/review links cannot be replaced");
        if (value.ledger.calls < old.ledger.calls || value.ledger.chargedTokens < old.ledger.chargedTokens || value.ledger.chargedCostMicroUsd < old.ledger.chargedCostMicroUsd || value.ledger.unknownCalls < old.ledger.unknownCalls) conflict("orchestration dispatch and charge evidence cannot be erased");
        if (old.startedAt !== null && old.startedAt !== value.startedAt) conflict("orchestration start identity is immutable");
      } else {
        if (value.state !== "proposed" || value.startedAt !== null || value.finishedAt !== null || value.patchRevisionId !== null || value.reviewerReviewId !== null || value.edits.length || value.editsDigest !== null || value.error !== null || value.ledger.calls) conflict("orchestration starts as an unapproved proposal without side effects");
        if (Number(db.prepare("SELECT COUNT(*) AS n FROM orchestration_runs WHERE session_id=?").get(value.plan.sessionId)?.["n"]) >= 128) throw new DomainError("BUDGET_EXCEEDED", "orchestration history quota reached");
      }
      if (value.patchRevisionId) { const patch = db.prepare("SELECT patch_id,session_id FROM patch_revisions WHERE id=?").get(value.patchRevisionId); if (!patch || patch["patch_id"] !== value.patchId || patch["session_id"] !== value.plan.sessionId) conflict("orchestration patch must belong to its reserved patch identity"); }
      if (value.reviewerReviewId) { const review = db.prepare("SELECT review_json FROM reviewer_reviews WHERE id=?").get(value.reviewerReviewId); const parsed = review ? JSON.parse(String(review["review_json"])) as Record<string, unknown> : null; if (!parsed || parsed["sessionId"] !== value.plan.sessionId || parsed["state"] !== "completed") conflict("orchestration review must be completed in its own session"); }
      db.prepare("INSERT INTO orchestration_runs(id,session_id,patch_id,run_json,identity_hash) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET run_json=excluded.run_json").run(value.plan.id, value.plan.sessionId, value.patchId, canonicalJson(value), hash(identity(value)));
    },
    approval: (runId, phase) => { const row = db.prepare("SELECT record_json FROM orchestration_approvals WHERE run_id=? AND phase=? ORDER BY rowid DESC LIMIT 1").get(runId, phase); return row ? OrchestratorApprovalRecord.parse(JSON.parse(String(row["record_json"]))) : undefined; },
    saveApproval: input => {
      requireTx(); const value = OrchestratorApprovalRecord.parse(input), request = value.request, parent = run(request.runId), old = approvalById(request.id);
      if (!parent || request.sessionId !== parent.plan.sessionId || request.workspaceId !== parent.plan.workspaceId || request.planDigest !== parent.planDigest || request.mode !== parent.plan.mode || request.policyVersion !== parent.plan.policyVersion || request.editsDigest !== (request.phase === "plan" ? null : parent.editsDigest) || hash(request) !== value.requestDigest) conflict("orchestration approval must bind its exact plan, context and presented edit bytes");
      if (old && (canonicalJson({ ...old, consumedAt: value.consumedAt }) !== canonicalJson(value) || old.consumedAt !== null && old.consumedAt !== value.consumedAt)) conflict("orchestration approval identity is immutable and consumption is one-way");
      if (!old && value.consumedAt !== null) conflict("orchestration approval must be recorded before consumption");
      db.prepare("INSERT INTO orchestration_approvals(id,run_id,phase,record_json) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json").run(request.id, request.runId, request.phase, canonicalJson(value));
    },
  };
}
