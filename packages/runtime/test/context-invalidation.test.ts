import { expect, it } from "vitest";
import type { ContextSnapshot, Session } from "@agent-studio/contracts";
import { ContextService } from "../src/context/service.js";
import { ScopedReadCache } from "../src/context/read-cache.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
async function fixture() {
  const tmp = tempDir(), ids = seqIds(123), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }), runtime = new RuntimeService({allowTestModels:true, uow, ids, clock });
  const session = await runtime.handle("session.create", { workspaceId: "context-pins", mode: "PLAN", policy: "MANUAL" }) as Session;
  let source = async () => ({ text: "export const scopedValue = 1;\n" }); let closed = 0, available = true;
  const request = async (method: string) => {
    if (method === "patch.prepare") return {};
    if (method === "patch.close") { closed++; return {}; }
    if (method === "patch.workspace") return !available ? null : { strictExecution: true, baseCommit: "a".repeat(40), snapshotDigest: "b".repeat(64) };
    if (method === "patch.base.content") return source(); throw Error(method);
  };
  const reads = new ScopedReadCache(), context = new ContextService({ service: runtime, uow, ids, clock, reads, review: { withExclusive: async work => work(request) } });
  const prepare = () => context.handle("context.prepare", { sessionId: session.id, expectedModelDigest: runtime.workflowModel(session.id).modelDigest, scope: ["src/a.ts"] }) as Promise<ContextSnapshot>;
  return { available: (value: boolean) => { available = value; }, context, reads, runtime, uow, session, prepare, closed: () => closed, source: (value: typeof source) => { source = value; }, cleanup: async () => { await context.close(); await runtime.dispose(); uow.close(); tmp.cleanup(); } };
}
it.each(["mode", "policy", "model"])("invalidates captured evidence after %s changes and requires a fresh identity", async change => {
  const f = await fixture();
  try {
    const old = await f.prepare();
    if (change === "mode") await f.runtime.handle("session.setMode", { sessionId: f.session.id, mode: "CODE", expectedPolicyVersion: 0 });
    if (change === "policy") await f.runtime.handle("session.setPolicy", { sessionId: f.session.id, policy: "AUTO", expectedPolicyVersion: 0 });
    if (change === "model") f.uow.write(tx => { const c = tx.models.getConnection(old.model.connectionId)!; tx.models.upsertConnection({ ...c, label: "changed configuration" }); });
    await expect(f.context.handle("context.get", { sessionId: f.session.id, snapshotId: old.id })).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(f.reads.stats().entries).toBe(0);
    const current = await f.prepare(); expect(current.snapshotDigest).not.toBe(old.snapshotDigest); expect(current.id).not.toBe(old.id);
    expect(f.uow.read(tx => tx.context.snapshot(f.session.id, old.id))).toEqual(old);
  } finally { await f.cleanup(); }
});
it("settles a pending native read and closes its lease before shutdown without persisting late evidence", async () => {
  const f = await fixture(); let release!: () => void, entered!: () => void;
  const started = new Promise<void>(r => entered = r);
  try {
    f.source(async () => { entered(); await new Promise<void>(r => release = r); return { text: "export const scopedValue = 1;\n" }; });
    const pending = f.prepare(); await started;
    const rejected = expect(pending).rejects.toMatchObject({ code: "STALE_BASE" });
    let settled = false; const close = f.context.close().then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false); release(); await rejected; await close;
    expect(f.closed()).toBe(1); expect(f.reads.stats()).toMatchObject({ entries: 0, pending: 0 });
    expect(f.uow.read(tx => [...tx.events.backward(f.session.id)]).some(e => e.payload.kind === "context.prepared")).toBe(false);
  } finally { await f.cleanup(); }
});

it("reports an unavailable native workspace snapshot as stale context, not an internal crash", async () => {
  const f = await fixture();
  try {
    const old = await f.prepare(); f.available(false);
    await expect(f.context.handle("context.get", { sessionId: f.session.id, snapshotId: old.id })).rejects.toMatchObject({ code: "STALE_BASE" });
    await expect(f.prepare()).rejects.toMatchObject({ code: "STALE_BASE" });
    expect(f.reads.stats().entries).toBe(0);
    expect(f.uow.read(tx => [...tx.events.backward(f.session.id)]).filter(e => e.payload.kind === "context.refused")).toHaveLength(2);
  } finally { await f.cleanup(); }
});
