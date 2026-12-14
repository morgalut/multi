import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectEditRuntimeMethods, WorkflowRuntimeMethods, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { DomainError } from "../src/domain/errors.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { CodeService } from "../src/workflow/code-service.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";
const textHash = (v: string) => createHash("sha256").update(v).digest("hex");
const budget = { maxOutputTokens: 2048, maxContextBytes: 16384, timeoutMs: 5000, maxEdits: 4, maxRounds: 1 };
let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, workflow: CodeService, session: Session;
let review: { handle: ReturnType<typeof vi.fn<(method: string, input: unknown) => Promise<unknown>>> };
let files: Record<string, string | Error>;
const ids = seqIds(81), clock = fixedClock();
beforeEach(async () => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); service = new RuntimeService({ allowTestModels: true, uow, ids, clock });
  session = await service.handle("session.create", { workspaceId: "direct-edit-fixture", mode: "CODE", policy: "MANUAL" }) as Session;
  // Native PatchStore.base_content returns "" for a valid untracked path in an existing directory.
  files = { "src/a.ts": "export const greet = 1;\n", "src/new.ts": "" };
  review = { handle: vi.fn(async (method: string, input: unknown) => {
    const p = input as { path: string };
    if (method === "patch.prepare") return { state: "idle", transactionId: null, revisionId: null, observedStateDigest: "b".repeat(64) };
    if (method === "patch.workspace") return { snapshotDigest: "a".repeat(64), workspaceId: session.workspaceId, baseCommit: "c".repeat(40), strictExecution: true, reason: "fixture", identity: { target: "x86_64-unknown-linux-gnu", sha256: "d".repeat(64) } };
    if (method === "patch.base.content") { const v = files[p.path]; if (v instanceof Error) throw v; if (v === undefined) throw new DomainError("POLICY_DENIED", "outside fixture"); return { text: v }; }
    throw new Error(`Unexpected ${method}`);
  }) };
  workflow = new CodeService({ service, review, uow, ids, clock });
});
afterEach(async () => { await workflow.close(); await service.dispose(); uow.close(); tmp.cleanup(); });
const input = (overrides: object = {}) => ({ sessionId: session.id, expectedModelDigest: service.workflowModel(session.id).modelDigest, instruction: "Rename greet to welcome", scope: ["src/a.ts"], acceptance: ["Only src/a.ts changes"], budget, ...overrides });
const prepare = async (overrides: object = {}) => DirectEditRuntimeMethods["workflow.edit.prepare"].result.parse(await workflow.handle("workflow.edit.prepare", input(overrides)));
const mutations = () => review.handle.mock.calls.filter(([m]) => ["patch.edit", "patch.capture", "patch.execute", "patch.decide"].includes(String(m)));
const setMode = async (mode: string) => { session = await service.handle("session.setMode", { sessionId: session.id, mode, expectedPolicyVersion: session.policyVersion }) as Session; };

describe("workflow.edit.prepare (v14 deterministic user-authored plan)", () => {
  it('leaves no inference deadline timer behind for a user-authored plan',async()=>{
    vi.useFakeTimers();
    try{await prepare();expect(vi.getTimerCount()).toBe(0);}finally{vi.useRealTimers();}
  });
  it("prepares a proposed, pinned, one-round plan with zero model calls and zero scratch/original writes", async () => {
    const infer = vi.spyOn(service, "workflowInfer");
    const view = await prepare({ scope: ["src/a.ts", "src/new.ts"] });
    expect(infer).not.toHaveBeenCalled();
    expect(mutations()).toEqual([]);
    expect(view.state).toBe("proposed");
    expect(view.revision).toMatchObject({ instruction: "Rename greet to welcome", scope: ["src/a.ts", "src/new.ts"], acceptance: ["Only src/a.ts changes"], parentPlanId: null, parentRevisionId: null, feedback: [], budget: { maxRounds: 1 }, modelDigest: service.workflowModel(session.id).modelDigest, baseManifestHash: "a".repeat(64), revision: 1 });
    // An untracked path in an existing directory is in scope as an empty new file.
    expect(view.revision.contextFiles).toEqual([{ path: "src/a.ts", text: files["src/a.ts"], hash: textHash(files["src/a.ts"] as string) }, { path: "src/new.ts", text: "", hash: textHash("") }]);
    // Deterministic, user-authored plan text: no model provenance is manufactured.
    expect(view.revision.summary).toContain("User-authored direct edit");
    expect(view.revision.steps.join(" ")).toContain("Rename greet to welcome");
    const again = await prepare({ scope: ["src/a.ts", "src/new.ts"] });
    expect([again.revision.summary, again.revision.steps]).toEqual([view.revision.summary, view.revision.steps]);
    expect(infer).not.toHaveBeenCalled();
    const events = uow.read(tx => tx.events.replay(session.id, 0, 100)).map(e => e.payload);
    expect(events.filter(e => e.kind === "workflow.changed" && e.state === "proposed")).toHaveLength(2);
    expect(events.some(e => e.kind === "log" && /no inference.*no approval.*no scratch or original write/i.test(e.message))).toBe(true);
    expect(events.some(e => e.kind === "workflow.decision" || e.kind === "context.dispatch_prepared" || e.kind === "workflow.model_result")).toBe(false);
  });

  it("still requires exact plan approval before the existing task can start", async () => {
    const view = await prepare();
    await expect(workflow.handle("workflow.task.start", { sessionId: session.id, planRevisionId: view.revision.id, planDigest: view.planDigest })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    const assessed = WorkflowRuntimeMethods["workflow.plan.assess"].result.parse(await workflow.handle("workflow.plan.assess", { sessionId: session.id, planRevisionId: view.revision.id }));
    expect(assessed.view.planDigest).toBe(view.planDigest);
    expect(mutations()).toEqual([]);
  });

  it.each([
    ["duplicate paths", { scope: ["src/a.ts", "src/a.ts"] }, "INVALID_MESSAGE"],
    ["multi-round budget", { budget: { ...budget, maxRounds: 2 } }, "INVALID_MESSAGE"],
    ["parent linkage", { parentPlanId: null }, "INVALID_MESSAGE"],
    ["stale model", { expectedModelDigest: "f".repeat(64) }, "STALE_BASE"],
    ["context overflow", { budget: { ...budget, maxContextBytes: 1024 }, instruction: "x".repeat(1100) }, "BUDGET_EXCEEDED"],
    ["out-of-scope native refusal", { scope: ["secret/other.ts"] }, "POLICY_DENIED"],
  ])("refuses %s without a plan, model call or write", async (_name, overrides, code) => {
    const infer = vi.spyOn(service, "workflowInfer");
    await expect(workflow.handle("workflow.edit.prepare", input(overrides))).rejects.toMatchObject({ code });
    expect(uow.read(tx => tx.workflow.plans(session.id))).toEqual([]);
    expect(infer).not.toHaveBeenCalled(); expect(mutations()).toEqual([]);
  });

  it("propagates native source drift instead of treating it as an empty file", async () => {
    files["src/a.ts"] = new DomainError("STALE_BASE", "original workspace changed since snapshot capture");
    await expect(prepare()).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(uow.read(tx => tx.workflow.plans(session.id))).toEqual([]);
  });

  it.each(["PLAN", "REVIEWER"])("refuses %s mode before reading any source", async mode => {
    await setMode(mode); review.handle.mockClear();
    await expect(prepare()).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(review.handle).not.toHaveBeenCalled();
  });

  it("refuses a foreign or unknown session", async () => {
    await expect(workflow.handle("workflow.edit.prepare", input({ sessionId: "00000000-0000-4000-8000-0000000000ff" }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(review.handle).not.toHaveBeenCalled();
  });
});
