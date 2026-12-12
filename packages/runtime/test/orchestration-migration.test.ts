import { afterEach, expect, it } from "vitest";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { MIGRATIONS } from "../src/persistence/migrations.js";
import { createSession } from "../src/domain/session.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";

const tmp = tempDir();
let uow: SqliteUnitOfWork | undefined;
afterEach(() => { uow?.close(); tmp.cleanup(); });
it("upgrades accepted Stage07 data without replay or altering sessions", () => {
  const ids = seqIds(91), clock = fixedClock();
  uow = SqliteUnitOfWork.open(tmp.db, { ids, clock, migrations: MIGRATIONS.filter(m => m.version <= 7) });
  const session = createSession({ id: ids.uuid(), workspaceId: "orchestration-fixture", mode: "ORCHESTRATOR", policy: "AUTO", createdAt: clock.nowIso() }).session;
  uow.write(tx => tx.sessions.insert(session));
  uow.close();
  uow = SqliteUnitOfWork.open(tmp.db, { ids, clock, migrations: MIGRATIONS.filter(m => m.version <= 8) });
  expect(uow.info.schemaVersion).toBe(8);
  expect(uow.read(tx => tx.sessions.get(session.id))).toEqual(session);
});
