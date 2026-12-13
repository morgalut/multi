import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReviewerRuntimeMethods, type ReviewerRecord, type ReviewerScope, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { ReviewerService } from "../src/review/reviewer-service.js";
import { CodeService } from "../src/workflow/code-service.js";
import { analyzeReviewFiles } from "../src/review/analyzers/static.js";
import { reviewerTextHash } from "../src/review/provenance.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

const vulnerable = readFileSync(fileURLToPath(new URL("../../../fixtures/reviews/r004-duplicate-validation/vulnerable.ts", import.meta.url)), "utf8");
const fixed = readFileSync(fileURLToPath(new URL("../../../fixtures/reviews/r004-duplicate-validation/fixed.ts", import.meta.url)), "utf8");
const scope: ReviewerScope = { kind: "files", paths: ["src/validation.ts"], selection: null, patchRevisionId: null };
const budget = { maxContextBytes: 32768, maxOutputTokens: 2048, timeoutMs: 5000 };
let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, workflow: CodeService, reviewer: ReviewerService, session: Session, source: string;
let review: { handle: ReturnType<typeof vi.fn<(method: string, input: unknown) => Promise<unknown>>> };
const ids = seqIds(85), clock = fixedClock();
beforeEach(async () => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); service = new RuntimeService({allowTestModels:true, uow, ids, clock });
  session = await service.handle("session.create", { workspaceId: "reviewer-fixture", mode: "REVIEWER", policy: "AUTO" }) as Session;
  source = vulnerable;
  review = { handle: vi.fn(async method => {
    if (method === "patch.workspace") return { baseCommit: "c".repeat(40), snapshotDigest: "a".repeat(64), workspaceId: session.workspaceId, strictExecution: true, reason: "fixture", identity: { target: "x86_64-unknown-linux-gnu", sha256: "d".repeat(64) } };
    if (method === "patch.base.content") return { text: source };
    if (method === "patch.prepare") return { state: "idle", transactionId: null, revisionId: null, observedStateDigest: "b".repeat(64) };
    throw new Error(`Unexpected review port ${method}`);
  }) };
  workflow = new CodeService({ service, review, uow, ids, clock });
  reviewer = new ReviewerService({ service, review, workflow, uow, ids, clock });
});
afterEach(async () => { await reviewer.close(); await workflow.close(); await service.dispose(); uow.close(); tmp.cleanup(); });
const create = async (overrides: object = {}) => ReviewerRuntimeMethods["reviewer.start"].result.parse(await reviewer.handle("reviewer.start", { sessionId: session.id, expectedModelDigest: service.workflowModel(session.id).modelDigest, scope, includeModel: false, budget, parentReviewId: null, ...overrides }));
async function settled(id: string) {
  const deadline = Date.now() + 3000;
  while (true) { const value = ReviewerRuntimeMethods["reviewer.get"].result.parse(await reviewer.handle("reviewer.get", { sessionId: session.id, reviewId: id })); if (value.state !== "running") return value; if (Date.now() > deadline) throw Error("review timeout"); await new Promise(resolve => setTimeout(resolve, 5)); }
}
const findings = (record: ReviewerRecord) => uow.read(tx => tx.reviewer.findings(record.id));
const disposeFinding = (findingId: string, fingerprint: string, disposition: "accepted" | "rejected" | "disputed" | "resolved", reason: string, resolutionReviewId: string | null = null) => reviewer.handle("reviewer.disposition", { sessionId: session.id, findingId, expectedFingerprint: fingerprint, disposition, reason, resolutionReviewId });
const mutatingCalls = () => review.handle.mock.calls.filter(([method]) => !["patch.workspace", "patch.base.content", "patch.get", "patch.content"].includes(method));

describe("standalone read-only reviewer", () => {
  it.each(["MANUAL", "AUTO"] as const)("%s REVIEWER captures supported provenance without source/scratch/command mutation", async policy => {
    session = { ...session, policy }; uow.write(tx => tx.sessions.update(session));
    const record = await settled((await create()).id);
    expect(record.state).toBe("completed"); expect(findings(record)).toHaveLength(1);
    expect(findings(record)[0]).toMatchObject({ category: "duplicated_validation", source: "deterministic", verification: "supported", introduced: "unknown", lifecycle: "open" });
    expect(mutatingCalls()).toEqual([]);
    expect(await reviewer.handle("reviewer.memoryPolicy", { sessionId: session.id })).toMatchObject({ automaticPromotion: false, promotionSupported: false });
  });
  it("pins queued model identity before reading any context", async () => {
    await expect(create({ expectedModelDigest: "0".repeat(64) })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(review.handle).not.toHaveBeenCalled();
  });
  it("optional fake review inference shares the real gateway and preserves review/model provenance", async () => {
    const record = await settled((await create({ includeModel: true })).id);
    expect(record.state).toBe("completed"); expect(record.usage?.billing).toBe("local");
    const event = uow.read(tx => tx.events.replay(session.id, 0, 100)).map(e => e.payload).find(p => p.kind === "reviewer.model_result");
    expect(event).toMatchObject({ reviewId: record.id, model: record.model });
    expect(findings(record).every(f => f.source === "deterministic" && f.verification === "supported")).toBe(true);
    expect(mutatingCalls()).toEqual([]);
  });
  it("rejects a model change during context reads before inference", async () => {
    const actual = service.workflowModel.bind(service); let changed = false;
    vi.spyOn(service, "workflowModel").mockImplementation(id => ({ ...actual(id), ...(changed ? { modelDigest: "0".repeat(64) } : {}) }));
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, input) => { const result = await original(method, input); if (method === "patch.base.content") changed = true; return result; });
    const infer = vi.spyOn(service, "reviewInfer");
    await expect(create({ includeModel: true })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(infer).not.toHaveBeenCalled();
  });
  it("retains only selected source bytes and never gives model the omitted markers", async () => {
    source = "UNSELECTED_SECRET_TOP\nexport function selected() { return true; }\nUNSELECTED_SECRET_BOTTOM\n";
    const infer = vi.spyOn(service, "reviewInfer").mockResolvedValue({ text: '{"findings":[]}', usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } });
    const record = await settled((await create({ includeModel: true, scope: { kind: "selection", paths: scope.paths, patchRevisionId: null, selection: { path: scope.paths[0], startLine: 1, endLine: 1 } } })).id);
    expect(record.state).toBe("completed"); expect(record.files[0]?.startLineOffset).toBe(1);
    expect(record.files[0]?.hash).toBe(reviewerTextHash(source));
    expect(JSON.stringify(record)).not.toContain("UNSELECTED_SECRET");
    expect(JSON.stringify(infer.mock.calls)).not.toContain("UNSELECTED_SECRET");
    expect(infer.mock.calls[0]?.[0].packet).toMatchObject({ files: [{ text: "export function selected() { return true; }", startLineOffset: 1 }] });
  });
  it("cannot let a model forge reproduced support or replace a deterministic claim through dedup", async () => {
    const candidate = analyzeReviewFiles([{ path: scope.paths[0]!, side: "base", text: source, hash: reviewerTextHash(source) }])[0]!;
    const forged = { ...candidate, title: "Unsupported model proof", severity: "P0", source: "deterministic", verification: "reproduced" };
    const distinct = { ...forged, rootCause: "A distinct unsupported semantic claim at the same citation" };
    vi.spyOn(service, "reviewInfer").mockResolvedValue({ text: JSON.stringify({ findings: [forged, distinct] }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } });
    const record = await settled((await create({ includeModel: true })).id); expect(record.state).toBe("completed");
    expect(findings(record)).toHaveLength(2);
    expect(findings(record).find(f => f.source === "deterministic")).toMatchObject({ title: candidate.title, severity: candidate.severity, rootCause: candidate.rootCause, verification: "supported" });
    expect(findings(record).find(f => f.source === "model")).toMatchObject({ title: "Unsupported model proof", verification: "unverified", introduced: "unknown" });
    expect(findings(record).some(f => f.verification === "reproduced")).toBe(false);
  });
  it("rejects fabricated citation bytes instead of persisting claimed proof", async () => {
    const candidate = analyzeReviewFiles([{ path: scope.paths[0]!, side: "base", text: source, hash: reviewerTextHash(source) }])[0]!;
    vi.spyOn(service, "reviewInfer").mockResolvedValue({ text: JSON.stringify({ findings: [{ ...candidate, citation: { ...candidate.citation, excerpt: "fabricated" } }] }), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } });
    const record = await settled((await create({ includeModel: true })).id);
    expect(record.state).toBe("failed"); expect(record.error?.code).toBe("STALE_BASE"); expect(findings(record)).toEqual([]); expect(mutatingCalls()).toEqual([]);
  });
  it("retains each human disposition reason and rejects changed source before acceptance", async () => {
    const record = await settled((await create()).id), finding = findings(record)[0]!;
    await disposeFinding(finding.id, finding.fingerprint, "accepted", "First human assessment");
    await disposeFinding(finding.id, finding.fingerprint, "rejected", "Distinct contracts need no refactor");
    const history = uow.read(tx => tx.events.replay(session.id, 0, 100)).map(e => e.payload).filter(p => p.kind === "reviewer.disposition");
    expect(history.map(p => p.reason)).toEqual(["First human assessment", "Distinct contracts need no refactor"]);
    source = fixed;
    await expect(disposeFinding(finding.id, finding.fingerprint, "accepted", "Stale retry")).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(uow.read(tx => tx.reviewer.finding(finding.id))?.dispositionReason).toBe("Distinct contracts need no refactor");
  });
  it("re-review absence annotates evidence and requires explicit human resolution", async () => {
    const first = await settled((await create()).id), finding = findings(first)[0]!;
    await disposeFinding(finding.id, finding.fingerprint, "accepted", "Characterized shared ownership"); source = fixed;
    const next = await settled((await create({ parentReviewId: first.id })).id); expect(next.state).toBe("completed"); expect(findings(next)).toEqual([]);
    expect(uow.read(tx => tx.reviewer.finding(finding.id))).toMatchObject({ lifecycle: "accepted", evidenceState: "not_observed" });
    await expect(disposeFinding(finding.id, finding.fingerprint, "resolved", "No evidence ID supplied")).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(await disposeFinding(finding.id, finding.fingerprint, "resolved", "Human confirmed preserved behavior", next.id)).toMatchObject({ lifecycle: "resolved", resolutionReviewId: next.id });
  });
  it("re-review retains rejected reasons and reopens a resolved issue if it reappears", async () => {
    const initial = await settled((await create()).id), original = findings(initial)[0]!;
    await disposeFinding(original.id, original.fingerprint, "rejected", "Independent contracts intentionally kept");
    const rejectedReview = await settled((await create({ parentReviewId: initial.id })).id);
    expect(findings(rejectedReview)[0]).toMatchObject({ lifecycle: "rejected", supersedes: original.id, dispositionReason: "Independent contracts intentionally kept" });
    const retained = findings(rejectedReview)[0]!;
    await disposeFinding(retained.id, retained.fingerprint, "accepted", "New characterization confirms shared ownership"); source = fixed;
    const corrected = await settled((await create({ parentReviewId: rejectedReview.id })).id);
    await disposeFinding(retained.id, retained.fingerprint, "resolved", "Human verified correction", corrected.id);
    source = vulnerable;
    const returned = await settled((await create({ parentReviewId: rejectedReview.id })).id);
    expect(findings(returned)[0]).toMatchObject({ lifecycle: "reopened", supersedes: retained.id });
  });
  it("a partial later selection cannot falsely claim whole-scope re-review coverage", async () => {
    const initial = await settled((await create()).id), infer = vi.spyOn(service, "reviewInfer");
    await expect(create({ parentReviewId: initial.id, scope: { ...scope, kind: "selection", selection: { path: scope.paths[0], startLine: 1, endLine: 1 } } })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(infer).not.toHaveBeenCalled();
  });
  it("cancellation ignores a delayed model result and never persists unsupported findings", async () => {
    let release!: () => void;
    vi.spyOn(service, "reviewInfer").mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve; }); return { text: '{"findings":[]}', usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: null, billing: "local" } }; });
    const record = await create({ includeModel: true }); await new Promise(resolve => setTimeout(resolve, 0));
    expect(await reviewer.handle("reviewer.cancel", { sessionId: session.id, reviewId: record.id })).toMatchObject({ state: "cancelled" });
    release(); await reviewer.close();
    expect(uow.read(tx => tx.reviewer.review(record.id))?.state).toBe("cancelled"); expect(findings(record)).toEqual([]); expect(mutatingCalls()).toEqual([]);
  });
  it("restart marks running review interrupted without replaying inference or read ports", async () => {
    const completed = await settled((await create()).id);
    const running = { ...completed, id: ids.uuid(), state: "running" as const, finishedAt: null, usage: null, error: null };
    uow.write(tx => tx.reviewer.saveReview(running));
    const reads = review.handle.mock.calls.length, infer = vi.spyOn(service, "reviewInfer");
    expect(reviewer.recover()).toBe(1); expect(reviewer.recover()).toBe(0);
    expect(uow.read(tx => tx.reviewer.review(running.id))).toMatchObject({ state: "interrupted" });
    expect(review.handle.mock.calls).toHaveLength(reads); expect(infer).not.toHaveBeenCalled();
  });
  it("accepted selected finding hands only its cited file to PLAN without code/apply authority", async () => {
    const record = await settled((await create()).id), finding = findings(record)[0]!;
    await disposeFinding(finding.id, finding.fingerprint, "accepted", "Characterization supports correction");
    await expect(reviewer.handle("reviewer.handoff", { sessionId: session.id, findingId: finding.id, expectedFingerprint: finding.fingerprint, expectedModelDigest: record.modelDigest })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    session = await service.handle("session.setMode", { sessionId: session.id, mode: "PLAN", expectedPolicyVersion: session.policyVersion }) as Session;
    const plan = ReviewerRuntimeMethods["reviewer.handoff"].result.parse(await reviewer.handle("reviewer.handoff", { sessionId: session.id, findingId: finding.id, expectedFingerprint: finding.fingerprint, expectedModelDigest: record.modelDigest }));
    expect(plan.revision.scope).toEqual([finding.citation.path]); expect(plan.revision.instruction).toContain("[reviewer-rule:duplicated_validation]");
    expect(uow.read(tx => tx.reviewer.finding(finding.id))).toMatchObject({ lifecycle: "fixing", correctionPlanId: plan.revision.id });
    await expect(reviewer.handle("reviewer.handoff", { sessionId: session.id, findingId: finding.id, expectedFingerprint: finding.fingerprint, expectedModelDigest: record.modelDigest })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(review.handle.mock.calls.some(([method]) => ["patch.edit", "patch.capture", "patch.execute", "patch.test.start"].includes(method))).toBe(false);
  });
  it("classifies introduced versus pre-existing only from old/new deterministic observations", async () => {
    const original = review.handle.getMockImplementation()!; let oldText = vulnerable;
    review.handle.mockImplementation(async (method, input) => {
      if (method === "patch.get") return { revision: { baseCommit: "c".repeat(40), baseManifestHash: "a".repeat(64), files: [{ path: scope.paths[0] }] } };
      if (method === "patch.content") return { text: (input as { side: string }).side === "old" ? oldText : vulnerable };
      return original(method, input);
    });
    const patchScope = { ...scope, kind: "patch", patchRevisionId: ids.uuid() };
    const first = await settled((await create({ scope: patchScope })).id); expect(findings(first)[0]?.introduced).toBe("pre_existing");
    oldText = fixed;
    const next = await settled((await create({ scope: patchScope })).id); expect(findings(next)[0]?.introduced).toBe("introduced");
  });
  it("does not label a renamed existing static root as newly introduced", async () => {
    const original = review.handle.getMockImplementation()!;
    review.handle.mockImplementation(async (method, input) => {
      if (method === "patch.get") return { revision: { baseCommit: "c".repeat(40), baseManifestHash: "a".repeat(64), files: [{ path: scope.paths[0] }] } };
      if (method === "patch.content") return { text: (input as { side: string }).side === "old" ? vulnerable : vulnerable.replace("isSecondaryName", "isAlternateName") };
      return original(method, input);
    });
    const record = await settled((await create({ scope: { ...scope, kind: "patch", patchRevisionId: ids.uuid() } })).id);
    expect(record.state).toBe("completed"); expect(findings(record)).toHaveLength(1);
    expect(findings(record)[0]).toMatchObject({ symbol: "isAlternateName", introduced: "unknown" });
  });
});
