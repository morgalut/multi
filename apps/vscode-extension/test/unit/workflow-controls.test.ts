import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { canonicalJson, type ModelBinding, type Session, type WorkflowApprovalRequest, type WorkflowEditApprovalRequest, type WorkflowPlanView, type WorkflowTask } from "@agent-studio/contracts";
import { assertWorkflowPlanApproval, assertWorkflowEditApproval, confirmWorkflowAction, formatWorkflowPlan } from "../../src/workflow/controls.js";

function fixture() {
  let editorVersion = 1;
  let current = true;
  const action = vi.fn(async (editorDigest: string) => { if (!editorDigest) throw new Error("missing editor state"); return "committed"; });
  return {
    context: { assertCurrent: () => { if (!current) throw new Error("model or session changed"); }, editorDigest: () => `editors-${editorVersion}` },
    action,
    changeEditors: () => editorVersion++,
    changeContext: () => { current = false; },
  };
}
describe("workflow human action guards", () => {
  it("keeps unanswered consent pending without dispatch or inferred denial", async () => {
    const f=fixture(),deny=vi.fn(); let answer!:(value:boolean)=>void,shown!:()=>void;
    const opened=new Promise<void>(resolve=>{shown=resolve;});
    const operation=confirmWorkflowAction(f.context,"exact plan",()=>{shown();return new Promise<boolean>(resolve=>{answer=resolve;});},f.action,deny);
    await opened;expect(f.action).not.toHaveBeenCalled();expect(deny).not.toHaveBeenCalled();
    answer(false);expect(await operation).toBeUndefined();expect(deny).toHaveBeenCalledOnce();expect(f.action).not.toHaveBeenCalled();
  });
  it("preserves a rejected prompt when best-effort denial also loses its response",async()=>{
    const f=fixture(),deny=vi.fn(async()=>{throw Error("denial response lost");});
    await expect(confirmWorkflowAction(f.context,"exact plan",async()=>{throw Error("consent UI unavailable");},f.action,deny)).rejects.toThrow("consent UI unavailable");
    expect(deny).toHaveBeenCalledOnce();expect(f.action).not.toHaveBeenCalled();
  });
  it("does not retry a lost denial response or infer a positive action",async()=>{
    const f=fixture(),deny=vi.fn(async()=>{throw Error("UNKNOWN_OUTCOME denial");});
    await expect(confirmWorkflowAction(f.context,"exact plan",async()=>false,f.action,deny)).rejects.toThrow("UNKNOWN_OUTCOME");
    expect(deny).toHaveBeenCalledOnce();expect(f.action).not.toHaveBeenCalled();
  });
  it("does not show approval or dispatch when source buffers are dirty", async () => {
    const f = fixture(); const confirm = vi.fn(async () => true);
    f.context.editorDigest = () => { throw new Error("unsaved source"); };
    await expect(confirmWorkflowAction(f.context, "exact plan", confirm, f.action)).rejects.toThrow("unsaved");
    expect(confirm).not.toHaveBeenCalled(); expect(f.action).not.toHaveBeenCalled();
  });
  it("does not dispatch when source editor versions change during approval", async () => {
    const f = fixture();
    await expect(confirmWorkflowAction(f.context, "exact plan", async () => { f.changeEditors(); return true; }, f.action)).rejects.toThrow("editor");
    expect(f.action).not.toHaveBeenCalled();
  });
  it("does not dispatch when model, runtime, session or policy changes during approval", async () => {
    const f = fixture();
    await expect(confirmWorkflowAction(f.context, "exact plan", async () => { f.changeContext(); return true; }, f.action)).rejects.toThrow("changed");
    expect(f.action).not.toHaveBeenCalled();
  });
  it("dismisses without mutation and sends the exact editor digest once after approval", async () => {
    const f = fixture();
    expect(await confirmWorkflowAction(f.context, "exact plan", async () => false, f.action)).toBeUndefined();
    expect(f.action).not.toHaveBeenCalled();
    expect(await confirmWorkflowAction(f.context, "exact plan", async detail => detail === "exact plan", f.action)).toBe("committed");
    expect(f.action).toHaveBeenCalledExactlyOnceWith("editors-1");
  });
  it("never retries an uncertain mutation", async () => {
    const f = fixture(); f.action.mockRejectedValue(new Error("UNKNOWN_OUTCOME"));
    await expect(confirmWorkflowAction(f.context, "exact plan", async () => true, f.action)).rejects.toThrow("UNKNOWN_OUTCOME");
    expect(f.action).toHaveBeenCalledOnce();
  });
  it("reports uncertainty when scope changes after the decision was dispatched", async () => {
    const f = fixture(); f.action.mockImplementation(async () => { f.changeContext(); return "committed"; });
    await expect(confirmWorkflowAction(f.context, "exact plan", async () => true, f.action)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(f.action).toHaveBeenCalledOnce();
  });
  it("records explicit denial on dismissal without dispatching positive action", async () => {
    const f = fixture(); const deny = vi.fn(async () => undefined);
    await confirmWorkflowAction(f.context, "exact plan", async () => false, f.action, deny);
    expect(deny).toHaveBeenCalledOnce(); expect(f.action).not.toHaveBeenCalled();
  });
  it("best-effort denies stale modal but never retries either decision", async () => {
    const f = fixture(); const deny = vi.fn(async () => { throw new Error("lost denial response"); });
    await expect(confirmWorkflowAction(f.context, "exact plan", async () => { f.changeEditors(); return true; }, f.action, deny)).rejects.toThrow("editor");
    expect(deny).toHaveBeenCalledOnce(); expect(f.action).not.toHaveBeenCalled();
  });
});

const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const id = "00000000-0000-4000-8000-000000000001";
function bindingFixture() {
  const model: ModelBinding = { connectionId: id, modelId: "fake", providerKind: "fake", capabilityVersion: "c".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null };
  const context = { session: { id, workspaceId: "fixture", mode: "CODE", policy: "MANUAL", policyVersion: 1, status: "active", createdAt: "2026-12-09T00:00:00Z" } as Session, model };
  const revision: WorkflowPlanView["revision"] = { id, planId: id, sessionId: id, workspaceId: "fixture", revision: 1, baseCommit: "b".repeat(40), baseManifestHash: "a".repeat(64), instruction: "Update text", summary: "Update one text file", steps: ["Edit text"], scope: ["a.txt"], acceptance: ["Text updated"], model, modelDigest: "d".repeat(64), budget: { maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 30000, maxEdits: 1, maxRounds: 1 }, contextFiles: [{ path: "a.txt", hash: "e".repeat(64), text: "before\n" }], feedback: [], parentPlanId: null, parentRevisionId: null, createdAt: "2026-12-09T00:00:00Z" };
  const view: WorkflowPlanView = { revision, planDigest: hash(revision), state: "proposed" };
  const request: WorkflowApprovalRequest = { id, sessionId: id, workspaceId: "fixture", planRevisionId: id, planDigest: view.planDigest, modelDigest: revision.modelDigest, baseManifestHash: revision.baseManifestHash, mode: "CODE", policyVersion: 1, expiresAt: Date.now() + 10000 };
  const edits = [{ path: "a.txt", beforeHash: "e".repeat(64), text: "after\n" }];
  const task: WorkflowTask = { id, sessionId: id, planRevisionId: id, planDigest: view.planDigest, approvalId: id, mode: "CODE", policyVersion: 1, model, modelDigest: revision.modelDigest, patchId: id, patchRevisionId: null, state: "waiting_approval", contextDigest: "f".repeat(64), startedAt: "2026-12-09T00:00:00Z", finishedAt: null, error: null, usage: null, editCount: 1, proposedEdits: edits, editsDigest: hash(edits) };
  const editRequest: WorkflowEditApprovalRequest = { ...request, taskId: id, editsDigest: task.editsDigest! };
  return { context, view, request, task, editRequest };
}
describe("workflow exact displayed intent", () => {
  it("keeps virtual preview bytes immutable across approval state changes", () => {
    const { view } = bindingFixture();
    expect(formatWorkflowPlan({ ...view, state: "approved" })).toBe(formatWorkflowPlan(view));
    expect(formatWorkflowPlan({ ...view, state: "superseded" })).toBe(formatWorkflowPlan(view));
    expect(formatWorkflowPlan(view, true)).toContain("proposed");
    expect(formatWorkflowPlan({ ...view, state: "approved" }, true)).toContain("approved");
  });
  it.each(["sessionId", "workspaceId", "planRevisionId", "planDigest", "modelDigest", "baseManifestHash", "mode", "policyVersion"] as const)("rejects self-consistent request digest with substituted %s", field => {
    const f = bindingFixture();
    const changed = { ...f.request, [field]: field === "policyVersion" ? 2 : field === "mode" ? "PLAN" : "substituted" } as WorkflowApprovalRequest;
    expect(() => assertWorkflowPlanApproval(f.context, f.view, changed, hash(changed))).toThrow("match");
  });
  it("accepts exact plan intent and rejects substituted displayed model or revision bytes", () => {
    const f = bindingFixture();
    expect(() => assertWorkflowPlanApproval(f.context, f.view, f.request, hash(f.request))).not.toThrow();
    expect(() => assertWorkflowPlanApproval({ ...f.context, model: { ...f.context.model, modelId: "changed-model" } }, f.view, f.request, hash(f.request))).toThrow("match");
    expect(() => assertWorkflowPlanApproval({ ...f.context, modelDigest: "0".repeat(64) }, f.view, f.request, hash(f.request))).toThrow("match");
    expect(() => assertWorkflowPlanApproval(f.context, { ...f.view, revision: { ...f.view.revision, scope: ["outside.txt"] } }, f.request, hash(f.request))).toThrow("match");
  });
  it("binds the exact generated edit text, before hashes, task and batch digest", () => {
    const f = bindingFixture();
    expect(() => assertWorkflowEditApproval(f.context, f.view, f.task, f.task, f.editRequest, hash(f.editRequest))).not.toThrow();
    const changed = { ...f.task, proposedEdits: [{ ...f.task.proposedEdits[0]!, text: "hidden replacement" }] };
    expect(() => assertWorkflowEditApproval(f.context, f.view, f.task, changed, f.editRequest, hash(f.editRequest))).toThrow("batch");
    for (const changedRequest of [{ ...f.editRequest, taskId: "substituted" }, { ...f.editRequest, editsDigest: "0".repeat(64) }]) {
      expect(() => assertWorkflowEditApproval(f.context, f.view, f.task, f.task, changedRequest, hash(changedRequest))).toThrow("batch");
    }
  });
});
