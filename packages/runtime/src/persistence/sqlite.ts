import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Event, Session, type EventPayload } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { AppendMeta, Clock, EventStore, IdGenerator, SessionRepository, TxContext, UnitOfWork } from "../ports/index.js";
import { MIGRATIONS, type Migration } from "./migrations.js";

/** Pinned minimum (system Node 22.22.1 bundles 3.46.1; VS Code 1.147 Electron bundles 3.53.4). */
export const MIN_SQLITE_VERSION = "3.45.0";

export interface OpenOptions {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Override for tests only. */
  readonly minSqliteVersion?: string;
  /** Override for tests only (e.g. to test upgrade from a prior schema version). */
  readonly migrations?: readonly Migration[];
  readonly busyTimeoutMs?: number;
}

export interface DatabaseInfo {
  readonly sqliteVersion: string;
  readonly schemaVersion: number;
  readonly journalMode: string;
}

type Row = Record<string, unknown>;

function unavailable(message: string): DomainError {
  return new DomainError("PERSISTENCE_UNAVAILABLE", message);
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** SQLITE_BUSY (5) / SQLITE_LOCKED (6), including extended codes. */
function isLockedError(e: unknown): boolean {
  const errcode = (e as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode === "number") return (errcode & 0xff) === 5 || (errcode & 0xff) === 6;
  return e instanceof Error && /database is locked|database table is locked/i.test(e.message);
}

/**
 * Startup checks (ADR 0006). Any failure => PERSISTENCE_UNAVAILABLE; there is no in-memory fallback.
 */
function checkAndConfigure(db: DatabaseSync, opts: OpenOptions): { sqliteVersion: string; journalMode: string } {
  const sqliteVersion = String((db.prepare("SELECT sqlite_version() AS v").get() as Row | undefined)?.["v"] ?? "");
  const min = opts.minSqliteVersion ?? MIN_SQLITE_VERSION;
  if (!sqliteVersion || compareVersions(sqliteVersion, min) < 0) {
    throw unavailable(`SQLite ${sqliteVersion || "unknown"} < required ${min}`);
  }
  const compileOptions = (db.prepare("SELECT compile_options AS o FROM pragma_compile_options").all() as Row[]).map((r) =>
    String(r["o"]),
  );
  if (!compileOptions.includes("ENABLE_FTS5")) throw unavailable("SQLite build lacks ENABLE_FTS5");

  // Single-owner invariant (review R-01): this connection takes SQLite's EXCLUSIVE lock and keeps it for
  // its whole lifetime. The lock is held by the OS on the file and released when the connection closes or
  // the process dies, so there is no stale-lock recovery and no window where two owners can coexist.
  // locking_mode must be set before the first WAL access; busy_timeout=0 makes a held lock fail fast.
  // A held lock surfaces as SQLITE_BUSY from any statement here; open() maps that to CONFLICT.
  db.exec("PRAGMA busy_timeout=0");
  db.exec("PRAGMA locking_mode=EXCLUSIVE");
  const journalMode = String((db.prepare("PRAGMA journal_mode=WAL").get() as Row | undefined)?.["journal_mode"] ?? "");
  db.exec("BEGIN EXCLUSIVE");
  db.exec("COMMIT");
  if (journalMode.toLowerCase() !== "wal") throw unavailable(`journal_mode=WAL not accepted (got '${journalMode}')`);
  const lockingMode = String((db.prepare("PRAGMA locking_mode").get() as Row | undefined)?.["locking_mode"] ?? "");
  if (lockingMode.toLowerCase() !== "exclusive") throw unavailable(`locking_mode=EXCLUSIVE not accepted (got '${lockingMode}')`);

  db.exec("PRAGMA foreign_keys=ON");
  const fk = Number((db.prepare("PRAGMA foreign_keys").get() as Row | undefined)?.["foreign_keys"] ?? 0);
  if (fk !== 1) throw unavailable("foreign_keys=ON not accepted");

  db.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000))}`);
  db.exec("PRAGMA synchronous=FULL");
  return { sqliteVersion, journalMode: journalMode.toLowerCase() };
}

/** Applies pending migrations, each in its own BEGIN IMMEDIATE transaction. Fails closed on unknown/newer schema. */
export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number {
  for (let i = 0; i < migrations.length; i++) {
    if (migrations[i]?.version !== i + 1) throw unavailable("migration list must be contiguous from version 1");
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT",
  );
  const applied = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all() as Row[];
  for (const [i, row] of applied.entries()) {
    const known = migrations[i];
    if (Number(row["version"]) !== i + 1) throw unavailable("schema_migrations has gaps");
    if (!known) throw unavailable(`database schema version ${String(row["version"])} is newer than this runtime supports`);
    if (known.name !== row["name"]) throw unavailable(`schema_migrations v${known.version} name mismatch`);
  }
  for (const m of migrations.slice(applied.length)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw unavailable(`migration ${m.version} (${m.name}) failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return migrations.length;
}

function rowToSession(r: Row): Session {
  const parsed = Session.safeParse({
    id: r["id"],
    workspaceId: r["workspace_id"],
    mode: r["mode"],
    policy: r["policy"],
    policyVersion: Number(r["policy_version"]),
    status: r["status"],
    createdAt: r["created_at"],
  });
  if (!parsed.success) throw new DomainError("INTERNAL", `stored session failed validation: ${parsed.error.message.slice(0, 512)}`);
  return parsed.data;
}

function rowToEvent(r: Row): Event {
  let payload: unknown;
  try {
    payload = JSON.parse(String(r["payload"]));
  } catch {
    throw new DomainError("INTERNAL", "stored event payload is not JSON");
  }
  const candidate: Record<string, unknown> = {
    id: r["id"],
    sessionId: r["session_id"],
    seq: Number(r["seq"]),
    traceId: r["trace_id"],
    timestamp: r["timestamp"],
    payload,
  };
  if (r["parent_event_id"] !== null && r["parent_event_id"] !== undefined) candidate["parentEventId"] = r["parent_event_id"];
  const parsed = Event.safeParse(candidate);
  if (!parsed.success) throw new DomainError("INTERNAL", `stored event failed validation: ${parsed.error.message.slice(0, 512)}`);
  return parsed.data;
}

/** node:sqlite-backed UnitOfWork. Single connection; synchronous; one writer per process. */
export class SqliteUnitOfWork implements UnitOfWork {
  private inTx = false;
  private closed = false;
  private readonly ctx: TxContext;

  private constructor(
    private readonly db: DatabaseSync,
    readonly info: DatabaseInfo,
    clock: Clock,
    ids: IdGenerator,
  ) {
    const q = {
      getSession: db.prepare("SELECT * FROM sessions WHERE id = ?"),
      // Resumable (non-closed) sessions first, newest first; rowid (insertion order) breaks timestamp ties.
      // Any truncation (row LIMIT or response byte budget) therefore keeps the session a client should resume (review R-04).
      listSessions: db.prepare("SELECT * FROM sessions WHERE workspace_id = ? ORDER BY (status = 'closed'), created_at DESC, rowid DESC LIMIT ?"),
      listByStatus: db.prepare("SELECT * FROM sessions WHERE status = ? ORDER BY created_at, id"),
      insertSession: db.prepare(
        "INSERT INTO sessions (id, workspace_id, mode, policy, policy_version, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ),
      updateSession: db.prepare("UPDATE sessions SET mode = ?, policy = ?, policy_version = ?, status = ? WHERE id = ?"),
      nextSeq: db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events WHERE session_id = ?"),
      insertEvent: db.prepare(
        "INSERT INTO events (id, session_id, seq, trace_id, parent_event_id, kind, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ),
      replay: db.prepare("SELECT * FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?"),
    };
    const requireTx = () => {
      if (!this.inTx) throw new DomainError("INTERNAL", "mutation outside a write transaction");
    };
    const sessions: SessionRepository = {
      get: (id) => {
        const r = q.getSession.get(id) as Row | undefined;
        return r ? rowToSession(r) : undefined;
      },
      listByWorkspace: (workspaceId, limit) => (q.listSessions.all(workspaceId, limit) as Row[]).map(rowToSession),
      listByStatus: (status) => (q.listByStatus.all(status) as Row[]).map(rowToSession),
      insert: (s) => {
        requireTx();
        const v = Session.parse(s);
        q.insertSession.run(v.id, v.workspaceId, v.mode, v.policy, v.policyVersion, v.status, v.createdAt);
      },
      update: (s) => {
        requireTx();
        const v = Session.parse(s);
        const res = q.updateSession.run(v.mode, v.policy, v.policyVersion, v.status, v.id);
        if (Number(res.changes) !== 1) throw new DomainError("NOT_FOUND", `session ${v.id} not found`);
      },
    };
    const events: EventStore = {
      append: (sessionId: string, payload: EventPayload, meta: AppendMeta) => {
        requireTx();
        const seq = Number((q.nextSeq.get(sessionId) as Row | undefined)?.["next"] ?? 1);
        const candidate: Record<string, unknown> = {
          id: ids.uuid(),
          sessionId,
          seq,
          traceId: meta.traceId,
          timestamp: clock.nowIso(),
          payload,
        };
        if (meta.parentEventId !== undefined) candidate["parentEventId"] = meta.parentEventId;
        const parsed = Event.safeParse(candidate);
        if (!parsed.success) throw new DomainError("INTERNAL", `event failed validation: ${parsed.error.message.slice(0, 512)}`);
        const ev = parsed.data;
        q.insertEvent.run(
          ev.id,
          ev.sessionId,
          ev.seq,
          ev.traceId,
          ev.parentEventId ?? null,
          ev.payload.kind,
          ev.timestamp,
          JSON.stringify(ev.payload),
        );
        return ev;
      },
      replay: (sessionId, afterSeq, limit) => (q.replay.all(sessionId, afterSeq, limit) as Row[]).map(rowToEvent),
    };
    this.ctx = { sessions, events };
  }

  static open(path: string, opts: OpenOptions): SqliteUnitOfWork {
    if (!isAbsolute(path)) throw unavailable("database path must be absolute");
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false });
    } catch (e) {
      throw unavailable(`cannot open database: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const { sqliteVersion, journalMode } = checkAndConfigure(db, opts);
      const schemaVersion = migrate(db, opts.migrations ?? MIGRATIONS);
      return new SqliteUnitOfWork(db, { sqliteVersion, journalMode, schemaVersion }, opts.clock, opts.ids);
    } catch (e) {
      db.close();
      if (e instanceof DomainError) throw e;
      // Any statement (even the first schema read) fails with SQLITE_BUSY while another connection holds
      // the exclusive lock: that is ownership by another runtime, not a broken database.
      if (isLockedError(e)) throw new DomainError("CONFLICT", "the session database is in use by another Agent Studio runtime");
      throw unavailable(e instanceof Error ? e.message : String(e));
    }
  }

  write<T>(fn: (tx: TxContext) => T): T {
    this.assertUsable();
    this.db.exec("BEGIN IMMEDIATE");
    this.inTx = true;
    let result: T;
    try {
      result = fn(this.ctx);
      if (result instanceof Promise) throw new DomainError("INTERNAL", "write transactions must be synchronous");
      this.db.exec("COMMIT");
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ROLLBACK can fail if SQLite already rolled back (e.g. SQLITE_FULL); the original error matters.
      }
      throw e;
    } finally {
      this.inTx = false;
    }
    return result;
  }

  read<T>(fn: (tx: TxContext) => T): T {
    this.assertUsable();
    this.db.exec("BEGIN");
    try {
      return fn(this.ctx);
    } finally {
      this.db.exec("COMMIT");
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertUsable(): void {
    if (this.closed) throw unavailable("database is closed");
    if (this.inTx) throw new DomainError("INTERNAL", "nested transactions are not supported");
  }
}

