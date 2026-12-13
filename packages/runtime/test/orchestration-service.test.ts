import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { canonicalJson, OrchestratorRuntimeMethods, ReviewerRecord, type OrchestratorRun, type OrchestratorTaskInput, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { OrchestratorService } from "../src/workflow/orchestration/service.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";
const textHash = (s: string) => createHash("sha256").update(s).digest("hex");
const hash = (v: unknown) => textHash(canonicalJson(v));
const connectionId = "fa4e0000-0000-4000-8000-000000000001";
const model = (modelId: string) => ({ connectionId, modelId });
const scope = ["a.ts", "b.ts"];
const tasks: OrchestratorTaskInput[] = [
  { id: "a", role: "writer", dependsOn: [], readPaths: ["a.ts"], writePaths: ["a.ts"], instruction: "fix a", priority: 0, models: [model("fake-orchestrator-a")], maxOutputTokens: 1024, maxContextBytes: 8192 },
  { id: "b", role: "writer", dependsOn: [], readPaths: ["b.ts"], writePaths: ["b.ts"], instruction: "fix b", priority: 0, models: [model("fake-orchestrator-b")], maxOutputTokens: 1024, maxContextBytes: 8192 },
  { id: "judge", role: "judge", dependsOn: ["a", "b"], readPaths: scope, writePaths: [], instruction: "judge merged output", priority: 0, models: [model("fake-orchestrator-judge")], maxOutputTokens: 1024, maxContextBytes: 16384 },
];
const policy = { maxConcurrency: 2, maxPerProvider: 2, maxPerResource: 2, maxCalls: 8, maxTokens: 100000, maxCostMicroUsd: 1000, unknownCost: "reserve" as const, unknownCostReserveMicroUsd: 100, timeoutMs: 5000, maxAttempts: 1, dataPolicy: "local_only" as const };
let tmp: TempDir, uow: SqliteUnitOfWork, runtime: RuntimeService, service: OrchestratorService, session: Session;
let port: { withExclusive: <T>(operation: (request: (method: string, params: unknown) => Promise<unknown>) => Promise<T>) => Promise<T>; handle: ReturnType<typeof vi.fn<(method: string, params: unknown) => Promise<unknown>>> }, source: Record<string, string>;
beforeEach(async () => {
  tmp = tempDir(); const ids = seqIds(95), clock = fixedClock(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); runtime = new RuntimeService({allowTestModels:true, uow, ids, clock });
  session = await runtime.handle("session.create", { workspaceId: "orchestration-fixture", mode: "ORCHESTRATOR", policy: "AUTO" }) as Session;
  source = { "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n" };
  port = { withExclusive: async operation => operation(port.handle), handle: vi.fn(async (method, raw) => {
    const p = raw as { path: string };
    if (method === "patch.prepare" || method === "patch.close") return {};
    if (method === "patch.workspace") return { strictExecution: true, baseCommit: "a".repeat(40), snapshotDigest: "b".repeat(64) };
    if (method === "patch.base.content") return { text: source[p.path] };
    throw Error(`Unexpected native method ${method}`);
  }) };
  service = new OrchestratorService({ service: runtime, review: port, uow, ids, clock });
});
afterEach(async () => { await service?.close(); await runtime.dispose(); uow.close(); tmp.cleanup(); });
async function create(extra: object = {}) {
  const targets = await runtime.orchestratorModels(session.id, tasks.flatMap(t => t.models));
  return OrchestratorRuntimeMethods["orchestrator.create"].result.parse(await service.handle("orchestrator.create", { sessionId: session.id, instruction: "update isolated files", scope, tasks, policy, expectedModelDigests: targets.map(t => t.modelDigest), ...extra }));
}
const pinned = (r: OrchestratorRun) => ({ sessionId: session.id, runId: r.plan.id, planDigest: r.planDigest });
async function approve(run: OrchestratorRun, phase: "plan" | "edits") {
  const assessment = OrchestratorRuntimeMethods["orchestrator.assess"].result.parse(await service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase }));
  return service.handle("orchestrator.decide", { sessionId: session.id, request: assessment.request, shownDigest: assessment.requestDigest, decision: "approve" });
}
async function settled(run: OrchestratorRun) {
  for (let n = 0; n < 200; n++) { const value = uow.read(tx => tx.orchestration.run(run.plan.id))!; if (!["running", "paused"].includes(value.state)) return value; await new Promise(r => setTimeout(r, 5)); }
  throw Error("orchestration did not settle");
}
it("checks displayed target identity before reading source, and requires ORCHESTRATOR even in Auto", async () => {
  await expect(create({ expectedModelDigests: tasks.map(() => "0".repeat(64)) })).rejects.toMatchObject({ code: "STALE_BASE" });
  expect(port.handle).not.toHaveBeenCalled();
  uow.write(tx => tx.sessions.update({ ...session, mode: "REVIEWER" }));
  await expect(create()).rejects.toMatchObject({ code: "POLICY_DENIED" });
  expect(port.handle).not.toHaveBeenCalled();
});
it("captures immutable scoped evidence, releases the native lease and requires exact plan approval", async () => {
  const run = await create(); expect(run.state).toBe("proposed"); expect(run.patchId).toBeTruthy();
  expect(run.plan.files.map(f => ({ path: f.path, hash: f.hash }))).toEqual(scope.map(path => ({ path, hash: textHash(source[path]!) })));
  expect(port.handle.mock.calls.at(-1)?.[0]).toBe("patch.close");
  const infer = vi.spyOn(runtime, "orchestratorInfer");
  await expect(service.handle("orchestrator.start", pinned(run))).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  expect(infer).not.toHaveBeenCalled();
  const assessment = OrchestratorRuntimeMethods["orchestrator.assess"].result.parse(await service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase: "plan" }));
  await expect(service.handle("orchestrator.decide", { sessionId: session.id, request: assessment.request, shownDigest: "0".repeat(64), decision: "approve" })).rejects.toMatchObject({ code: "STALE_BASE" });
});
it("runs distinct pinned models concurrently, retains reservations and waits for human merged-batch approval", async () => {
  const run = await create(); await approve(run, "plan");
  let active = 0, peak = 0;
  vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async (input, signal) => {
    active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 15)); active--;
    if (signal.aborted) throw Error("cancelled");
    const path = input.taskId === "a" ? "a.ts" : "b.ts";
    return { text: JSON.stringify(input.phase === "judge" ? { summary: "separate advisory review", edits: [], verdict: "accept" } : { summary: "isolated proposal", edits: [{ path, beforeHash: textHash(source[path]!), text: source[path] + "// proposed\n" }], verdict: null }), usage: { inputTokens: 10, outputTokens: 20, costMicroUsd: null, billing: "local" } };
  });
  await service.handle("orchestrator.start", pinned(run)); const done = await settled(run);
  expect(done.state).toBe("waiting_approval"); expect(done.tasks).toHaveLength(3); expect(peak).toBe(2); expect(done.ledger.calls).toBe(3); expect(done.edits).toHaveLength(2);
  expect(port.handle.mock.calls.filter(([m]) => ["patch.edit", "patch.capture", "patch.execute"].includes(m))).toEqual([]);
  await expect(service.handle("orchestrator.integrate", { ...pinned(run), editsDigest: done.editsDigest })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
});
it("settles both active cancellations before final persistence and never replays them after restart", async () => {
  const run = await create(); await approve(run, "plan");
  const release: Array<() => void> = [];
  const infer = vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async () => {
    await new Promise<void>(resolve => release.push(resolve));
    return { text: '{"summary":"late result","edits":[],"verdict":null}', usage: { inputTokens: 10, outputTokens: 20, costMicroUsd: null, billing: "local" } };
  });
  await service.handle("orchestrator.start", pinned(run));
  for (let n = 0; n < 100 && release.length < 2; n++) await new Promise(r => setTimeout(r, 2));
  expect(release).toHaveLength(2);
  await service.handle("orchestrator.cancel", pinned(run));
  release.forEach(resolve => resolve());
  const done = await settled(run);
  expect(done.state).toBe("cancelled"); expect(done.tasks.every(t => ["cancelled", "blocked"].includes(t.state))).toBe(true);
  expect(done.ledger).toMatchObject({ calls: 2, reservedTokens: 0, reservedCostMicroUsd: 0, chargedTokens: 60, unknownCalls: 2 });
  expect(infer).toHaveBeenCalledTimes(2);
  await service.close(); service = new OrchestratorService({ service: runtime, review: port, uow, ids: seqIds(96), clock: fixedClock() });
  expect(service.recover()).toBe(0); expect(infer).toHaveBeenCalledTimes(2);
});
it("times out active calls, retains unknown reservations as charged and starts no judge", async () => {
  const run = await create({ policy: { ...policy, timeoutMs: 1000 } }); await approve(run, "plan");
  const infer = vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async (_, signal) => {
    await new Promise<void>((_, reject) => { signal.addEventListener("abort", () => reject(Error("fixture abort")), { once: true }); });
    throw Error("unreachable");
  });
  await service.handle("orchestrator.start", pinned(run));
  let done = run;
  for (let n = 0; n < 300; n++) { done = uow.read(tx => tx.orchestration.run(run.plan.id))!; if (done.state === "failed") break; await new Promise(r => setTimeout(r, 5)); }
  expect(done.state).toBe("failed"); expect(done.error?.code).toBe("BUDGET_EXCEEDED"); expect(done.ledger.calls).toBe(2); expect(done.ledger.reservedTokens).toBe(0); expect(done.ledger.chargedTokens).toBe(2 * (8192 + 1024)); expect(infer).toHaveBeenCalledTimes(2);
  expect(done.tasks.some(t => t.state === "running")).toBe(false);
});
it("refuses changed model/base before scheduling and invalidates a live run on a mode switch", async () => {
  const run = await create(); await approve(run, "plan");
  const getTargets = runtime.orchestratorModels.bind(runtime), models = vi.spyOn(runtime, "orchestratorModels").mockImplementation(async (id, refs) => (await getTargets(id, refs)).map(t => ({ ...t, modelDigest: "0".repeat(64) })));
  await expect(service.handle("orchestrator.start", pinned(run))).rejects.toMatchObject({ code: "STALE_BASE" }); models.mockRestore();
  const original = port.handle.getMockImplementation()!; port.handle.mockImplementation(async (method, raw) => method === "patch.workspace" ? { strictExecution: true, baseCommit: "c".repeat(40), snapshotDigest: "d".repeat(64) } : original(method, raw));
  await expect(service.handle("orchestrator.start", pinned(run))).rejects.toMatchObject({ code: "STALE_BASE" }); port.handle.mockImplementation(original);
  const release: Array<() => void> = []; vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async (_, signal) => { await new Promise<void>(resolve => { release.push(resolve); signal.addEventListener("abort", () => resolve(), { once: true }); }); return { text: "{}", usage: { inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "local" } }; });
  await service.handle("orchestrator.start", pinned(run));
  for (let n = 0; n < 100 && release.length < 2; n++) await new Promise(r => setTimeout(r, 2));
  await runtime.handle("session.setMode", { sessionId: session.id, mode: "REVIEWER", expectedPolicyVersion: session.policyVersion }); release.forEach(resolve => resolve());
  const done = await settled(run); expect(done.state).toBe("cancelled"); expect(done.ledger.calls).toBe(2); expect(done.tasks.every(t => t.state !== "running")).toBe(true);
});
it("materializes only an exact human-approved batch and attaches only its completed whole-patch reviewer gate", async () => {
  const run = await create(); await approve(run, "plan");
  vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async input => {
    const path = input.taskId === "a" ? "a.ts" : "b.ts";
    return { text: JSON.stringify(input.phase === "judge" ? { summary: "advisory only", edits: [], verdict: "accept" } : { summary: "proposal", edits: [{ path, beforeHash: textHash(source[path]!), text: source[path] + "// proposal\n" }], verdict: null }), usage: { inputTokens: 1, outputTokens: 2, costMicroUsd: null, billing: "local" } };
  });
  await service.handle("orchestrator.start", pinned(run)); const ready = await settled(run); await approve(ready, "edits");
  const original = port.handle.getMockImplementation()!;
  port.handle.mockImplementation(async (method, raw) => {
    if (method === "patch.edit") return {};
    if (method === "patch.capture") {
      const p = raw as { patchId: string; scope: string[]; requiredTests: string[] };
      const revision = { id: seqIds(98).uuid(), patchId: p.patchId, sessionId: session.id, workspaceId: session.workspaceId, revision: 1, baseCommit: run.plan.baseCommit, baseManifestHash: run.plan.baseManifestHash, scope: p.scope, requiredTests: p.requiredTests, files: ready.edits.map(e => ({ path: e.path, beforeHash: e.beforeHash, afterHash: e.text === null ? null : textHash(e.text), beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 })) };
      const view = { revision, patchDigest: hash(revision), state: "review_pending" as const, tests: p.requiredTests.map(id => ({ actionId: id, state: "pending" as const, exitCode: null, requestDigest: null })) };
      uow.write(tx => tx.review.save(view)); return view;
    }
    return original(method, raw);
  });
  const integrated = OrchestratorRuntimeMethods["orchestrator.integrate"].result.parse(await service.handle("orchestrator.integrate", { ...pinned(run), editsDigest: ready.editsDigest }));
  expect(integrated.state).toBe("review_pending"); expect(integrated.reviewerReviewId).toBeNull();
  await expect(service.handle("orchestrator.integrate", { ...pinned(run), editsDigest: ready.editsDigest })).rejects.toMatchObject({ code: "CONFLICT" });
  await runtime.handle("session.setMode", { sessionId: session.id, mode: "REVIEWER", expectedPolicyVersion: session.policyVersion });
  const files = run.plan.files.map(f => ({ ...f, side: "new" as const })), reviewScope = { kind: "patch" as const, paths: run.plan.scope, selection: null, patchRevisionId: seqIds(99).uuid() };
  const reviewer = ReviewerRecord.parse({ id: seqIds(97).uuid(), sessionId: session.id, workspaceId: session.workspaceId, baseCommit: run.plan.baseCommit, baseManifestHash: run.plan.baseManifestHash, scope: reviewScope, files, snapshotDigest: hash({ workspaceId: session.workspaceId, baseCommit: run.plan.baseCommit, baseManifestHash: run.plan.baseManifestHash, scope: reviewScope, files }), model: run.plan.tasks[0]!.models[0]!.model, modelDigest: run.plan.tasks[0]!.models[0]!.modelDigest, includeModel: false, budget: { maxContextBytes: 32768, maxOutputTokens: 1024, timeoutMs: 5000 }, parentReviewId: null, state: "running", createdAt: fixedClock().nowIso(), finishedAt: null, usage: null, error: null });
  uow.write(tx => { tx.reviewer.saveReview(reviewer); tx.reviewer.saveReview({ ...reviewer, state: "completed", finishedAt: fixedClock().nowIso() }); });
  await expect(service.handle("orchestrator.reviewerGate", { sessionId: session.id, runId: run.plan.id, reviewId: reviewer.id })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  const exactFiles = run.plan.files.flatMap(file => {
    const updated = ready.edits.find(edit => edit.path === file.path)!;
    return [{ ...file, side: "old" as const }, { path: file.path, side: "new" as const, text: updated.text!, hash: textHash(updated.text!) }];
  });
  const createReview = (reviewId: string, paths: string[]) => {
    const scope = { ...reviewScope, paths, patchRevisionId: integrated.patchRevisionId }, files = exactFiles.filter(f => paths.includes(f.path));
    const current = ReviewerRecord.parse({ ...reviewer, id: reviewId, scope, files, snapshotDigest: hash({ workspaceId: session.workspaceId, baseCommit: run.plan.baseCommit, baseManifestHash: run.plan.baseManifestHash, scope, files }) });
    uow.write(tx => { tx.reviewer.saveReview(current); tx.reviewer.saveReview({ ...current, state: "completed", finishedAt: fixedClock().nowIso() }); });
    return current;
  };
  const partial = createReview(seqIds(100).uuid(), ["a.ts"]);
  await expect(service.handle("orchestrator.reviewerGate", { sessionId: session.id, runId: run.plan.id, reviewId: partial.id })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  const complete = createReview(seqIds(101).uuid(), run.plan.scope);
  const attached = OrchestratorRuntimeMethods["orchestrator.reviewerGate"].result.parse(await service.handle("orchestrator.reviewerGate", { sessionId: session.id, runId: run.plan.id, reviewId: complete.id }));
  expect(attached.reviewerReviewId).toBe(complete.id);
  expect(port.handle.mock.calls.filter(([method]) => method === "patch.execute")).toEqual([]);
});
it("never retries an uncertain native capture or starts another materialization with its consumed approval", async () => {
  const run = await create(); await approve(run, "plan");
  vi.spyOn(runtime, "orchestratorInfer").mockImplementation(async input => {
    const path = input.taskId === "a" ? "a.ts" : "b.ts";
    return { text: JSON.stringify(input.phase === "judge" ? { summary: "advisory only", edits: [], verdict: "accept" } : { summary: "proposal", edits: [{ path, beforeHash: textHash(source[path]!), text: source[path] + "// proposal\n" }], verdict: null }), usage: { inputTokens: 1, outputTokens: 2, costMicroUsd: null, billing: "local" } };
  });
  await service.handle("orchestrator.start", pinned(run)); const ready = await settled(run); await approve(ready, "edits");
  const original = port.handle.getMockImplementation()!;
  port.handle.mockImplementation(async (method, raw) => { if (method === "patch.edit") return {}; if (method === "patch.capture") throw Error("uncertain transport fixture"); return original(method, raw); });
  const input = { ...pinned(run), editsDigest: ready.editsDigest };
  await expect(service.handle("orchestrator.integrate", input)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
  const failed = uow.read(tx => tx.orchestration.run(run.plan.id))!;
  expect(failed).toMatchObject({ state: "failed", patchId: run.patchId, patchRevisionId: null, error: { code: "UNKNOWN_OUTCOME" } });
  expect(uow.read(tx => tx.orchestration.approval(run.plan.id, "edits"))?.consumedAt).not.toBeNull();
  await expect(service.handle("orchestrator.integrate", input)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(port.handle.mock.calls.filter(([method]) => method === "patch.capture")).toHaveLength(1);
});
it("revalidates target configuration after asynchronous fresh workspace checks", async () => {
  const run = await create(), original = port.handle.getMockImplementation()!;
  port.handle.mockImplementation(async (method, raw) => {
    const result = await original(method, raw);
    if (method === "patch.workspace") uow.write(tx => { const c = tx.models.getConnection(connectionId)!; tx.models.upsertConnection({ ...c, label: "changed during workspace validation" }); });
    return result;
  });
  await expect(service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase: "plan" })).rejects.toMatchObject({ code: "STALE_BASE" });
  expect(port.handle.mock.calls.at(-1)?.[0]).toBe("patch.close"); expect(uow.read(tx => tx.orchestration.run(run.plan.id))!.state).toBe("proposed");
});
it.each(["create", "assess"])("fails closed when native workspace becomes unavailable during %s", async operation => {
  const run = operation === "assess" ? await create() : null, original = port.handle.getMockImplementation()!;
  port.handle.mockImplementation(async (method, raw) => method === "patch.workspace" ? null : original(method, raw));
  if (run) await expect(service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase: "plan" })).rejects.toMatchObject({ code: "STALE_BASE" });
  else await expect(create()).rejects.toMatchObject({ code: "UNSUPPORTED_ISOLATION" });
  expect(port.handle.mock.calls.at(-1)?.[0]).toBe("patch.close");
});

it.each(["unanswered", "denied", "expired", "restarted", "lost_approved_response"] as const)("preserves permission, state and analytics boundaries when consent is %s", async scenario => {
  const run = await create(), infer = vi.spyOn(runtime, "orchestratorInfer");
  const assessment = OrchestratorRuntimeMethods["orchestrator.assess"].result.parse(await service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase: "plan" }));
  const params = { sessionId: session.id, request: assessment.request, shownDigest: assessment.requestDigest, decision: scenario === "denied" ? "deny" : "approve" };
  if (scenario === "denied") {
    expect(await service.handle("orchestrator.decide", params)).toMatchObject({ accepted: false, run: { state: "cancelled" } });
    await expect(service.handle("orchestrator.decide", params)).rejects.toMatchObject({ code: "STALE_BASE" });
  } else if (scenario === "expired") {
    const now = vi.spyOn(Date, "now").mockReturnValue(assessment.request.expiresAt + 1);
    try { await expect(service.handle("orchestrator.decide", params)).rejects.toMatchObject({ code: "STALE_BASE" }); } finally { now.mockRestore(); }
  } else if (scenario === "restarted") {
    await service.close(); service = new OrchestratorService({ service: runtime, review: port, uow, ids: seqIds(96), clock: fixedClock() });
    expect(service.recover()).toBe(0);
    await expect(service.handle("orchestrator.decide", params)).rejects.toMatchObject({ code: "STALE_BASE" });
  } else if (scenario === "lost_approved_response") {
    // Discard the committed response; recovery must inspect persisted state, never replay the decision.
    await service.handle("orchestrator.decide", params);
    await expect(service.handle("orchestrator.decide", params)).rejects.toMatchObject({ code: "STALE_BASE" });
  }
  if (scenario !== "lost_approved_response") await expect(service.handle("orchestrator.start", pinned(run))).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  const current = uow.read(tx => tx.orchestration.run(run.plan.id))!;
  expect(current.state).toBe(scenario === "denied" ? "cancelled" : scenario === "lost_approved_response" ? "approved" : "proposed");
  if (!["denied", "lost_approved_response"].includes(scenario)) expect(current).toEqual(run);
  expect(current.ledger).toMatchObject({ calls: 0, unknownCalls: 0, reservedTokens: 0, chargedTokens: 0, reservedCostMicroUsd: 0, chargedCostMicroUsd: 0 });
  expect(current.tasks.every(task => task.attempts === 0 && task.usage === null && task.state !== "running")).toBe(true);
  expect(runtime.getSession(session.id)).toEqual(session); expect(infer).not.toHaveBeenCalled();
  expect(port.handle.mock.calls.filter(([method]) => ["patch.edit", "patch.capture", "patch.execute"].includes(method))).toEqual([]);
  const approval = uow.read(tx => tx.orchestration.approval(run.plan.id, "plan"));
  if (scenario === "lost_approved_response") expect(approval).toMatchObject({ requestDigest: assessment.requestDigest, consumedAt: null });
  else expect(approval).toBeUndefined();
  const events = uow.read(tx => [...tx.events.backward(session.id)].map(event => event.payload));
  expect(events.filter(event => ["orchestrator.model_result", "workflow.model_result", "model.usage"].includes(event.kind))).toEqual([]);
  const changes = events.flatMap(event => event.kind === "orchestrator.changed" ? [event.change] : []);
  expect(changes.filter(change => change === "decision_plan_approved")).toHaveLength(scenario === "lost_approved_response" ? 1 : 0);
  expect(changes.filter(change => change === "decision_denied")).toHaveLength(scenario === "denied" ? 1 : 0);
  // The runtime deliberately holds an exclusive database lock; release its sole writer before forensic reads.
  await service.close(); await runtime.dispose(); uow.close();
  const db = new DatabaseSync(tmp.db, { readOnly: true });
  try { expect(Number(db.prepare("SELECT count(*) AS total FROM model_usage WHERE session_id=?").get(session.id)!["total"])).toBe(0); } finally { db.close(); }
});

it.each(["create", "start", "integrate"] as const)("rejects an invalid orchestrator.%s contract before crossing native/model/persistence layers", async operation => {
  const infer = vi.spyOn(runtime, "orchestratorInfer"), models = vi.spyOn(runtime, "orchestratorModels");
  const beforeEvents = uow.read(tx => [...tx.events.backward(session.id)]);
  const raw = operation === "create"
    ? { sessionId: session.id, instruction: "untrusted authority field", scope, tasks, policy, expectedModelDigests: ["0".repeat(64)], approve: true }
    : { sessionId: session.id, runId: "00000000-0000-4000-8000-000000000001", planDigest: "0".repeat(64), ...(operation === "integrate" ? { editsDigest: "0".repeat(64) } : {}), approved: true };
  await expect(service.handle(`orchestrator.${operation}`, raw)).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  expect(port.handle).not.toHaveBeenCalled(); expect(infer).not.toHaveBeenCalled(); expect(models).not.toHaveBeenCalled();
  expect(uow.read(tx => tx.orchestration.runs(session.id))).toEqual([]);
  expect(uow.read(tx => [...tx.events.backward(session.id)])).toEqual(beforeEvents);
  expect(runtime.getSession(session.id)).toEqual(session);
  await service.close(); await runtime.dispose(); uow.close();
  const db = new DatabaseSync(tmp.db, { readOnly: true });
  try { expect(Number(db.prepare("SELECT count(*) AS total FROM model_usage WHERE session_id=?").get(session.id)!["total"])).toBe(0); } finally { db.close(); }
});
