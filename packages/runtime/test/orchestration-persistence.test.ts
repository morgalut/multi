import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { canonicalJson, OrchestratorRun, type OrchestratorApprovalRecord } from "@agent-studio/contracts";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { createSession } from "../src/domain/session.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const time = "2026-12-10T00:00:00.000Z";
let tmp: TempDir, uow: SqliteUnitOfWork, run: OrchestratorRun;
beforeEach(() => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids: seqIds(92), clock: fixedClock() });
  uow.write(tx => tx.sessions.insert(createSession({ id: id(1), workspaceId: "workspace", mode: "ORCHESTRATOR", policy: "AUTO", createdAt: time }).session));
  const text = "export const value = 1;\n", target = { model: { connectionId: "fa4e0000-0000-4000-8000-000000000001", modelId: "fake-echo-1", providerKind: "fake", capabilityVersion: "d".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null }, modelDigest: "e".repeat(64), pricing: null, resourceKey: "fake", contextTokens: null, maxOutputTokens: null };
  const plan = { id: id(2), sessionId: id(1), workspaceId: "workspace", baseCommit: "a".repeat(40), baseManifestHash: "b".repeat(64), mode: "ORCHESTRATOR", executionPolicy: "AUTO", policyVersion: 0, instruction: "review scoped source", scope: ["src/value.ts"], files: [{ path: "src/value.ts", text, hash: createHash("sha256").update(text).digest("hex") }], tasks: [{ id: "reader", role: "reader", dependsOn: [], readPaths: ["src/value.ts"], writePaths: [], instruction: "review", priority: 0, models: [target], maxOutputTokens: 256, maxContextBytes: 4096 }], policy: { maxConcurrency: 2, maxPerProvider: 2, maxPerResource: 2, maxCalls: 8, maxTokens: 100000, maxCostMicroUsd: 1000, unknownCost: "reserve", unknownCostReserveMicroUsd: 10, timeoutMs: 5000, maxAttempts: 1, dataPolicy: "local_only" }, createdAt: time };
  run = OrchestratorRun.parse({ plan, planDigest: hash(plan), patchId: id(3), state: "proposed", tasks: [], ledger: { reservedTokens: 0, chargedTokens: 0, reservedCostMicroUsd: 0, chargedCostMicroUsd: 0, calls: 0, unknownCalls: 0 }, edits: [], editsDigest: null, patchRevisionId: null, reviewerReviewId: null, error: null, startedAt: null, finishedAt: null });
});
afterEach(() => { uow.close(); tmp.cleanup(); });
function approval(): OrchestratorApprovalRecord {
  const request = { id: id(4), sessionId: run.plan.sessionId, workspaceId: run.plan.workspaceId, runId: run.plan.id, planDigest: run.planDigest, editsDigest: null, phase: "plan" as const, mode: "ORCHESTRATOR" as const, policyVersion: 0, expiresAt: Date.now() + 10000 };
  return { request, requestDigest: hash(request), approvedAt: time, consumedAt: null };
}
it("requires transactions, immutable source/model/base identity and matching hashes", () => {
  expect(() => uow.read(tx => tx.orchestration.saveRun(run))).toThrow();
  uow.write(tx => tx.orchestration.saveRun(run));
  expect(uow.read(tx => tx.orchestration.run(run.plan.id))).toEqual(run);
  expect(() => uow.write(tx => tx.orchestration.saveRun({ ...run, patchId: id(7) }))).toThrow();
  expect(() => uow.write(tx => tx.orchestration.saveRun({ ...run, plan: { ...run.plan, instruction: "changed" } }))).toThrow();
});
it("retains one-time exact approval identity and consumption through restart", () => {
  uow.write(tx => tx.orchestration.saveRun(run));
  const record = approval(); uow.write(tx => tx.orchestration.saveApproval(record));
  const consumed = { ...record, consumedAt: time }; uow.write(tx => tx.orchestration.saveApproval(consumed));
  expect(() => uow.write(tx => tx.orchestration.saveApproval(record))).toThrow();
  expect(() => uow.write(tx => tx.orchestration.saveApproval({ ...record, requestDigest: "0".repeat(64) }))).toThrow();
  uow.close(); uow = SqliteUnitOfWork.open(tmp.db, { ids: seqIds(93), clock: fixedClock() });
  expect(uow.read(tx => tx.orchestration.approval(run.plan.id, "plan"))).toEqual(consumed);
});
it("commits events with run state atomically and refuses valid-JSON identity corruption", () => {
  expect(() => uow.write(tx => { tx.orchestration.saveRun(run); throw Error("rollback"); })).toThrow("rollback");
  expect(uow.read(tx => tx.orchestration.runs(run.plan.sessionId))).toEqual([]);
  uow.write(tx => tx.orchestration.saveRun(run)); uow.close();
  const db = new DatabaseSync(tmp.db); db.prepare("UPDATE orchestration_runs SET run_json=? WHERE id=?").run(canonicalJson({ ...run, patchId: id(8) }), run.plan.id); db.close();
  uow = SqliteUnitOfWork.open(tmp.db, { ids: seqIds(94), clock: fixedClock() });
  expect(() => uow.read(tx => tx.orchestration.run(run.plan.id))).toThrow();
});
