import { describe, expect, it } from "vitest";
import { WorkflowCodeOutput, WorkflowPlanRevision, WorkflowRuntimeMethods, WorkflowTask } from "../src/workflow.js";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const model = { connectionId: id(1), modelId: "fake", providerKind: "fake", capabilityVersion: "a".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null };
const revision = { id: id(2), planId: id(3), sessionId: id(4), workspaceId: "workspace", revision: 1, baseCommit: "a".repeat(40), baseManifestHash: "a".repeat(64), instruction: "Keep scope", summary: "Keep scope", steps: ["Edit file"], scope: ["a.txt"], acceptance: ["Pass test"], model, modelDigest: "b".repeat(64), budget: { maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 30000, maxEdits: 16, maxRounds: 3 }, contextFiles: [{ path: "a.txt", hash: "c".repeat(64), text: "before\n" }], feedback: [], parentPlanId: null, parentRevisionId: null, createdAt: "2026-12-09T12:00:00.000Z" };
describe("bounded workflow contracts", () => {
  it("binds unique full scope and model identity and refuses implicit fallback", () => {
    expect(WorkflowPlanRevision.safeParse(revision).success).toBe(true);
    for (const input of [{ ...revision, scope: ["a.txt", "a.txt"] }, { ...revision, contextFiles: [] }, { ...revision, model: { ...model, fallback: { connectionId: id(5), modelId: "cloud" } } }, { ...revision, modelDigest: "wrong" }]) expect(WorkflowPlanRevision.safeParse(input).success).toBe(false);
  });
  it("bounds edit rounds, source text, unknown model fields and paginated responses", () => {
    expect(WorkflowCodeOutput.safeParse({ edits: [{ path: "../escape", beforeHash: "a".repeat(64), text: "bad" }], done: true }).success).toBe(false);
    expect(WorkflowCodeOutput.safeParse({ edits: [], done: true, approve: true }).success).toBe(false);
    expect(WorkflowPlanRevision.safeParse({ ...revision, budget: { ...revision.budget, maxRounds: 4 } }).success).toBe(false);
    expect(WorkflowRuntimeMethods["workflow.plan.list"].params.safeParse({ sessionId: id(1), afterId: null, limit: 17 }).success).toBe(false);
  });
  it("retains exact bounded proposed bytes as a task and refuses repeated paths", () => {
    const edit = { path: "a.txt", beforeHash: "a".repeat(64), text: "proposal" };
    const task = { id: id(1), sessionId: id(2), planRevisionId: id(3), planDigest: "a".repeat(64), approvalId: id(4), mode: "CODE", policyVersion: 0, model, modelDigest: "b".repeat(64), patchId: id(5), patchRevisionId: null, state: "waiting_approval", contextDigest: "c".repeat(64), startedAt: revision.createdAt, finishedAt: null, error: null, usage: null, editCount: 1, proposedEdits: [edit], editsDigest: "d".repeat(64) };
    expect(WorkflowTask.safeParse(task).success).toBe(true);
    expect(WorkflowTask.safeParse({ ...task, proposedEdits: [edit, edit] }).success).toBe(false);
    expect(WorkflowTask.safeParse({ ...task, proposedEdits: [{ ...edit, text: "x".repeat(16385) }] }).success).toBe(false);
  });
});
