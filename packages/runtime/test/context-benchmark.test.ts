/** Authored held-out path relevance only; no inference, credentials or model-quality claim. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Session, ContextSnapshot } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { contextHash, snapshotIdentity, createEvidence, packContext } from "../src/context/engine.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
it("measures unchanged-source baseline versus scoped retrieval on calibration and held-out tasks", async () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/context/${name}.json`, import.meta.url), "utf8"));
  const files = (read("corpus").files as { path: string; text: string }[]).map(f => ({ ...f, hash: createHash("sha256").update(f.text).digest("hex") }));
  const tmp = tempDir(), ids = seqIds(120), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }), runtime = new RuntimeService({allowTestModels:true, uow, ids, clock });
  try {
    const session = await runtime.handle("session.create", { workspaceId: "benchmark", mode: "PLAN", policy: "MANUAL" }) as Session;
    const snapshot: ContextSnapshot = { id: ids.uuid(), sessionId: session.id, workspaceId: session.workspaceId, mode: session.mode, policy: session.policy, policyVersion: 0, ...runtime.workflowModel(session.id), baseCommit: "a".repeat(40), baseManifestHash: "b".repeat(64), scope: files.map(f => f.path), files: files.map(f => ({ path: f.path, hash: f.hash })), snapshotDigest: "0".repeat(64), engineVersion: "scoped-fts5-ts6.0.3-v1", createdAt: clock.nowIso() };
    snapshot.snapshotDigest = contextHash(snapshotIdentity(snapshot)); const evidence = createEvidence(snapshot, files);
    uow.write(tx => tx.context.save(snapshot, files, evidence));
    const measurements = ["calibration", "heldout"].map(split => {
      const tasks = read(split).tasks as { query: string; expected: string[] }[];
      const results = tasks.map(task => {
        const start = performance.now(), hits = uow.read(tx => tx.context.search(session.id, snapshot.id, task.query, 16));
        const required = [{ id: "instruction", kind: "instruction" as const, text: "Locate relevant implementation; retain this mandatory instruction whole." }];
        const budget = { maxContextTokens: 32768, reservedOutputTokens: 4096, reservedSystemTokens: 2048, maxBytes: 6000, maxItems: 2 };
        const pack = packContext({ snapshot, query: task.query, required, mandatory: [], optional: hits, budget, modelContextTokens: null });
        const elapsedMs = performance.now() - start;
        expect(packContext({ snapshot, query: task.query, required, mandatory: [], optional: [...hits].reverse(), budget, modelContextTokens: null })).toEqual(pack);
        const paths = [...new Set(pack.payload.evidence.map(e => e.path))], baselineBytes = Buffer.byteLength(JSON.stringify({ query: task.query, required, evidence: evidence.filter(e => e.kind === "file") }));
        const recall = task.expected.filter(path => paths.includes(path)).length / task.expected.length;
        expect(recall).toBe(1); expect(pack.inputBytes).toBeLessThan(baselineBytes);
        return { query: task.query, expected: task.expected, selected: paths, recall, precision: paths.filter(p => task.expected.includes(p)).length / paths.length, baselineBytes, packedBytes: pack.inputBytes, elapsedMs };
      });
      return { split, taskCount: results.length, meanRecall: results.reduce((n, r) => n + r.recall, 0) / results.length, meanPrecision: results.reduce((n, r) => n + r.precision, 0) / results.length, baselineBytes: results.reduce((n, r) => n + r.baselineBytes, 0), packedBytes: results.reduce((n, r) => n + r.packedBytes, 0), results };
    });
    writeFileSync("/tmp/agentstudio-stage09-retrieval.json", JSON.stringify({ profile: "authored source/path relevance; no model inference; fixed budget; elapsed times are single-run observations", measurements }, null, 2));
  } finally { await runtime.dispose(); uow.close(); tmp.cleanup(); }
});
