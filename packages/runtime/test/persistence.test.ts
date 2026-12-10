import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EventPayload, Session } from "@agent-studio/contracts";
import { DomainError } from "../src/domain/errors.js";
import { createSession } from "../src/domain/session.js";
import { MIGRATIONS, LATEST_SCHEMA_VERSION } from "../src/persistence/migrations.js";
import { SqliteUnitOfWork, compareVersions } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let idPrefix = 0;
beforeEach(() => (tmp = tempDir()));
afterEach(() => tmp.cleanup());

const open = (path = tmp.db, extra: Partial<Parameters<typeof SqliteUnitOfWork.open>[1]> = {}) =>
  SqliteUnitOfWork.open(path, { clock: fixedClock(), ids: seqIds(++idPrefix), ...extra });

function newSession(id: string, ws = "ws"): Session {
  return createSession({ id, workspaceId: ws, mode: "PLAN", policy: "MANUAL", createdAt: "2026-12-08T12:00:00.000Z" }).session;
}
const log = (message: string): EventPayload => ({ kind: "log", level: "info", message });
const TRACE = "00000000-0000-4000-8000-0000000000ff";
const S1 = "00000000-0000-4000-9000-000000000001";
const S2 = "00000000-0000-4000-9000-000000000002";

function persistenceCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof DomainError ? e.code : `non-domain: ${String(e)}`;
  }
  return undefined;
}

describe("startup checks (fail closed)", () => {
  it("opens with WAL, FTS5, foreign keys and the pinned minimum SQLite version", () => {
    const uow = open();
    expect(uow.info.journalMode).toBe("wal");
    expect(compareVersions(uow.info.sqliteVersion, "3.45.0")).toBeGreaterThanOrEqual(0);
    expect(uow.info.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    uow.close();
  });

  it("rejects a SQLite version below the minimum with PERSISTENCE_UNAVAILABLE", () => {
    expect(persistenceCode(() => open(tmp.db, { minSqliteVersion: "99.0.0" }))).toBe("PERSISTENCE_UNAVAILABLE");
  });

  it("rejects in-memory databases (WAL not accepted) and relative paths", () => {
    expect(persistenceCode(() => open(":memory:"))).toBe("PERSISTENCE_UNAVAILABLE");
    expect(persistenceCode(() => open("relative.db"))).toBe("PERSISTENCE_UNAVAILABLE");
  });

  it("rejects an unopenable path", () => {
    expect(persistenceCode(() => open(`${tmp.dir}/missing-dir/x.db`))).toBe("PERSISTENCE_UNAVAILABLE");
  });

  it("compareVersions orders dotted versions numerically", () => {
    expect(compareVersions("3.46.1", "3.45.0")).toBe(1);
    expect(compareVersions("3.9.0", "3.10.0")).toBe(-1);
    expect(compareVersions("3.45", "3.45.0")).toBe(0);
  });
});

describe("migrations", () => {
  it("migrates an empty database to the latest version and records schema_migrations", () => {
    open().close();
    const db = new DatabaseSync(tmp.db);
    const rows = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all();
    expect(rows.map((r) => ({ ...r }))).toEqual(MIGRATIONS.map((m) => ({ version: m.version, name: m.name })));
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r["name"]);
    expect(tables).toEqual(expect.arrayContaining(["events", "schema_migrations", "sessions"]));
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r["name"]);
    expect(indexes).toEqual(expect.arrayContaining(["idx_events_session_seq", "idx_sessions_workspace"]));
    const fks = db.prepare("SELECT \"table\" AS t FROM pragma_foreign_key_list('events')").all().map((r) => r["t"]);
    expect(fks).toContain("sessions");
    db.close();
  });

  it("reopen is idempotent and keeps data", () => {
    const a = open();
    a.write((tx) => {
      tx.sessions.insert(newSession(S1));
      tx.events.append(S1, log("one"), { traceId: TRACE });
    });
    a.close();
    const b = open();
    expect(b.read((tx) => tx.sessions.get(S1))).toEqual(newSession(S1));
    expect(b.read((tx) => tx.events.replay(S1, 0, 10)).map((e) => e.seq)).toEqual([1]);
    b.close();
    const db = new DatabaseSync(tmp.db);
    expect(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()?.["n"]).toBe(MIGRATIONS.length);
    db.close();
  });

  it("upgrades from each prior version", () => {
    for (let v = 1; v < MIGRATIONS.length; v++) {
      const path = `${tmp.dir}/from-v${v}.db`;
      const old = open(path, { migrations: MIGRATIONS.slice(0, v) });
      expect(old.info.schemaVersion).toBe(v);
      old.write((tx) => tx.sessions.insert(newSession(S1)));
      old.close();
      const upgraded = open(path);
      expect(upgraded.info.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(upgraded.read((tx) => tx.sessions.get(S1))?.id).toBe(S1);
      upgraded.close();
    }
  });

  it("fails closed when the database schema is newer than this runtime", () => {
    open().close();
    const db = new DatabaseSync(tmp.db);
    db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
      LATEST_SCHEMA_VERSION + 1,
      "future",
      "2027-01-01T00:00:00.000Z",
    );
    db.close();
    expect(persistenceCode(() => open())).toBe("PERSISTENCE_UNAVAILABLE");
  });

  it("fails closed when an applied migration name diverges", () => {
    open().close();
    const db = new DatabaseSync(tmp.db);
    db.prepare("UPDATE schema_migrations SET name = 'tampered' WHERE version = 1").run();
    db.close();
    expect(persistenceCode(() => open())).toBe("PERSISTENCE_UNAVAILABLE");
  });
});

describe("transactions and event store", () => {
  it("assigns gap-free per-session seq starting at 1", () => {
    const uow = open();
    uow.write((tx) => {
      tx.sessions.insert(newSession(S1));
      tx.sessions.insert(newSession(S2));
    });
    for (let i = 0; i < 5; i++) {
      uow.write((tx) => {
        tx.events.append(S1, log(`a${i}`), { traceId: TRACE });
        tx.events.append(S2, log(`b${i}`), { traceId: TRACE });
      });
    }
    expect(uow.read((tx) => tx.events.replay(S1, 0, 100)).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(uow.read((tx) => tx.events.replay(S2, 2, 2)).map((e) => e.seq)).toEqual([3, 4]);
    uow.close();
  });

  it("keeps seq gap-free and unique under interleaved appends from two concurrent writers", async () => {
    // One owner connection per DB (review R-01); concurrency comes from interleaved async writers.
    const a = open();
    expect(() => open()).toThrow(expect.objectContaining({ code: "CONFLICT" }) as unknown as Error);
    a.write((tx) => tx.sessions.insert(newSession(S1)));
    const appendMany = async (tag: string) => {
      for (let i = 0; i < 50; i++) {
        a.write((tx) => tx.events.append(S1, log(`${tag}${i}`), { traceId: TRACE }));
        await new Promise((r) => setImmediate(r));
      }
    };
    await Promise.all([appendMany("a"), appendMany("b")]);
    const events = a.read((tx) => tx.events.replay(S1, 0, 1000));
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(new Set(events.map((e) => e.id)).size).toBe(100);
    a.close();
  });

  it("rolls back the state change AND its events when the transaction throws", () => {
    const uow = open();
    uow.write((tx) => tx.sessions.insert(newSession(S1)));
    expect(() =>
      uow.write((tx) => {
        tx.sessions.update({ ...newSession(S1), mode: "CODE", policyVersion: 1 });
        tx.events.append(S1, { kind: "session.mode_changed", from: "PLAN", to: "CODE", policyVersion: 1 }, { traceId: TRACE });
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(uow.read((tx) => tx.sessions.get(S1))?.mode).toBe("PLAN");
    expect(uow.read((tx) => tx.events.replay(S1, 0, 10))).toEqual([]);
    // next append still starts at seq 1 (no gap from the rolled-back attempt)
    expect(uow.write((tx) => tx.events.append(S1, log("x"), { traceId: TRACE })).seq).toBe(1);
    uow.close();
  });

  it("enforces the session foreign key and rejects mutations outside a write transaction", () => {
    const uow = open();
    expect(() => uow.write((tx) => tx.events.append(S2, log("orphan"), { traceId: TRACE }))).toThrow();
    expect(persistenceCode(() => uow.read((tx) => tx.sessions.insert(newSession(S1))))).toBe("INTERNAL");
    expect(persistenceCode(() => uow.write(() => uow.write(() => 1)))).toBe("INTERNAL");
    uow.close();
    expect(persistenceCode(() => uow.read(() => 1))).toBe("PERSISTENCE_UNAVAILABLE");
  });

  it("validates events against the frozen contract before insert", () => {
    const uow = open();
    uow.write((tx) => tx.sessions.insert(newSession(S1)));
    const bad = { kind: "log", level: "loud", message: "x" } as unknown as EventPayload;
    expect(persistenceCode(() => uow.write((tx) => tx.events.append(S1, bad, { traceId: TRACE })))).toBe("INTERNAL");
    expect(uow.read((tx) => tx.events.replay(S1, 0, 10))).toEqual([]);
    uow.close();
  });

  it("rejects async write callbacks (transactions must be synchronous) and rolls back", () => {
    const uow = open();
    expect(persistenceCode(() => uow.write(async (tx) => tx.sessions.insert(newSession(S1))))).toBe("INTERNAL");
    expect(uow.read((tx) => tx.sessions.get(S1))).toBeUndefined();
    uow.close();
  });
});
