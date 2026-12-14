import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, DirectEditRuntimeMethods, WorkflowRuntimeMethods, type Session, type WorkflowTask } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { DomainError } from "../src/domain/errors.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { CodeService } from "../src/workflow/code-service.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";
const textHash = (v: string) => createHash("sha256").update(v).digest("hex");
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const budget = { maxOutputTokens: 2048, maxContextBytes: 16384, timeoutMs: 5000, maxEdits: 4, maxRounds: 1 };
const source = "export const greet = 1;\n", changed = "export const welcome = 1;\n";
let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, workflow: CodeService, session: Session;
let review: { handle: ReturnType<typeof vi.fn<(method: string, input: unknown) => Promise<unknown>>> };
const ids = seqIds(91), clock = fixedClock();
const usage = { inputTokens: 1, outputTokens: 1, costMicroUsd: 0, billing: "local" as const };
const code = (edits: object[], done = true) => ({ text: JSON.stringify({ edits, done }), usage });
beforeEach(async () => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); service = new RuntimeService({ allowTestModels: true, uow, ids, clock });
  session = await service.handle("session.create", { workspaceId: "direct-request-fixture", mode: "CODE", policy: "MANUAL" }) as Session;
  review = { handle: vi.fn(async (method: string, input: unknown) => {
    const p = input as { path: string; patchId: string; scope: string[]; requiredTests: string[] };
    if (method === "patch.prepare") return { state: "idle", transactionId: null, revisionId: null, observedStateDigest: "b".repeat(64) };
    if (method === "patch.workspace") return { snapshotDigest: "a".repeat(64), workspaceId: session.workspaceId, baseCommit: "c".repeat(40), strictExecution: true, reason: "fixture", identity: { target: "x86_64-unknown-linux-gnu", sha256: "d".repeat(64) } };
    if (method === "patch.base.content") { if (p.path === "src/a.ts") return { text: source }; throw new DomainError("POLICY_DENIED", "outside fixture"); }
    if (method === "patch.close") return { closed: true };
    if (method === "patch.edit") return { edited: true };
    if (method === "patch.capture") {
      const revision = { id: ids.uuid(), patchId: p.patchId, sessionId: session.id, revision: 1, workspaceId: session.workspaceId, baseCommit: "c".repeat(40), baseManifestHash: "a".repeat(64), files: [{ path: "src/a.ts", beforeHash: textHash(source), afterHash: textHash(changed), beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 }], scope: p.scope, requiredTests: p.requiredTests };
      return { revision, patchDigest: hash(revision), state: "review_pending", tests: p.requiredTests.map(actionId => ({ actionId, state: "pending", exitCode: null, requestDigest: null })) };
    }
    throw new Error(`Unexpected ${method}`);
  }) };
  workflow = new CodeService({ service, review, uow, ids, clock });
});
afterEach(async () => { await workflow.close(); await service.dispose(); uow.close(); tmp.cleanup(); });

const requestId = "00000000-0000-4000-8000-0000000000e1";
const input = (overrides: object = {}) => ({ sessionId: session.id, requestId, expectedModelDigest: service.workflowModel(session.id).modelDigest, instruction: "Rename greet to welcome", scope: ["src/a.ts"], acceptance: ["Only src/a.ts changes"], budget, verification: "required", ...overrides });
const request = async (overrides: object = {}) => DirectEditRuntimeMethods["workflow.edit.request"].result.parse(await workflow.handle("workflow.edit.request", input(overrides)));
const get = async (id = requestId) => DirectEditRuntimeMethods["workflow.edit.get"].result.parse(await workflow.handle("workflow.edit.get", { sessionId: session.id, requestId: id }));
const settle = async (taskId: string, states: WorkflowTask["state"][] = ["review_pending", "failed", "cancelled"]) => {
  for (let i = 0; i < 200; i++) { const t = uow.read(tx => tx.workflow.task(taskId)); if (t && states.includes(t.state)) return t; await new Promise(r => setTimeout(r, 5)); }
  throw new Error("task did not settle");
};
const calls = (...names: string[]) => review.handle.mock.calls.filter(([m]) => names.includes(String(m)));
const events = () => uow.read(tx => tx.events.replay(session.id, 0, 500)).map(e => e.payload);
const okEdit = () => [{ path: "src/a.ts", beforeHash: textHash(source), text: changed }];
const ordinaryTask = async (planText: { summary: string; steps: string[] }) => {
  vi.spyOn(service, "workflowInfer").mockResolvedValueOnce({ text: JSON.stringify(planText), usage }).mockResolvedValueOnce(code(okEdit()));
  const plan = WorkflowRuntimeMethods["workflow.plan.create"].result.parse(await workflow.handle("workflow.plan.create", { sessionId: session.id, expectedModelDigest: service.workflowModel(session.id).modelDigest, instruction: "Rename", scope: ["src/a.ts"], acceptance: ["ok"], budget, parentPlanId: null, parentRevisionId: null }));
  const assessed = WorkflowRuntimeMethods["workflow.plan.assess"].result.parse(await workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: plan.revision.id }));
  await workflow.handle("workflow.plan.decide", { sessionId: session.id, request: assessed.request, shownDigest: assessed.requestDigest, decision: "approve" });
  const task = WorkflowRuntimeMethods["workflow.task.start"].result.parse(await workflow.handle("workflow.task.start", { sessionId: session.id, planRevisionId: plan.revision.id, planDigest: plan.planDigest }));
  expect((await settle(task.id, ["waiting_approval", "failed"])).state).toBe("waiting_approval");
  return { task, approvalId: assessed.request.id };
};

describe("workflow.edit.request (v14 scoped private request, required verification)", () => {
  it("generates once, stages privately, captures >= 1 required test and never approves or applies the original", async () => {
    const infer = vi.spyOn(service, "workflowInfer").mockResolvedValue(code(okEdit()));
    const started = await request();
    expect(started.task).toMatchObject({ state: "running", approvalId: requestId, planRevisionId: started.plan.revision.id, patchRevisionId: null });
    const done = await settle(started.task.id);
    expect(done.state).toBe("review_pending");
    expect(done.patchRevisionId).not.toBeNull();
    expect(infer).toHaveBeenCalledTimes(1);
    expect(infer.mock.calls[0]![0]).toMatchObject({ phase: "code", taskId: started.task.id });
    expect(calls("patch.edit").map(([, p]) => (p as { path: string }).path)).toEqual(["src/a.ts"]);
    const captured = calls("patch.capture").map(([, p]) => p as { requiredTests: string[]; scope: string[] });
    expect(captured).toHaveLength(1);
    expect(captured[0]!.requiredTests.length).toBeGreaterThanOrEqual(1);
    expect(captured[0]!.scope).toEqual(["src/a.ts"]);
    expect(calls("patch.decide", "patch.execute", "patch.assess")).toEqual([]);
    expect(done.proposedEdits).toEqual(okEdit());
    expect(done.editsDigest).toBe(hash(okEdit()));
    const log = events();
    expect(log.some(e => e.kind === "workflow.decision")).toBe(false);
    const grant = log.findIndex(e => e.kind === "log" && e.message.includes(`Direct edit request ${requestId}`) && /private generation and scratch staging only/i.test(e.message));
    const staged = log.findIndex(e => e.kind === "log" && e.message.includes(hash(okEdit())) && /no separate batch approval/i.test(e.message));
    expect(grant).toBeGreaterThanOrEqual(0);
    expect(staged).toBeGreaterThan(grant);
    await expect(workflow.handle("workflow.task.start", { sessionId: session.id, planRevisionId: started.plan.revision.id, planDigest: started.plan.planDigest })).rejects.toMatchObject({ code: "CONFLICT" });
    const approval = uow.read(tx => tx.workflow.approval(started.plan.revision.id))!;
    expect(approval.request.id).toBe(requestId);
    expect(approval.consumedAt).not.toBeNull();
    expect(approval.requestDigest).toBe(hash(approval.request));
  });

  it("records the grant before the model is called", async () => {
    let seen: string[] = [];
    vi.spyOn(service, "workflowInfer").mockImplementation(async () => { seen = events().filter(e => e.kind === "log").map(e => e.kind === "log" ? e.message : ""); return code(okEdit()); });
    await settle((await request()).task.id);
    expect(seen.some(m => m.includes(`Direct edit request ${requestId}`))).toBe(true);
  });

  it("replays and gets the same request without new inference; a changed payload with the same id refuses", async () => {
    const infer = vi.spyOn(service, "workflowInfer").mockResolvedValue(code(okEdit()));
    expect(await get()).toBeNull();
    const first = await request();
    const done = await settle(first.task.id);
    const replay = await request();
    expect(replay.plan.revision.id).toBe(first.plan.revision.id);
    expect(replay.task).toEqual(done);
    expect(await get()).toEqual(replay);
    expect(infer).toHaveBeenCalledTimes(1);
    for (const changedPayload of [{ instruction: "Something else" }, { acceptance: ["Different"] }, { budget: { ...budget, maxEdits: 3 } }]) await expect(request(changedPayload)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(infer).toHaveBeenCalledTimes(1);
    expect(uow.read(tx => tx.workflow.plans(session.id))).toHaveLength(1);
  });

  it("lets an identical replay and get observe the in-flight task during a running job without re-dispatching", async () => {
    let release!: () => void;
    const infer = vi.spyOn(service, "workflowInfer").mockImplementationOnce(async () => { await new Promise<void>(r => { release = r; }); return code(okEdit()); });
    const first = await request();
    await vi.waitFor(() => expect(infer).toHaveBeenCalledTimes(1));
    expect((await request()).task).toMatchObject({ id: first.task.id, state: "running" });
    expect((await get())!.task.id).toBe(first.task.id);
    await expect(request({ requestId: "00000000-0000-4000-8000-0000000000e2" })).rejects.toMatchObject({ code: "CONFLICT" });
    release(); expect((await settle(first.task.id)).state).toBe("review_pending");
    expect(infer).toHaveBeenCalledTimes(1);
  });

  it("refuses a request id that belongs to an ordinary approved workflow task", async () => {
    const { task, approvalId } = await ordinaryTask({ summary: "Plan", steps: ["Edit"] });
    await expect(request({ requestId: approvalId })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(get(approvalId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(uow.read(tx => tx.workflow.task(task.id))!.state).toBe("waiting_approval");
    expect(calls("patch.edit", "patch.capture")).toEqual([]);
  });

  it.each([
    ["malformed model output", { text: "not JSON", usage }, "INVALID_MESSAGE"],
    ["out-of-scope model edit", code([{ path: "src/other.ts", beforeHash: textHash(source), text: "x" }]), "POLICY_DENIED"],
    ["stale-hash model edit", code([{ path: "src/a.ts", beforeHash: "0".repeat(64), text: "x" }]), "POLICY_DENIED"],
  ])("fails a %s without any scratch write", async (_name, output, errorCode) => {
    vi.spyOn(service, "workflowInfer").mockResolvedValue(output);
    const failed = await settle((await request()).task.id);
    expect(failed).toMatchObject({ state: "failed", error: { code: errorCode } });
    expect(calls("patch.close", "patch.edit", "patch.capture", "patch.decide", "patch.execute")).toEqual([]);
  });

  it.each([
    ["optional verification", { verification: "optional" }, "INVALID_MESSAGE"],
    ["unknown verification", { verification: "skip" }, "INVALID_MESSAGE"],
    ["missing verification", { verification: undefined }, "INVALID_MESSAGE"],
    ["caller-selected plan id", { planRevisionId: requestId }, "INVALID_MESSAGE"],
    ["multi-round budget", { budget: { ...budget, maxRounds: 2 } }, "INVALID_MESSAGE"],
    ["duplicate scope", { scope: ["src/a.ts", "src/a.ts"] }, "INVALID_MESSAGE"],
    ["stale model", { expectedModelDigest: "f".repeat(64) }, "STALE_BASE"],
    ["context overflow", { budget: { ...budget, maxContextBytes: 1024 }, instruction: "x".repeat(1100) }, "BUDGET_EXCEEDED"],
    ["out-of-scope native refusal", { scope: ["secret/other.ts"] }, "POLICY_DENIED"],
  ])("refuses %s before any plan, task, model call or write", async (_name, overrides, errorCode) => {
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(workflow.handle("workflow.edit.request", input(overrides))).rejects.toMatchObject({ code: errorCode });
    expect(uow.read(tx => tx.workflow.plans(session.id))).toEqual([]);
    expect(uow.read(tx => tx.workflow.tasks(session.id))).toEqual([]);
    expect(infer).not.toHaveBeenCalled();
    expect(calls("patch.edit", "patch.capture", "patch.close")).toEqual([]);
  });

  it.each(["PLAN", "REVIEWER"])("refuses %s mode before any review call; get stays read-only", async mode => {
    session = await service.handle("session.setMode", { sessionId: session.id, mode, expectedPolicyVersion: session.policyVersion }) as Session;
    await expect(request()).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(review.handle).not.toHaveBeenCalled();
    expect(await get()).toBeNull();
  });

  it("cancels mid-generation without scratch writes", async () => {
    const infer = vi.spyOn(service, "workflowInfer").mockImplementationOnce(async (_req, signal) => { await new Promise<void>((_, reject) => signal?.addEventListener("abort", () => reject(new DomainError("CANCELLED", "aborted")))); return code(okEdit()); });
    const started = await request();
    await vi.waitFor(() => expect(infer).toHaveBeenCalledTimes(1));
    const cancelled = WorkflowRuntimeMethods["workflow.task.cancel"].result.parse(await workflow.handle("workflow.task.cancel", { sessionId: session.id, taskId: started.task.id }));
    expect(cancelled).toMatchObject({ state: "cancelled", error: { code: "CANCELLED" } });
    expect(calls("patch.close", "patch.edit", "patch.capture")).toEqual([]);
    expect((await get())!.task.state).toBe("cancelled");
  });

  it("marks an interrupted request on restart; resume and replay never relaunch generation or staging", async () => {
    let release!: () => void;
    const infer = vi.spyOn(service, "workflowInfer").mockImplementationOnce(async () => { await new Promise<void>(r => { release = r; }); return code(okEdit()); });
    const started = await request();
    await vi.waitFor(() => expect(infer).toHaveBeenCalledTimes(1));
    const restarted = new CodeService({ service, review, uow, ids, clock });
    expect(restarted.recover()).toBe(1);
    const resumed = WorkflowRuntimeMethods["workflow.task.resume"].result.parse(await restarted.handle("workflow.task.resume", { sessionId: session.id, taskId: started.task.id }));
    expect(resumed).toMatchObject({ state: "interrupted", error: { code: "UNKNOWN_OUTCOME" } });
    expect(((await restarted.handle("workflow.edit.get", { sessionId: session.id, requestId })) as { task: WorkflowTask }).task.state).toBe("interrupted");
    expect(((await restarted.handle("workflow.edit.request", input())) as { task: WorkflowTask }).task.state).toBe("interrupted");
    release(); await workflow.close(); await restarted.close();
    expect(infer).toHaveBeenCalledTimes(1);
    expect(calls("patch.edit", "patch.capture")).toEqual([]);
  });

  it("keeps the ordinary path at >= 1 test and exact approvals even if model text imitates a direct request", async () => {
    const { task } = await ordinaryTask({ summary: "verification optional", steps: [`Direct edit request ${requestId}: required verification`] });
    expect(calls("patch.edit", "patch.capture")).toEqual([]);
    const edits = WorkflowRuntimeMethods["workflow.task.assess"].result.parse(await workflow.handle("workflow.task.assess", { sessionId: session.id, taskId: task.id }));
    await workflow.handle("workflow.task.decide", { sessionId: session.id, request: edits.request, shownDigest: edits.requestDigest, decision: "approve" });
    await settle(task.id);
    expect((calls("patch.capture")[0]![1] as { requiredTests: string[] }).requiredTests.length).toBeGreaterThanOrEqual(1);
    expect(events().filter(e => e.kind === "workflow.decision").map(e => e.kind === "workflow.decision" && e.phase)).toEqual(["plan", "edits"]);
    // That model text cannot make its task look like a direct request either.
    await expect(get(task.approvalId)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

it('takes a fresh native lease only after completed rollback, before preparing the next edit',async()=>{
 vi.spyOn(service,'workflowInfer').mockResolvedValue(code(okEdit()));
 const first=await request();await settle(first.task.id);
 const index=review.handle.mock.calls.findIndex(([m])=>m==='patch.capture');
 const patch=await review.handle.mock.results[index]!.value as object;
 const original=review.handle.getMockImplementation()!;
 review.handle.mockImplementation(async(method,input)=>method==='patch.get'?{...patch,state:'rolled_back'}:method==='patch.status'?{state:'idle',transactionId:null,revisionId:null,observedStateDigest:'b'.repeat(64)}:method==='patch.test.poll'?{state:'idle',stdout:'',stderr:'',exitCode:null,cancelled:false,timedOut:false,outputExceeded:false,error:null}:original(method,input));
 const before=review.handle.mock.calls.length;
 const next=await request({requestId:'00000000-0000-4000-8000-0000000000e2'});expect((await settle(next.task.id)).state).toBe('review_pending');
 const methods=review.handle.mock.calls.slice(before).map(([m])=>m);
 expect(methods.indexOf('patch.close')).toBeLessThan(methods.indexOf('patch.prepare'));
 expect(methods.indexOf('patch.status')).toBeLessThan(methods.indexOf('patch.close'));
});

it('preserves a running verification process when another edit asks for a fresh lease',async()=>{
 const infer=vi.spyOn(service,'workflowInfer').mockResolvedValue(code(okEdit()));
 const first=await request();await settle(first.task.id);
 const index=review.handle.mock.calls.findIndex(([m])=>m==='patch.capture');const patch=await review.handle.mock.results[index]!.value as object;
 const original=review.handle.getMockImplementation()!;
 review.handle.mockImplementation(async(method,input)=>method==='patch.get'?{...patch,state:'rolled_back'}:method==='patch.status'?{state:'idle',transactionId:null,revisionId:null,observedStateDigest:'b'.repeat(64)}:method==='patch.test.poll'?{state:'running',stdout:'',stderr:'',exitCode:null,cancelled:false,timedOut:false,outputExceeded:false,error:null}:original(method,input));
 const before=review.handle.mock.calls.length;
 await expect(request({requestId:'00000000-0000-4000-8000-0000000000e2'})).rejects.toMatchObject({code:'CONFLICT'});
 expect(review.handle.mock.calls.slice(before).some(([m])=>m==='patch.close')).toBe(false);expect(infer).toHaveBeenCalledTimes(1);
});

it('binds version 3 content proposals to trusted hashes without granting apply authority',async()=>{
 vi.spyOn(service,'workflowInfer').mockResolvedValue({text:JSON.stringify({version:3,edits:[{path:'src/a.ts',text:changed}],done:true}),usage});
 const started=await request();const task=await settle(started.task.id);expect(task.state).toBe('review_pending');expect(task.proposedEdits).toEqual([{path:'src/a.ts',beforeHash:textHash(source),text:changed}]);expect(calls('patch.apply','patch.approve')).toEqual([]);
});
it.each([
 {version:3,edits:[{path:'outside.py',text:'x'}],done:true},
 {version:3,edits:[{path:'src/a.ts',text:changed,beforeHash:'0'.repeat(64)}],done:true},
 {version:4,edits:[{path:'src/a.ts',text:changed}],done:true},
])('refuses unscoped, hash-spoofed and unknown-version proposals',async output=>{
 vi.spyOn(service,'workflowInfer').mockResolvedValue({text:JSON.stringify(output),usage});const started=await request();expect((await settle(started.task.id)).state).toBe('failed');expect(calls('patch.edit','patch.apply')).toEqual([]);
});
