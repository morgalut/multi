/** Human workflow controls: no provider, native, filesystem or VS Code execution port. */
import { readableText, visible } from "../readable-text.js";
import { createHash } from "node:crypto";
import { canonicalJson, type ModelBinding, type Session, type WorkflowApprovalRequest, type WorkflowEditApprovalRequest, type WorkflowPlanView, type WorkflowTask } from "@agent-studio/contracts";
import { RpcRequestError } from "../rpc-client.js";

export interface WorkflowActionContext {
  assertCurrent(): void;
  editorDigest(): string;
}
/** Bounded read continuation shared by retained comment/finding views. Never a writer. */
export async function collectGuardedPages<T>(context:Pick<WorkflowActionContext,"assertCurrent">,fetch:(cursor:string|null)=>Promise<{items:readonly T[];nextCursor:string|null}>,maxItems:number,maxPages=128):Promise<T[]> {
  if(!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>4096||!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>128)throw new Error("Invalid page limits.");
  const result:T[]=[],seen=new Set<string>();let cursor:string|null=null;
  for(let page=0;page<maxPages;page++) {
    context.assertCurrent();const response=await fetch(cursor);context.assertCurrent();
    if(result.length+response.items.length>maxItems)throw new Error("Retained item limit reached; no partial list was adopted.");
    result.push(...response.items);
    if(response.nextCursor===null)return result;
    if(response.nextCursor===cursor||seen.has(response.nextCursor))throw new Error("Retained page cursor did not advance.");
    seen.add(response.nextCursor);cursor=response.nextCursor;
  }
  throw new Error("Retained page limit reached; no partial list was adopted.");
}

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
interface ApprovalContext { readonly session: Session; readonly model: ModelBinding | null; readonly modelDigest?: string }

/** A self-consistent request hash is insufficient: every bound field must match displayed intent. */
export function assertWorkflowPlanApproval(context: ApprovalContext, view: WorkflowPlanView, request: WorkflowApprovalRequest, requestDigest: string): void {
  if (request.sessionId !== context.session.id || request.workspaceId !== context.session.workspaceId || request.planRevisionId !== view.revision.id ||
    request.planDigest !== view.planDigest || view.planDigest !== digest(view.revision) || request.modelDigest !== view.revision.modelDigest || context.modelDigest !== undefined && context.modelDigest !== request.modelDigest ||
    request.baseManifestHash !== view.revision.baseManifestHash || request.mode !== context.session.mode || request.policyVersion !== context.session.policyVersion ||
    view.revision.sessionId !== context.session.id || view.revision.workspaceId !== context.session.workspaceId || digest(context.model) !== digest(view.revision.model) ||
    request.expiresAt <= Date.now() || digest(request) !== requestDigest) throw new Error("Workflow approval does not match the displayed plan, model or current scope.");
}

export function assertWorkflowEditApproval(context: ApprovalContext, view: WorkflowPlanView, task: WorkflowTask, assessedTask: WorkflowTask, request: WorkflowEditApprovalRequest, requestDigest: string): void {
  assertWorkflowPlanApproval(context, view, request, requestDigest);
  if (task.state !== "waiting_approval" || assessedTask.state !== "waiting_approval" || request.taskId !== task.id || task.sessionId !== context.session.id ||
    request.editsDigest !== task.editsDigest || task.editsDigest !== digest(task.proposedEdits) || task.planRevisionId !== view.revision.id || task.planDigest !== view.planDigest ||
    task.modelDigest !== view.revision.modelDigest || canonicalJson(assessedTask) !== canonicalJson(task)) throw new Error("Generated edit batch changed. Inspect the current task again.");
}

/** Approval authorizes only the displayed action against unchanged source editors and scope. */
export async function confirmWorkflowAction<T>(
  context: WorkflowActionContext,
  detail: string,
  confirm: (detail: string) => Promise<boolean>,
  action: (editorDigest: string) => Promise<T>,
  deny?: () => Promise<unknown>,
): Promise<T | undefined> {
  context.assertCurrent();
  const editorDigest = context.editorDigest();
  let decisionSent = false;
  try {
    const yes = await confirm(detail);
    context.assertCurrent();
    if (context.editorDigest() !== editorDigest) throw new Error("Source editor versions changed. Review the workflow action again.");
    decisionSent = true;
    if (!yes) { await deny?.(); return undefined; }
    // Dispatch once. An uncertain transport outcome must be reconciled, never retried here.
    const result = await action(editorDigest);
    try { context.assertCurrent(); } catch {
      throw new RpcRequestError("closed", "UNKNOWN_OUTCOME", "The workflow decision returned but its UI scope changed. Inspect persisted plan/task status before another action.", "workflow decision");
    }
    return result;
  } catch (error) {
    if (!decisionSent && deny) await deny().catch(() => {});
    throw error;
  }
}

/** Immutable virtual preview omits mutable review state; approval cards can include it. */
export function formatWorkflowPlan(view: WorkflowPlanView, includeState = false): string {
    const r = view.revision;
    return [`Plan ${r.id}; revision ${r.revision}${includeState ? `; ${view.state}` : ""}`, `Task: ${readableText(r.instruction)}`, `Summary: ${readableText(r.summary)}`, `Steps:\n${r.steps.map((s, i) => `${i + 1}. ${readableText(s)}`).join("\n")}`, `Scope: ${visible(JSON.stringify(r.scope))}\nAcceptance: ${visible(JSON.stringify(r.acceptance))}`, `Model: ${r.model.modelId}; provider ${r.model.providerKind}; billing ${r.model.billing}; egress ${r.model.dataPolicy}; capability ${r.model.capabilityVersion}; fallback disabled for this workflow`, `Base: ${r.baseCommit}\nManifest: ${r.baseManifestHash}\nPlan digest: ${view.planDigest}`, `Budget: ${JSON.stringify(r.budget)}`, `Context hashes:\n${r.contextFiles.map(f => `${JSON.stringify(f.path)}: ${f.hash}`).join("\n")}`, `Prior feedback:\n${r.feedback.map(f => `${f.commentId} ${visible(f.path)} (${f.status}): ${readableText(f.body)}\n  │ ${readableText(f.selectedText)}`).join("\n") || "none"}`].join("\n\n");
  }
