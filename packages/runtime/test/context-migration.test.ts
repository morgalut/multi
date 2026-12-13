import { expect, it } from "vitest";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { MIGRATIONS } from "../src/persistence/migrations.js";
import { createSession } from "../src/domain/session.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
it("upgrades accepted schema8 without altering sessions, events or orchestration records", () => {
  const tmp = tempDir(), ids = seqIds(121), clock = fixedClock();
  let uow = SqliteUnitOfWork.open(tmp.db, { ids, clock, migrations: MIGRATIONS.filter(m => m.version <= 8) });
  try {
    const session = createSession({ id: ids.uuid(), workspaceId: "context-migration", mode: "PLAN", policy: "MANUAL", createdAt: clock.nowIso() }).session;
    uow.write(tx => tx.sessions.insert(session)); const before = uow.read(tx => [...tx.events.backward(session.id)]);
    uow.close(); uow = SqliteUnitOfWork.open(tmp.db, { ids, clock });
    expect(uow.info.schemaVersion).toBe(9); expect(uow.read(tx => tx.sessions.get(session.id))).toEqual(session); expect(uow.read(tx => [...tx.events.backward(session.id)])).toEqual(before);
    expect(uow.read(tx => tx.orchestration.runs(session.id))).toEqual([]); expect(uow.read(tx => tx.context.search(session.id, ids.uuid(), "query", 1))).toEqual([]);
  } finally { uow.close(); tmp.cleanup(); }
});
