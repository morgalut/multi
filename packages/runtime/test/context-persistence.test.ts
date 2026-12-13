import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import type { Session, ContextSnapshot } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { contextHash, createEvidence, snapshotIdentity } from "../src/context/engine.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
const tmp = tempDir(), ids = seqIds(110), clock = fixedClock();
const uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }), service = new RuntimeService({allowTestModels:true, uow, ids, clock });
afterEach(async () => { await service.dispose(); uow.close(); tmp.cleanup(); });
it("atomically indexes scoped immutable evidence with actual FTS5 and exact symbols", async () => {
  const session = await service.handle("session.create", { workspaceId: "index-fixture", mode: "PLAN", policy: "MANUAL" }) as Session;
  const files = [{ path: "src/auth.ts", text: "// expiration leeway clock\nexport function tokenExpirySeconds() { return 1; }\n" }, { path: "src/log.ts", text: "// audit redaction secrets\nexport function redactLog() { return 2; }\n" }].map(f => ({ ...f, hash: createHash("sha256").update(f.text).digest("hex") }));
  const snapshot: ContextSnapshot = { id: ids.uuid(), sessionId: session.id, workspaceId: session.workspaceId, mode: session.mode, policy: session.policy, policyVersion: 0, ...service.workflowModel(session.id), baseCommit: "a".repeat(40), baseManifestHash: "b".repeat(64), scope: files.map(f => f.path), files: files.map(f => ({ path: f.path, hash: f.hash })), snapshotDigest: "c".repeat(64), engineVersion: "scoped-fts5-ts6.0.3-v1", createdAt: clock.nowIso() };
  snapshot.snapshotDigest = contextHash(snapshotIdentity(snapshot)); const evidence = createEvidence(snapshot, files);
  expect(() => uow.read(tx => tx.context.save(snapshot, files, evidence))).toThrow();
  uow.write(tx => tx.context.save(snapshot, files, evidence));
  expect(uow.read(tx => tx.context.search(session.id, snapshot.id, "tokenExpirySeconds", 8))[0]).toMatchObject({ reason: "symbol", evidence: { path: "src/auth.ts" } });
  expect(uow.read(tx => tx.context.search(session.id, snapshot.id, "audit secrets", 8))[0]?.evidence.path).toBe("src/log.ts");
  expect(uow.read(tx => tx.context.search(ids.uuid(), snapshot.id, "audit", 8))).toEqual([]);
  expect(uow.read(tx => tx.context.search(session.id, snapshot.id, '" OR * NEAR( foo )', 8))).toEqual([]);
  expect(() => uow.write(tx => tx.context.save({ ...snapshot, workspaceId: "other" }, files, evidence))).toThrow();
  expect(() => uow.write(tx => tx.context.save(snapshot, files, evidence.filter(e => e.kind === "file")))).toThrow();
  const hitsBefore = uow.read(tx => tx.context.search(session.id, snapshot.id, "audit secrets", 8));
  const other = await service.handle("session.create", { workspaceId: "foreign-scope", mode: "PLAN", policy: "MANUAL" }) as Session;
  const foreign: ContextSnapshot = { ...snapshot, id: ids.uuid(), sessionId: other.id, workspaceId: other.workspaceId };
  foreign.snapshotDigest = contextHash(snapshotIdentity(foreign));
  uow.write(tx => tx.context.save(foreign, files, createEvidence(foreign, files)));
  expect(uow.read(tx => tx.context.search(session.id, snapshot.id, "audit secrets", 8))).toEqual(hitsBefore);
  expect(uow.read(tx => tx.context.documents(session.id, snapshot.id))).toEqual(files);
  uow.close();
  const reopened = SqliteUnitOfWork.open(tmp.db, { ids, clock });
  try {
    expect(reopened.read(tx => tx.context.snapshot(session.id, snapshot.id))).toEqual(snapshot);
    expect(reopened.read(tx => tx.context.search(session.id, snapshot.id, "audit secrets", 8))).toEqual(hitsBefore);
  } finally { reopened.close(); }
});
