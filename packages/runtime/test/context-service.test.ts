import { expect, it } from "vitest";
import type { Session, ContextSnapshot, ContextPack } from "@agent-studio/contracts";
import { ContextService } from "../src/context/service.js";
import { ScopedReadCache } from "../src/context/read-cache.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
it("captures scoped evidence, preserves mandatory context and refuses stale or foreign reuse", async () => {
  const tmp = tempDir(), ids = seqIds(119), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }), runtime = new RuntimeService({allowTestModels:true, uow, ids, clock });
  const session = await runtime.handle("session.create", { workspaceId: "context-test", mode: "PLAN", policy: "MANUAL" }) as Session;
  let base = "a".repeat(40), reads = 0, checks = 0;
  const text = "export function normalizeEmailAddress(value: string) { return value.trim(); }";
  const request = async (method: string) => {
    if (method === "patch.prepare" || method === "patch.close") return {};
    if (method === "patch.workspace") { checks++; return { strictExecution: true, baseCommit: base, snapshotDigest: "b".repeat(64) }; }
    if (method === "patch.base.content") { reads++; return { text }; } throw Error(method);
  };
  const cache = new ScopedReadCache(), context = new ContextService({ service: runtime, uow, ids, clock, reads: cache, review: { withExclusive: async work => work(request) } });
  try {
    const model = runtime.workflowModel(session.id), params = { sessionId: session.id, expectedModelDigest: model.modelDigest, scope: ["src/email.ts"] };
    const snapshot = await context.handle("context.prepare", params) as ContextSnapshot;
    expect((await context.handle("context.prepare", params) as ContextSnapshot).id).toBe(snapshot.id); expect(reads).toBe(1); expect(checks).toBe(2);
    expect(uow.read(tx => [...tx.events.backward(session.id)]).filter(e => e.payload.kind === "context.prepared").map(e => e.payload)).toEqual([
      expect.objectContaining({ cacheHits: 1, sourceLoads: 0, coalescedReads: 0 }), expect.objectContaining({ cacheHits: 0, sourceLoads: 1, coalescedReads: 0 }),
    ]);
    const search = { sessionId: session.id, snapshotId: snapshot.id, snapshotDigest: snapshot.snapshotDigest, query: "normalizeEmailAddress", limit: 4 };
    expect(await context.handle("context.search", search)).toMatchObject({ items: [{ reason: "symbol", evidence: { path: "src/email.ts" } }] });
    const { limit: _limit, ...packParams } = search; void _limit;
    const pack = await context.handle("context.pack", { ...packParams, required: [{ id: "feedback", kind: "feedback", text: "Keep this entire feedback" }], requiredPaths: ["src/email.ts"], budget: { maxContextTokens: 8192, reservedOutputTokens: 1024, reservedSystemTokens: 1024, maxBytes: 6000, maxItems: 4 } }) as ContextPack;
    expect(pack.payload.required[0]!.text).toBe("Keep this entire feedback"); expect(pack.payload.evidence[0]!.kind).toBe("file");
    const other = await runtime.handle("session.create", { workspaceId: "context-test", mode: "PLAN", policy: "MANUAL" }) as Session;
    await expect(context.handle("context.search", { ...search, sessionId: other.id })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    base = "c".repeat(40); await expect(context.handle("context.search", search)).rejects.toMatchObject({ code: "STALE_BASE" }); expect(cache.stats().entries).toBe(0);
  } finally { await context.close(); await runtime.dispose(); uow.close(); tmp.cleanup(); }
});
