import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Session } from "@agent-studio/contracts";
import { createHash } from "node:crypto";
import { RuntimeService } from "../src/application/runtime-service.js";
import { BUILTIN_FAKE_CONNECTION, BUILTIN_FAKE_CONNECTION_ID } from "../src/models/adapters/fake.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, session: Session;
const ids = seqIds(108), clock = fixedClock();
beforeEach(async () => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }); service = new RuntimeService({allowTestModels:true, uow, ids, clock });
  session = await service.handle("session.create", { workspaceId: "orchestration-model-test", mode: "ORCHESTRATOR", policy: "AUTO" }) as Session;
});
afterEach(async () => { await service.dispose(); uow.close(); tmp.cleanup(); });
const refs = ["fake-orchestrator-a", "fake-orchestrator-b"].map(modelId => ({ connectionId: BUILTIN_FAKE_CONNECTION_ID, modelId }));
describe("explicit orchestration model bindings", () => {
  it("enforces local-only egress and refuses changed connection identity before dispatch", async () => {
    const [original] = await service.orchestratorModels(session.id, refs);
    const connectionId = ids.uuid();
    uow.write(tx => {
      const info = tx.models.getModel(BUILTIN_FAKE_CONNECTION_ID, refs[0]!.modelId)!;
      tx.models.upsertConnection({ ...BUILTIN_FAKE_CONNECTION, id: connectionId, dataPolicy: "cloud_allowed" });
      tx.models.replaceModels(connectionId, [{ ...info, connectionId }]);
    });
    const [cloud] = await service.orchestratorModels(session.id, [{ connectionId, modelId: refs[0]!.modelId }]);
    const input = { sessionId: session.id, runId: ids.uuid(), taskId: "worker", phase: "worker" as const, packet: { files: [] }, maxContextBytes: 4096, maxOutputTokens: 1024, dataPolicy: "local_only" as const };
    await expect(service.orchestratorInfer({ ...input, model: cloud!.model, modelDigest: cloud!.modelDigest }, new AbortController().signal)).rejects.toMatchObject({ code: "EGRESS_DENIED" });
    uow.write(tx => tx.models.upsertConnection({ ...BUILTIN_FAKE_CONNECTION, label: "Changed configuration identity" }));
    await expect(service.orchestratorInfer({ ...input, model: original!.model, modelDigest: original!.modelDigest }, new AbortController().signal)).rejects.toMatchObject({ code: "STALE_BASE" });
  });
  it("runs distinct scoped workers and a separate advisory judge through the existing gateway", async () => {
    const targets = await service.orchestratorModels(session.id, [...refs, { ...refs[0]!, modelId: "fake-orchestrator-judge" }]);
    const file = { path: "src/a.ts", text: "export const a = 1;\n", hash: createHash("sha256").update("export const a = 1;\n").digest("hex") };
    const packet = { instruction: "Offline fixture", task: { id: "left", role: "writer", instruction: "Add fixture comment", readPaths: [file.path], writePaths: [file.path] }, files: [file], dependencies: [], candidateEdits: [] };
    const common = { sessionId: session.id, runId: ids.uuid(), maxContextBytes: 4096, maxOutputTokens: 2048, dataPolicy: "local_only" as const };
    const results = await Promise.all(targets.slice(0, 2).map((target, i) => service.orchestratorInfer({ ...common, taskId: `worker${i}`, model: target.model, modelDigest: target.modelDigest, phase: "worker", packet }, new AbortController().signal)));
    for (const result of results) { const output = JSON.parse(result.text); expect(output.verdict).toBeNull(); expect(output.edits[0]).toMatchObject({ path: file.path, beforeHash: file.hash }); expect(output.edits[0].text).toContain("// Agent Studio orchestration: left"); }
    const judge = targets[2]!;
    const result = await service.orchestratorInfer({ ...common, taskId: "judge", model: judge.model, modelDigest: judge.modelDigest, phase: "judge", packet: { ...packet, task: { ...packet.task, id: "judge", role: "judge", writePaths: [] }, candidateEdits: JSON.parse(results[0]!.text).edits } }, new AbortController().signal);
    expect(JSON.parse(result.text)).toMatchObject({ verdict: "accept", edits: [] });
    expect(result.usage.costMicroUsd).toBeNull();
  });
  it("pins two distinct offline targets without mutating the selected session model", async () => {
    const previous = await service.handle("session.getModel", { sessionId: session.id });
    const targets = await service.orchestratorModels(session.id, refs);
    expect(targets.map(t => t.model.modelId)).toEqual(refs.map(t => t.modelId));
    expect(targets[0]!.modelDigest).not.toBe(targets[1]!.modelDigest);
    expect(targets.every(t => t.model.fallback === null && t.model.dataPolicy === "local_only" && t.pricing === null)).toBe(true);
    expect(await service.handle("session.getModel", { sessionId: session.id })).toEqual(previous);
  });
  it("rejects unprobed targets and forged configuration digests before inference", async () => {
    await expect(service.orchestratorModels(session.id, [{ ...refs[0]!, modelId: "not-listed" }])).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
    const [target] = await service.orchestratorModels(session.id, refs);
    await expect(service.orchestratorInfer({ sessionId: session.id, runId: ids.uuid(), taskId: "a", model: target!.model, modelDigest: "f".repeat(64), phase: "worker", packet: { files: [] }, maxContextBytes: 4096, maxOutputTokens: 1024, dataPolicy: "local_only" }, new AbortController().signal)).rejects.toMatchObject({ code: "STALE_BASE" });
  });
  it("refuses worker inference in read-only modes", async () => {
    const [target] = await service.orchestratorModels(session.id, refs);
    await service.handle("session.setMode", { sessionId: session.id, mode: "REVIEWER", expectedPolicyVersion: session.policyVersion });
    await expect(service.orchestratorInfer({ sessionId: session.id, runId: ids.uuid(), taskId: "a", model: target!.model, modelDigest: target!.modelDigest, phase: "worker", packet: { files: [] }, maxContextBytes: 4096, maxOutputTokens: 1024, dataPolicy: "local_only" }, new AbortController().signal)).rejects.toMatchObject({ code: "POLICY_DENIED" });
  });
});
