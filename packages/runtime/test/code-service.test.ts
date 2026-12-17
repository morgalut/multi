import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, WorkflowRuntimeMethods, type Session, type WorkflowPlanView } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { CodeService } from "../src/workflow/code-service.js";
import type {ModelGateway} from "../src/models/gateway.js";
import {workflowCodeOutputV3JsonSchemaFor} from "@agent-studio/contracts";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const textHash = (v: string) => createHash("sha256").update(v).digest("hex");
const budget = { maxOutputTokens: 4096, maxContextBytes: 32768, timeoutMs: 5000, maxEdits: 4, maxRounds: 2 };
let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, workflow: CodeService, session: Session;
let review: { handle: ReturnType<typeof vi.fn<(method: string, input: unknown) => Promise<unknown>>> }, snapshot: string, source: string;
const ids = seqIds(72), clock = fixedClock();
beforeEach(async () => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); service = new RuntimeService({allowTestModels:true, uow, ids, clock });
  session = await service.handle("session.create", { workspaceId: "workflow-fixture", mode: "PLAN", policy: "MANUAL" }) as Session;
  snapshot = "a".repeat(64); source = "original\n";
  review = { handle: vi.fn(async (method: string, input: unknown) => {
    const p = input as { id: string; path: string; text: string | null; patchId: string; scope: string[]; requiredTests: string[] };
    if (method === "patch.prepare" || method === "patch.status") return { state: "idle", transactionId: null, revisionId: null, observedStateDigest: "b".repeat(64) };
    if (method === "patch.workspace") return { snapshotDigest: snapshot, workspaceId: session.workspaceId, baseCommit: "c".repeat(40), strictExecution: true, reason: "fixture", identity: { target: "x86_64-unknown-linux-gnu", sha256: "d".repeat(64) } };
    if (method === "patch.base.content") return { text: source };
    if (method === "patch.close") return { closed: true };
    if (method === "patch.edit") return { edited: true };
    if (method === "patch.capture") {
      const revision = { id: ids.uuid(), patchId: p.patchId, sessionId: session.id, revision: 1, workspaceId: session.workspaceId, baseCommit: "c".repeat(40), baseManifestHash: snapshot, files: [{ path: "a.txt", beforeHash: textHash(source), afterHash: textHash("changed\n"), beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 }], scope: p.scope, requiredTests: p.requiredTests };
      return { revision, patchDigest: hash(revision), state: "review_pending", tests: p.requiredTests.map(actionId => ({ actionId, state: "pending", exitCode: null, requestDigest: null })) };
    }
    throw new Error(`Unexpected ${method}`);
  }) };
  workflow = new CodeService({ service, review, uow, ids, clock });
});
afterEach(async () => { await workflow.close(); await service.dispose(); uow.close(); tmp.cleanup(); });
const create = async (overrides: object = {}) => WorkflowRuntimeMethods["workflow.plan.create"].result.parse(await workflow.handle("workflow.plan.create", { sessionId: session.id, expectedModelDigest: service.workflowModel(session.id).modelDigest, instruction: "Add a greeting", scope: ["a.txt"], acceptance: ["Keep original content"], budget, parentPlanId: null, parentRevisionId: null, ...overrides }));
const toCode = async () => { session = await service.handle("session.setMode", { sessionId: session.id, mode: "CODE", expectedPolicyVersion: session.policyVersion }) as Session; };
async function approve(view: WorkflowPlanView) {
  const assessed = WorkflowRuntimeMethods["workflow.plan.assess"].result.parse(await workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: view.revision.id }));
  expect(await workflow.handle("workflow.plan.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" })).toEqual({ accepted: true });
  return assessed;
}
const start = async (view: WorkflowPlanView) => WorkflowRuntimeMethods["workflow.task.start"].result.parse(await workflow.handle("workflow.task.start", { sessionId: session.id, planRevisionId: view.revision.id, planDigest: view.planDigest }));
async function settled(id: string) {
  const deadline = Date.now() + 3000;
  for (;;) { const value = WorkflowRuntimeMethods["workflow.task.get"].result.parse(await workflow.handle("workflow.task.get", { sessionId: session.id, taskId: id })); if (value.state !== "running") return value; if (Date.now() > deadline) throw new Error("task did not settle"); await new Promise(r => setTimeout(r, 5)); }
}
const writes = () => review.handle.mock.calls.filter(([method]) => ["patch.edit", "patch.capture"].includes(String(method)));

it("records exact dispatch context under the same inference trace as its model result", async () => {
  await create();
  const events = uow.read(tx => [...tx.events.backward(session.id)]);
  const prepared = events.find(e => e.payload.kind === "context.dispatch_prepared");
  const result = events.find(e => e.payload.kind === "workflow.model_result");
  expect(prepared).toBeDefined(); expect(result).toBeDefined(); expect(prepared!.traceId).toBe(result!.traceId);
  expect(prepared!.payload).toMatchObject({ purpose: "workflow.plan", status: "ready", components: ["acceptance", "feedback", "files", "instruction", "scope"], files: [{ path: "a.txt", contentHash: textHash(source) }] });
  expect(JSON.stringify(prepared!.payload)).not.toContain(source);
});
it("records complete-message overflow before refusing inference without truncating required source", async () => {
  source = "x".repeat(600);
  await expect(create({ budget: { ...budget, maxContextBytes: 1024 } })).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  const events = uow.read(tx => [...tx.events.backward(session.id)]);
  expect(events.some(e => e.payload.kind === "context.dispatch_prepared" && e.payload.status === "blocked")).toBe(true);
  expect(events.some(e => e.payload.kind === "workflow.model_result")).toBe(false); expect(writes()).toEqual([]);
});
describe("approved single-model coding workflow", () => {
  it.each(["MANUAL", "AUTO"] as const)("%s: PLAN stays read-only and generated scratch writes require separate exact approval", async policy => {
    session = { ...session, policy };
    uow.write(tx => tx.sessions.update(session));
    const plan = await create(); expect(plan.revision.contextFiles[0]?.hash).toBe(textHash(source)); expect(writes()).toEqual([]);
    await expect(workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: plan.revision.id })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    await toCode(); await approve(plan); const initial = await start(plan); const pending = await settled(initial.id);
    expect(pending.state).toBe("waiting_approval"); expect(pending.proposedEdits[0]?.text).toContain("Add a greeting"); expect(writes()).toEqual([]);
    const assessed = WorkflowRuntimeMethods["workflow.task.assess"].result.parse(await workflow.handle("workflow.task.assess", { sessionId: session.id, taskId: pending.id }));
    await expect(workflow.handle("workflow.task.decide", { sessionId: session.id, request: { ...assessed.request, editsDigest: "e".repeat(64) }, shownDigest: assessed.requestDigest, decision: "approve" })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await workflow.handle("workflow.task.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" });
    const result = await settled(initial.id); expect(result.state).toBe("review_pending"); expect(result.patchRevisionId).not.toBeNull(); expect(writes()).toHaveLength(2);
    expect(review.handle.mock.calls.find(([m]) => m === "patch.capture")?.[1]).toMatchObject({ requiredTests: [expect.any(String)] });
    await expect(workflow.handle("workflow.task.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  });
  it("refuses unapproved, superseded and changed-base plans without native edits", async () => {
    const first = await create(); await toCode(); await expect(start(first)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await approve(first); const next = await create({ parentPlanId: first.revision.id }); expect(next.revision.revision).toBe(2);
    await expect(start(first)).rejects.toMatchObject({ code: "STALE_BASE" }); snapshot = "e".repeat(64);
    await expect(approve(next)).rejects.toMatchObject({ code: "STALE_BASE" }); expect(writes()).toEqual([]);
  });
  it("invalidates model endpoint/config changes and session-policy changes after assessment", async () => {
    const plan = await create(); await toCode(); const assessed = WorkflowRuntimeMethods["workflow.plan.assess"].result.parse(await workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: plan.revision.id }));
    uow.write(tx => { const model = tx.models.getConnection(plan.revision.model.connectionId)!; tx.models.upsertConnection({ ...model, label: "new configuration" }); });
    await expect(workflow.handle("workflow.plan.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" })).rejects.toMatchObject({ code: "STALE_BASE" }); expect(writes()).toEqual([]);
  });
  it("an explicit plan denial revokes an older unconsumed approval", async () => {
    const plan = await create(); await toCode(); await approve(plan);
    const assessed = WorkflowRuntimeMethods["workflow.plan.assess"].result.parse(await workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: plan.revision.id }));
    await workflow.handle("workflow.plan.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "deny" });
    await expect(start(plan)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" }); expect(writes()).toEqual([]);
  });
  it("requires a correction plan after patch handoff rather than branching away from review feedback", async () => {
    const plan = await create(); await toCode(); await approve(plan); const pending = await settled((await start(plan)).id);
    const assessed = WorkflowRuntimeMethods["workflow.task.assess"].result.parse(await workflow.handle("workflow.task.assess", { sessionId: session.id, taskId: pending.id }));
    await workflow.handle("workflow.task.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" });
    const captured = await settled(pending.id); expect(captured.patchRevisionId).not.toBeNull();
    await approve(plan); const before = writes().length;
    await expect(start(plan)).rejects.toMatchObject({ code: "CONFLICT" }); expect(writes()).toHaveLength(before);
  });
  it.each(["out_of_scope", "malformed", "round_limit"])("rejects %s model output before every scratch edit", async failure => {
    const plan = await create(); await toCode(); await approve(plan);
    vi.spyOn(service, "workflowInfer").mockResolvedValue({ text: failure === "malformed" ? "not JSON" : JSON.stringify({ edits: [{ path: failure === "out_of_scope" ? "outside.txt" : "a.txt", beforeHash: textHash(source), text: failure === "round_limit" ? source : "changed\n" }], done: failure !== "round_limit" }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } });
    const result = await settled((await start(plan)).id); expect(result.state).toBe("failed"); expect(result.error?.code).toBe(failure === "out_of_scope" ? "POLICY_DENIED" : failure === "round_limit" ? "BUDGET_EXCEEDED" : "INVALID_MESSAGE"); expect(writes()).toEqual([]);
  });
  it("denied batch is durable cancelled evidence and does not replay generation or edits", async () => {
    const plan = await create(); await toCode(); await approve(plan); const pending = await settled((await start(plan)).id);
    const assessed = WorkflowRuntimeMethods["workflow.task.assess"].result.parse(await workflow.handle("workflow.task.assess", { sessionId: session.id, taskId: pending.id }));
    expect(await workflow.handle("workflow.task.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "deny" })).toMatchObject({ accepted: false, task: { state: "cancelled" } });
    expect(await workflow.handle("workflow.task.resume", { sessionId: session.id, taskId: pending.id })).toMatchObject({ state: "cancelled" });
    await expect(start(plan)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" }); expect(writes()).toEqual([]);
  });
  it("records exact scratch approval before dispatch and preserves uncertain capture without retry", async () => {
    const plan = await create(); await toCode(); await approve(plan); const pending = await settled((await start(plan)).id);
    const assessed = WorkflowRuntimeMethods["workflow.task.assess"].result.parse(await workflow.handle("workflow.task.assess", { sessionId: session.id, taskId: pending.id }));
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, params) => {
      if (method === "patch.edit") expect(uow.read(tx => tx.events.replay(session.id, 0, 100)).some(e => e.payload.kind === "workflow.decision" && e.payload.phase === "edits" && e.payload.requestDigest === assessed.requestDigest)).toBe(true);
      if (method === "patch.capture") throw new Error("lost capture response");
      return original(method, params);
    });
    await workflow.handle("workflow.task.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" });
    const failed = await settled(pending.id); expect(failed).toMatchObject({ state: "failed", error: { code: "UNKNOWN_OUTCOME" } });
    const before = writes().length; await workflow.handle("workflow.task.resume", { sessionId: session.id, taskId: pending.id }); expect(writes()).toHaveLength(before);
  });
  it("reconciles crashed running tasks as interrupted without model or scratch replay", async () => {
    const plan = await create(); await toCode(); const assessed = await approve(plan);
    const approval = uow.read(tx => tx.workflow.approval(plan.revision.id))!;
    const task = { id: ids.uuid(), sessionId: session.id, planRevisionId: plan.revision.id, planDigest: plan.planDigest, approvalId: assessed.request.id, mode: session.mode, policyVersion: session.policyVersion, model: plan.revision.model, modelDigest: plan.revision.modelDigest, patchId: ids.uuid(), patchRevisionId: null, state: "running" as const, contextDigest: hash({ files: plan.revision.contextFiles, feedback: plan.revision.feedback }), startedAt: clock.nowIso(), finishedAt: null, error: null, usage: null, editCount: 0, proposedEdits: [], editsDigest: null };
    uow.write(tx => { tx.workflow.saveApproval({ ...approval, consumedAt: clock.nowIso() }); tx.workflow.saveTask(task); });
    const infer = vi.spyOn(service, "workflowInfer");
    expect(workflow.recover()).toBe(1); expect(workflow.recover()).toBe(0);
    expect(await workflow.handle("workflow.task.resume", { sessionId: session.id, taskId: task.id })).toMatchObject({ state: "interrupted", error: { code: "UNKNOWN_OUTCOME" } });
    expect(infer).not.toHaveBeenCalled(); expect(writes()).toEqual([]);
  });
  it("cancels a model round after mode switch before any mutation", async () => {
    const plan = await create(); await toCode(); await approve(plan);
    let release!: () => void;
    vi.spyOn(service, "workflowInfer").mockImplementationOnce(async () => { await new Promise<void>(r => { release = r; }); return { text: JSON.stringify({ edits: [{ path: "a.txt", beforeHash: textHash(source), text: "changed\n" }], done: true }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } }; });
    const task = await start(plan); await new Promise(r => setTimeout(r, 0)); await service.handle("session.setMode", { sessionId: session.id, mode: "PLAN", expectedPolicyVersion: session.policyVersion }); release();
    expect((await settled(task.id)).state).toBe("cancelled"); expect(writes()).toEqual([]);
  });
  it("explicit user cancellation prevents a delayed provider response from writing scratch", async () => {
    const plan = await create(); await toCode(); await approve(plan);
    let release!: () => void;
    vi.spyOn(service, "workflowInfer").mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return { text: JSON.stringify({ edits: [{ path: "a.txt", beforeHash: textHash(source), text: "late response\n" }], done: true }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } };
    });
    const task = await start(plan); await new Promise(resolve => setTimeout(resolve, 0));
    expect(await workflow.handle("workflow.task.cancel", { sessionId: session.id, taskId: task.id })).toMatchObject({ state: "cancelled", error: { code: "CANCELLED" } });
    release();
    await workflow.close();
    expect(uow.read(tx => tx.workflow.task(task.id))?.state).toBe("cancelled");
    expect(writes()).toEqual([]);
  });
  it("rejects required context overflow before provider dispatch", async () => {
    source = "a".repeat(3000); const infer = vi.spyOn(service, "workflowInfer");
    await expect(create({ budget: { ...budget, maxContextBytes: 1024 } })).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" }); expect(infer).not.toHaveBeenCalled(); expect(writes()).toEqual([]);
  });
  it("does not share retained outdated excerpts outside the explicitly declared scope", async () => {
    const parent = await review.handle("patch.capture", { patchId: ids.uuid(), scope: ["a.txt"], requiredTests: [] }) as { revision: { id: string; patchId: string } };
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, params) => {
      if (method === "patch.get") return parent;
      if (method === "patch.content") return { text: source };
      if (method === "patch.comments.list") return { comments: [{ id: ids.uuid(), revisionId: parent.revision.id, patchId: parent.revision.patchId, supersedes: null, path: "outside.txt", side: "new", startLine: 0, endLine: 0, anchorHash: textHash("private excerpt"), selectedText: "private excerpt", contextBefore: [], contextAfter: [], body: "Retain this feedback", blocking: true, status: "outdated", resolution: null }], nextCursor: null };
      return original(method, params);
    });
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(create({ parentRevisionId: parent.revision.id })).rejects.toMatchObject({ code: "POLICY_DENIED" }); expect(infer).not.toHaveBeenCalled();
  });
  it.each(["baseCommit", "baseManifestHash"] as const)("rejects a parent patch with stale %s before reading its text or invoking the provider", async field => {
    const parent = await review.handle("patch.capture", { patchId: ids.uuid(), scope: ["a.txt"], requiredTests: [] }) as { revision: { id: string; patchId: string; baseCommit: string; baseManifestHash: string } };
    parent.revision[field] = "e".repeat(field === "baseCommit" ? 40 : 64);
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, params) => {
      if (method === "patch.get") return parent;
      if (method === "patch.content") return { text: "old parent bytes\n" };
      if (method === "patch.comments.list") return { comments: [], nextCursor: null };
      return original(method, params);
    });
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(create({ parentRevisionId: parent.revision.id })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(infer).not.toHaveBeenCalled();
    expect(review.handle.mock.calls.some(([method]) => method === "patch.content")).toBe(false);
  });
  it("pins the model before asynchronous context reads and rejects changes before provider dispatch", async () => {
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, params) => {
      if (method === "patch.base.content") {
        const connectionId = service.workflowModel(session.id).model.connectionId;
        uow.write(tx => { const model = tx.models.getConnection(connectionId)!; tx.models.upsertConnection({ ...model, label: "changed during context read" }); });
      }
      return original(method, params);
    });
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(create()).rejects.toMatchObject({ code: "STALE_BASE" }); expect(infer).not.toHaveBeenCalled();
  });
  it("rejects a stale queued model identity before context reads or inference", async () => {
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(create({ expectedModelDigest: "e".repeat(64) })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(review.handle).not.toHaveBeenCalled(); expect(infer).not.toHaveBeenCalled();
  });
  it("correlates proposal inference and every code round with the immutable plan and task", async () => {
    const plan = await create(); const infer = service.workflowInfer.bind(service); let rounds = 0;
    vi.spyOn(service, "workflowInfer").mockImplementation(async (input, signal) => {
      const result = await infer(input, signal);
      return input.phase === "code" && ++rounds === 1 ? { ...result, text: JSON.stringify({ ...JSON.parse(result.text), done: false }) } : result;
    });
    await toCode(); await approve(plan); const task = await settled((await start(plan)).id); expect(task.state).toBe("waiting_approval");
    const events = uow.read(tx => tx.events.replay(session.id, 0, 100)).map(e => e.payload).filter(p => p.kind === "workflow.model_result");
    expect(events.find(p => p.phase === "plan")).toMatchObject({ taskId: null, planRevisionId: plan.revision.id });
    const codeEvents = events.filter(p => p.phase === "code"); expect(codeEvents).toHaveLength(2);
    for (const event of codeEvents) expect(event).toMatchObject({ taskId: task.id, planRevisionId: plan.revision.id, model: plan.revision.model });
    expect(new Set(codeEvents.map(e => e.runId)).size).toBe(2);
  });
});
describe("exact search/replace code output (additive V2)", () => {
  const usage = { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" as const };
  async function run(files: Record<string, string>, outputs: unknown[]) {
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, params) => method === "patch.base.content" ? { text: files[(params as { path: string }).path] } : original(method, params));
    const plan = await create({ scope: Object.keys(files) }); await toCode(); await approve(plan);
    const infer = vi.spyOn(service, "workflowInfer"); for (const output of outputs) infer.mockResolvedValueOnce({ text: JSON.stringify(output), usage });
    return settled((await start(plan)).id);
  }
  const base = "alpha\nbeta\ngamma\n";
  it("applies a unique replacement and persists a full-text proposal bound to the original base hash", async () => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: textHash(base), replacements: [{ oldText: "beta\n", newText: "BETA $& $1\n" }] }], done: true }]);
    expect(task.state).toBe("waiting_approval");
    expect(task.proposedEdits).toEqual([{ path: "a.txt", beforeHash: textHash(base), text: "alpha\nBETA $& $1\ngamma\n" }]);
    expect(task.editsDigest).toBe(hash(task.proposedEdits)); expect(task.editCount).toBe(1); expect(writes()).toEqual([]);
  });
  it.each([["absent\n", 0], ["a", 3]] as const)("refuses oldText %j that matches %i times with a precise message", async (oldText, count) => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: textHash(base), replacements: [{ oldText: "alpha", newText: "A" }, { oldText, newText: "x" }] }], done: true }]);
    expect(task.state).toBe("failed"); expect(task.error).toEqual({ code: "INVALID_MESSAGE", message: `replacement 2 for a.txt: oldText matched ${count} times` });
    expect(task.proposedEdits).toEqual([]); expect(writes()).toEqual([]);
  });
  it("counts overlapping occurrences so an ambiguous anchor is never guessed", async () => {
    const task = await run({ "a.txt": "aaa\n" }, [{ edits: [{ path: "a.txt", beforeHash: textHash("aaa\n"), replacements: [{ oldText: "aa", newText: "b" }] }], done: true }]);
    expect(task.error).toEqual({ code: "INVALID_MESSAGE", message: "replacement 1 for a.txt: oldText matched 2 times" });
  });
  it("applies multiple replacements in order, each against the previous result", async () => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: textHash(base), replacements: [{ oldText: "beta", newText: "delta" }, { oldText: "delta\ngamma", newText: "epsilon" }, { oldText: "alpha\n", newText: "" }] }], done: true }]);
    expect(task.proposedEdits).toEqual([{ path: "a.txt", beforeHash: textHash(base), text: "epsilon\n" }]);
  });
  it("mixes full-text and replacement edits across files and rounds against the virtual text", async () => {
    const other = "one\ntwo\n";
    const after = "alpha\nBETA\ngamma\n";
    const task = await run({ "a.txt": base, "b.txt": other }, [
      { edits: [{ path: "a.txt", beforeHash: textHash(base), replacements: [{ oldText: "beta", newText: "BETA" }] }, { path: "b.txt", beforeHash: textHash(other), text: "whole\n" }], done: false },
      { edits: [{ path: "a.txt", beforeHash: textHash(after), replacements: [{ oldText: "gamma", newText: "GAMMA" }] }], done: true },
    ]);
    expect(task.state).toBe("waiting_approval"); expect(task.editCount).toBe(3);
    expect(task.proposedEdits).toEqual([{ path: "a.txt", beforeHash: textHash(base), text: "alpha\nBETA\nGAMMA\n" }, { path: "b.txt", beforeHash: textHash(other), text: "whole\n" }]);
    expect(task.editsDigest).toBe(hash(task.proposedEdits));
  });
  it("refuses a stale replacement base hash before applying it", async () => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: "f".repeat(64), replacements: [{ oldText: "beta", newText: "x" }] }], done: true }]);
    expect(task.error?.code).toBe("POLICY_DENIED"); expect(writes()).toEqual([]);
  });
  it("refuses replacements against a new (empty) file; full text is required", async () => {
    const task = await run({ "new.txt": "" }, [{ edits: [{ path: "new.txt", beforeHash: textHash(""), replacements: [{ oldText: "x", newText: "y" }] }], done: true }]);
    expect(task.error).toEqual({ code: "INVALID_MESSAGE", message: "replacement edit for new.txt targets an empty or new file; return full text" });
    expect(task.proposedEdits).toEqual([]); expect(writes()).toEqual([]);
  });
  it("still accepts the original full-text-only output", async () => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: textHash(base), text: "full\n" }], done: true }]);
    expect(task.proposedEdits).toEqual([{ path: "a.txt", beforeHash: textHash(base), text: "full\n" }]);
  });
  it("refuses a replacement result above the frozen full-text bound", async () => {
    const big = "x".repeat(9000) + "\nEND\n";
    const task = await run({ "a.txt": big }, [{ edits: [{ path: "a.txt", beforeHash: textHash(big), replacements: [{ oldText: "END", newText: "y".repeat(8000) }] }], done: true }]);
    expect(task.error).toEqual({ code: "BUDGET_EXCEEDED", message: "replacement result for a.txt exceeds the full-text edit bound" }); expect(writes()).toEqual([]);
  });
  it("refuses replacement shapes outside the contract bounds", async () => {
    const task = await run({ "a.txt": base }, [{ edits: [{ path: "a.txt", beforeHash: textHash(base), replacements: [{ oldText: "", newText: "x" }] }], done: true }]);
    expect(task.error?.code).toBe("INVALID_MESSAGE"); expect(task.error?.message).toContain("failed its contract");
  });
});

it('routes exact replacement output through the real fake-adapter gateway into immutable full-text approval',async()=>{
 const adapter=(service as unknown as {gateway:ModelGateway}).gateway.registry.get('fake');const original=adapter.stream;
 vi.spyOn(adapter,'stream').mockImplementation(async function*(ctx,request,signal){
  if(!request.messages.some(m=>m.role==='system'&&m.content==='agentstudio.workflow.v1:code')){yield* original(ctx,request,signal);return;}
  expect(request.responseFormat).toEqual(workflowCodeOutputV3JsonSchemaFor(['a.txt']));
  expect(request.messages.some(m=>m.role==='system'&&m.content.includes('replacements:[{oldText,newText}]'))).toBe(true);
  yield {type:'text_delta',text:JSON.stringify({edits:[{path:'a.txt',beforeHash:textHash(source),replacements:[{oldText:'original',newText:'changed'}]}],done:true})};
  yield {type:'usage',inputTokens:1,outputTokens:40};yield {type:'finish',reason:'stop'};
 });
 const plan=await create();await toCode();await approve(plan);const task=await settled((await start(plan)).id);
 expect(task.state).toBe('waiting_approval');expect(task.proposedEdits).toEqual([{path:'a.txt',beforeHash:textHash(source),text:'changed\n'}]);expect(task.editsDigest).toBe(hash(task.proposedEdits));expect(writes()).toEqual([]);
});
it('blocks invalid generated syntax with precise bounded diagnostics and no additional inference',async()=>{
 const plan=await create({scope:['a.js'],budget:{...budget,maxRounds:1}});await toCode();await approve(plan);
 const infer=vi.spyOn(service,'workflowInfer').mockResolvedValue({text:JSON.stringify({edits:[{path:'a.js',beforeHash:textHash(source),text:'const SECRET_SOURCE = ;'}],done:true}),usage:{inputTokens:1,outputTokens:1,costMicroUsd:null,billing:'local'}});
 const task=await settled((await start(plan)).id);expect(task.state).toBe('failed');expect(task.error?.message).toMatch(/a.js:1:/);expect(task.error?.message).not.toContain('SECRET_SOURCE');expect(infer).toHaveBeenCalledTimes(1);expect(writes()).toEqual([]);
});

it("keeps an edit running while a chat reply starts, streams and ends in the same session", async () => {
  const plan = await create(); await toCode(); await approve(plan);
  let finish!: (text: string) => void; const answer = new Promise<string>(resolve => { finish = resolve; });
  vi.spyOn(service, "workflowInfer").mockImplementation(async () => ({ text: await answer, usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } }));
  const task = await start(plan);
  const { runId } = await service.handle("chat.send", { sessionId: session.id, text: "How are you?" }) as { runId: string };
  expect(service.getSession(session.id).status).toBe("running");
  expect(await workflow.handle("workflow.task.get", { sessionId: session.id, taskId: task.id })).toMatchObject({ state: "running" });
  await service.settled(runId); expect(service.getSession(session.id).status).toBe("active");
  finish(JSON.stringify({ version: 3, done: true, edits: [{ path: "a.txt", text: "changed\n" }] }));
  expect((await settled(task.id)).state).toBe("waiting_approval"); expect(writes()).toEqual([]);
});
it("still stops an edit when the mode changes during a chat reply", async () => {
  const plan = await create(); await toCode(); await approve(plan);
  vi.spyOn(service, "workflowInfer").mockImplementation((_input, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
  const task = await start(plan); await service.handle("chat.send", { sessionId: session.id, text: "hello" });
  const now = service.getSession(session.id); await service.handle("session.setMode", { sessionId: session.id, mode: "PLAN", expectedPolicyVersion: now.policyVersion });
  expect((await settled(task.id)).state).toBe("cancelled"); expect(writes()).toEqual([]);
});
it("does not charge time spent queued behind a chat reply to the edit", async () => {
  const plan = await create({ budget: { ...budget, timeoutMs: 1000 } }); await toCode(); await approve(plan);
  vi.spyOn(service, "activeRunCount", "get").mockReturnValue(1);
  vi.spyOn(service, "workflowInfer").mockImplementation(async (_input, signal, started) => {
    await new Promise(r => setTimeout(r, 1200)); expect(signal.aborted).toBe(false); started?.();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  });
  expect(await settled((await start(plan)).id)).toMatchObject({ state: "failed", error: { code: "BUDGET_EXCEEDED" } });
});
it.each([
 ['a repeated file',{version:3,done:true,edits:[{path:'a.txt',text:'SECRET_ONE'},{path:'a.txt',text:'SECRET_TWO'}]},'the same file appears more than once'],
 ['a missing field',{version:3,edits:[],SECRET_KEY:1},'the format is wrong at'],
])('names the broken rule for %s without quoting the model or calling it again',async(_name,output,reason)=>{
 const plan=await create();await toCode();await approve(plan);
 const infer=vi.spyOn(service,'workflowInfer').mockResolvedValue({text:JSON.stringify(output),usage:{inputTokens:1,outputTokens:1,costMicroUsd:null,billing:'local'}});
 const task=await settled((await start(plan)).id);expect(task.state).toBe('failed');expect(task.error?.message).toContain(reason);expect(task.error?.message).not.toContain('SECRET');
 expect(infer).toHaveBeenCalledTimes(1);expect(writes()).toEqual([]);
});
it('records a model that found nothing to change as plain information without retrying or staging',async()=>{
 const plan=await create();await toCode();await approve(plan);
 const infer=vi.spyOn(service,'workflowInfer').mockResolvedValue({text:JSON.stringify({version:3,edits:[],done:true}),usage:{inputTokens:1,outputTokens:1,costMicroUsd:null,billing:'local'}});
 const task=await settled((await start(plan)).id);expect(task.state).toBe('failed');expect(task.error?.message).toContain('nothing to change in a.txt');
 const events=uow.read(tx=>[...tx.events.backward(session.id)]);
 expect(events.some(e=>e.payload.kind==='log'&&e.payload.level==='info'&&e.payload.message.includes(task.id)&&e.payload.message.includes('nothing to change'))).toBe(true);
 expect(infer).toHaveBeenCalledTimes(1);expect(writes()).toEqual([]);
});

it("keeps a saved plan valid when a model refresh changes only its timestamp", () => {
  const target = service.workflowModel(session.id);
  uow.write(tx => { const { connectionId } = target.model; tx.models.replaceModels(connectionId, tx.models.listModels(connectionId).map(info => ({ ...info, probedAt: "2031-01-01T00:00:00.000Z" }))); });
  expect(service.workflowModel(session.id).modelDigest).toBe(target.modelDigest);
});
it("records a slow model as a time limit, not as a user cancellation", async () => {
  const plan = await create({ budget: { ...budget, timeoutMs: 1000 } }); await toCode(); const view = { ...plan }; await approve(view);
  vi.spyOn(service, "workflowInfer").mockImplementation((_input, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
  const task = await settled((await start(view)).id);
  expect(task).toMatchObject({ state: "failed", error: { code: "BUDGET_EXCEEDED" } }); expect(task.error!.message).toContain("time limit"); expect(writes()).toEqual([]);
});
it("sends source once and treats a file returned unchanged as no edit", async () => {
  const plan = await create(); await toCode(); await approve(plan);
  const infer = vi.spyOn(service, "workflowInfer").mockResolvedValue({ text: JSON.stringify({ edits: [{ path: "a.txt", beforeHash: textHash(source), text: source }], done: true }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } } as never);
  const task = await settled((await start(plan)).id);
  expect(task).toMatchObject({ state: "failed", error: { code: "INVALID_MESSAGE" } });
  expect(JSON.stringify(infer.mock.calls[0]![0].packet).split(JSON.stringify(source)).length - 1).toBe(1);
});
