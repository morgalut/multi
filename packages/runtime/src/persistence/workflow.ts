/** Immutable workflow metadata over the existing runtime-owned SQLite connection. */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, WorkflowApprovalRecord, WorkflowPlanView, WorkflowTask } from "@agent-studio/contracts";
import type { WorkflowRepository } from "../workflow/ports.js";
import { DomainError } from "../domain/errors.js";

type Row = Record<string, unknown>;
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function conflict(message: string): never { throw new DomainError("CONFLICT", message); }
function assertPlanIntegrity(view: WorkflowPlanView): void {
  if (view.planDigest!==hash(view.revision) || view.revision.contextFiles.some(file=>createHash("sha256").update(file.text).digest("hex")!==file.hash)) conflict("plan digest and context hashes must match immutable content");
}
const readPlan = (row: Row) => { const view=WorkflowPlanView.parse(JSON.parse(String(row["view_json"])));assertPlanIntegrity(view);return view; };
const readApproval = (row: Row) => WorkflowApprovalRecord.parse(JSON.parse(String(row["record_json"])));
const readTask = (row: Row) => WorkflowTask.parse(JSON.parse(String(row["task_json"])));
const taskIdentity = (task: WorkflowTask) => ({ id:task.id, sessionId:task.sessionId, planRevisionId:task.planRevisionId, planDigest:task.planDigest, approvalId:task.approvalId, mode:task.mode, policyVersion:task.policyVersion, model:task.model, modelDigest:task.modelDigest, patchId:task.patchId, contextDigest:task.contextDigest, startedAt:task.startedAt });
const terminal = new Set<WorkflowTask["state"]>(["review_pending","failed","cancelled","interrupted"]);

export function workflowRepository(db: DatabaseSync, requireTx: () => void): WorkflowRepository {
  // Prepare lazily: historical migration fixtures intentionally open databases without newer tables.
  const plan = (id: string) => { const row=db.prepare("SELECT view_json FROM workflow_plans WHERE id=?").get(id); return row?readPlan(row):undefined; };
  const approvalById = (id: string) => { const row=db.prepare("SELECT record_json FROM workflow_approvals WHERE id=?").get(id); return row?readApproval(row):undefined; };
  const task = (id: string) => { const row=db.prepare("SELECT task_json FROM workflow_tasks WHERE id=?").get(id); return row?readTask(row):undefined; };
  return {
    plan,
    plans: sessionId => db.prepare("SELECT view_json FROM workflow_plans WHERE session_id=? ORDER BY rowid").all(sessionId).map(readPlan),
    savePlan: input => {
      requireTx(); const view=WorkflowPlanView.parse(input), revision=view.revision;
      assertPlanIntegrity(view);
      const session=db.prepare("SELECT workspace_id FROM sessions WHERE id=?").get(revision.sessionId);
      if (!session || session["workspace_id"]!==revision.workspaceId) conflict("plan must belong to its session workspace");
      const old=plan(revision.id);
      if (old) {
        if (old.planDigest!==view.planDigest || canonicalJson(old.revision)!==canonicalJson(revision)) conflict("plan revisions are immutable");
        if (old.state!==view.state && (old.state==="superseded" || view.state==="proposed")) conflict("plan lifecycle cannot return to an earlier state");
      } else {
        if (Number(db.prepare("SELECT COUNT(*) AS n FROM workflow_plans WHERE session_id=?").get(revision.sessionId)?.["n"])>=128) throw new DomainError("BUDGET_EXCEEDED","workflow plan quota reached");
        const previousRow=db.prepare("SELECT view_json FROM workflow_plans WHERE plan_id=? ORDER BY revision_number DESC LIMIT 1").get(revision.planId);
        const previous=previousRow?readPlan(previousRow):undefined;
        if (previous ? previous.revision.sessionId!==revision.sessionId || previous.revision.workspaceId!==revision.workspaceId || revision.revision!==previous.revision.revision+1 : revision.revision!==1) conflict("plan revision sequence or scope changed");
      }
      db.prepare("INSERT INTO workflow_plans(id,session_id,plan_id,revision_number,view_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET view_json=excluded.view_json").run(revision.id,revision.sessionId,revision.planId,revision.revision,canonicalJson(view));
    },
    approval: planRevisionId => { const row=db.prepare("SELECT record_json FROM workflow_approvals WHERE plan_revision_id=? ORDER BY rowid DESC LIMIT 1").get(planRevisionId); return row?readApproval(row):undefined; },
    saveApproval: input => {
      requireTx(); const record=WorkflowApprovalRecord.parse(input), request=record.request, parent=plan(request.planRevisionId), old=approvalById(request.id);
      if (!parent || parent.state==="superseded" || request.sessionId!==parent.revision.sessionId || request.workspaceId!==parent.revision.workspaceId || request.planDigest!==parent.planDigest || request.modelDigest!==parent.revision.modelDigest || request.baseManifestHash!==parent.revision.baseManifestHash || record.requestDigest!==hash(request)) conflict("approval must bind its exact immutable plan, model and base");
      if (old && (canonicalJson({...old,consumedAt:record.consumedAt})!==canonicalJson(record) || old.consumedAt!==null && old.consumedAt!==record.consumedAt)) conflict("approval identity is immutable and consumption cannot be reversed");
      if (!old && record.consumedAt!==null) conflict("approval must be recorded before consumption");
      db.prepare("INSERT INTO workflow_approvals(id,plan_revision_id,record_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json").run(request.id,request.planRevisionId,canonicalJson(record));
    },
    task,
    tasks: sessionId => db.prepare("SELECT task_json FROM workflow_tasks WHERE session_id=? ORDER BY rowid").all(sessionId).map(readTask),
    saveTask: input => {
      requireTx(); const value=WorkflowTask.parse(input), old=task(value.id), parent=plan(value.planRevisionId), approved=approvalById(value.approvalId);
      if (!parent || !approved || value.sessionId!==parent.revision.sessionId || value.planDigest!==parent.planDigest || value.planRevisionId!==approved.request.planRevisionId || value.sessionId!==approved.request.sessionId || value.mode!==approved.request.mode || value.policyVersion!==approved.request.policyVersion || canonicalJson(value.model)!==canonicalJson(parent.revision.model) || value.modelDigest!==parent.revision.modelDigest || approved.consumedAt===null || !["CODE","ORCHESTRATOR"].includes(value.mode)) conflict("task must bind a consumed exact plan approval and writer scope");
      if (old) {
        if (canonicalJson(taskIdentity(old))!==canonicalJson(taskIdentity(value))) conflict("task execution identity is immutable");
        if (terminal.has(old.state) && canonicalJson(old)!==canonicalJson(value)) conflict("terminal tasks cannot be replayed or replaced");
        if (old.editsDigest!==null && (old.editsDigest!==value.editsDigest || canonicalJson(old.proposedEdits)!==canonicalJson(value.proposedEdits))) conflict("proposed edit batches are immutable after presentation");
        if (old.patchRevisionId!==null && old.patchRevisionId!==value.patchRevisionId) conflict("task patch handoff cannot be replaced");
        const allowed=old.state==="running" ? ["running","waiting_approval","failed","cancelled","interrupted","review_pending"] : old.state==="waiting_approval" ? ["waiting_approval","running","failed","cancelled","interrupted"] : [old.state];
        if (!allowed.includes(value.state)) conflict("invalid workflow task transition");
      } else {
        if (parent.state!=="approved" || value.state!=="running" || value.patchRevisionId!==null || value.proposedEdits.length!==0 || value.editsDigest!==null || value.finishedAt!==null || value.error!==null || value.editCount!==0) conflict("new tasks start with an approved plan and without side effects or proposed edits");
        if (db.prepare("SELECT id FROM workflow_tasks WHERE approval_id=?").get(value.approvalId)) conflict("a consumed approval cannot dispatch another task");
        if (Number(db.prepare("SELECT COUNT(*) AS n FROM workflow_tasks WHERE session_id=?").get(value.sessionId)?.["n"])>=128) throw new DomainError("BUDGET_EXCEEDED","workflow task quota reached");
      }
      if (value.editCount>parent.revision.budget.maxEdits || value.proposedEdits.length>parent.revision.budget.maxEdits || value.proposedEdits.some(edit=>!parent.revision.scope.includes(edit.path))) conflict("task evidence exceeds the approved edit scope or budget");
      if (value.editsDigest===null && value.proposedEdits.length>0) conflict("proposed edits require an immutable digest");
      if (value.editsDigest!==null && value.editsDigest!==hash(value.proposedEdits)) conflict("proposed edit digest must match the presented bytes");
      if (value.state==="waiting_approval" && (value.editsDigest===null || value.proposedEdits.length===0)) conflict("waiting tasks must retain the exact proposed batch");
      db.prepare("INSERT INTO workflow_tasks(id,session_id,plan_revision_id,approval_id,task_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET task_json=excluded.task_json").run(value.id,value.sessionId,value.planRevisionId,value.approvalId,canonicalJson(value));
    },
  };
}
