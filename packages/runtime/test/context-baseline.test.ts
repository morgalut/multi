import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Session, OrchestratorRun } from "@agent-studio/contracts";
import { ScopedReadCache } from "../src/context/read-cache.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { OrchestratorService } from "../src/workflow/orchestration/service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";

it.each([false, true])("measures scoped orchestration reads with cache=%s", async cached => {
  const corpus = JSON.parse(readFileSync(new URL("../../../fixtures/context/corpus.json", import.meta.url), "utf8")) as { files: { path: string; text: string }[] };
  const tmp = tempDir(), ids = seqIds(109), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock });
  const runtime = new RuntimeService({allowTestModels:true, uow, ids, clock }); let reads = 0, workspaceChecks = 0;
  const session = await runtime.handle("session.create", { workspaceId: "context-baseline", mode: "ORCHESTRATOR", policy: "AUTO" }) as Session;
  const handle = async (method: string, raw: unknown) => {
    if (method === "patch.prepare" || method === "patch.close") return {};
    if (method === "patch.workspace") { workspaceChecks++; return { strictExecution: true, baseCommit: "a".repeat(40), snapshotDigest: "b".repeat(64) }; }
    if (method === "patch.base.content") { reads++; return { text: corpus.files.find(f => f.path === (raw as { path: string }).path)!.text }; }
    throw Error(method);
  };
  const service = new OrchestratorService({ service: runtime, uow, ids, clock, ...(cached ? { reads: new ScopedReadCache() } : {}), review: { handle, withExclusive: async work => work(handle) } });
  try {
    const models = ["fake-orchestrator-a", "fake-orchestrator-judge"].map(modelId => ({ connectionId: "fa4e0000-0000-4000-8000-000000000001", modelId }));
    const targets = await runtime.orchestratorModels(session.id, models), scope = corpus.files.map(f => f.path);
    const task = { priority: 0, maxOutputTokens: 1024, maxContextBytes: 16384 };
    const run = await service.handle("orchestrator.create", { sessionId: session.id, instruction: "authored baseline", scope, expectedModelDigests: targets.map(t => t.modelDigest), tasks: [{ ...task, id: "writer", role: "writer", dependsOn: [], readPaths: [scope[0]], writePaths: [scope[0]], instruction: "inspect auth", models: [models[0]] }, { ...task, id: "judge", role: "judge", dependsOn: ["writer"], readPaths: scope, writePaths: [], instruction: "review", models: [models[1]] }], policy: { maxConcurrency: 2, maxPerProvider: 2, maxPerResource: 2, maxCalls: 6, maxTokens: 100000, maxCostMicroUsd: 1000, unknownCost: "reserve", unknownCostReserveMicroUsd: 100, timeoutMs: 5000, maxAttempts: 1, dataPolicy: "local_only" } }) as OrchestratorRun;
    for (let n = 0; n < 3; n++) await service.handle("orchestrator.assess", { sessionId: session.id, runId: run.plan.id, phase: "plan" });
    expect({ reads, workspaceChecks }).toEqual({ reads: cached ? 8 : 32, workspaceChecks: 4 });
    const measurement = { capturedFilesDigest: createHash("sha256").update(JSON.stringify(run.plan.files)).digest("hex"), profile: "authored eight-file orchestration capture plus three assessments; no inference", sourceReads: reads, workspaceChecks, sourceBytesPerCapture: corpus.files.reduce((n, f) => n + Buffer.byteLength(f.text), 0) };
    if (cached) expect(measurement.capturedFilesDigest).toBe(JSON.parse(readFileSync("/tmp/agentstudio-stage09-baseline.json", "utf8")).capturedFilesDigest);
    writeFileSync(cached ? "/tmp/agentstudio-stage09-cached.json" : "/tmp/agentstudio-stage09-baseline.json", JSON.stringify(measurement, null, 2));
    console.log(JSON.stringify(measurement));
  } finally { await service.close(); await runtime.dispose(); uow.close(); tmp.cleanup(); }
});
