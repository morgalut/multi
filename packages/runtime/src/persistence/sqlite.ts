import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Event, ModelBinding, ModelConnection, ModelInfo, Session, type EventPayload } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type {
  AppendMeta,
  Clock,
  EventStore,
  IdGenerator,
  ModelRepository,
  ModelUsageRecord,
  SessionRepository,
  TxContext,
  UnitOfWork,
} from "../ports/index.js";
import { MIGRATIONS, type Migration } from "./migrations.js";
import { reviewRepository } from "./review.js";
import { mcpRepository } from "./mcp.js";
import { workflowRepository } from "./workflow.js";
import { reviewerRepository } from "./reviewer.js";
import { orchestrationRepository } from "./orchestration.js";
import { contextRepository } from "./context.js";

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

function parseJson(v: unknown, what: string): unknown {
  if (v === null || v === undefined) return null;
  try {
    return JSON.parse(String(v));
  } catch {
    throw new DomainError("INTERNAL", `stored ${what} is not JSON`);
  }
}

function checked<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, v: unknown, what: string): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new DomainError("INTERNAL", `stored ${what} failed validation: ${r.error.message.slice(0, 512)}`);
  return r.data;
}

function rowToConnection(r: Row): ModelConnection {
  return checked(
    ModelConnection,
    {
      id: r["id"],
      kind: r["kind"],
      label: r["label"],
      baseUrl: r["base_url"] ?? null,
      allowedHosts: parseJson(r["allowed_hosts"], "allowed_hosts"),
      billing: r["billing"],
      dataPolicy: r["data_policy"],
      credentialRef: r["credential_ref"] ?? null,
      pricing: parseJson(r["pricing"], "pricing"),
      createdAt: r["created_at"],
    },
    "model connection",
  );
}

function rowToModelInfo(r: Row): ModelInfo {
  return checked(
    ModelInfo,
    {
      connectionId: r["connection_id"],
      modelId: r["model_id"],
      displayName: r["display_name"],
      capabilities: parseJson(r["capabilities"], "capabilities"),
      capabilityVersion: r["capability_version"],
      probedAt: r["probed_at"],
    },
    "model info",
  );
}

function rowToBinding(r: Row): ModelBinding {
  const fb = r["fallback_connection_id"];
  return checked(
    ModelBinding,
    {
      connectionId: r["connection_id"],
      modelId: r["model_id"],
      providerKind: r["provider_kind"],
      capabilityVersion: r["capability_version"],
      billing: r["billing"],
      dataPolicy: r["data_policy"],
      fallback: fb === null || fb === undefined ? null : { connectionId: fb, modelId: r["fallback_model_id"] },
    },
    "session model binding",
  );
}

function rowToUsage(r: Row): ModelUsageRecord {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    runId: String(r["run_id"]),
    sessionId: String(r["session_id"]),
    connectionId: String(r["connection_id"]),
    modelId: String(r["model_id"]),
    usedFallback: Number(r["used_fallback"]) === 1,
    inputTokens: n(r["input_tokens"]),
    outputTokens: n(r["output_tokens"]),
    costMicroUsd: n(r["cost_micro_usd"]),
    billing: r["billing"] as ModelUsageRecord["billing"],
    finishReason: r["finish_reason"] as ModelUsageRecord["finishReason"],
    recordedAt: String(r["recorded_at"]),
  };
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
      recent: db.prepare("SELECT * FROM events WHERE session_id = ? ORDER BY seq DESC"),
    };
    // Stage 03 statements are prepared on first use so a database opened with an older migration list
    // (tests of upgrade paths) still works for sessions/events.
    const prepareModels = () => ({
      listConnections: db.prepare("SELECT * FROM model_connections ORDER BY created_at, id"),
      getConnection: db.prepare("SELECT * FROM model_connections WHERE id = ?"),
      upsertConnection: db.prepare(
        `INSERT INTO model_connections (id, kind, label, base_url, allowed_hosts, billing, data_policy, credential_ref, pricing, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, label = excluded.label, base_url = excluded.base_url,
           allowed_hosts = excluded.allowed_hosts, billing = excluded.billing, data_policy = excluded.data_policy,
           credential_ref = excluded.credential_ref, pricing = excluded.pricing`,
      ),
      removeConnection: db.prepare("DELETE FROM model_connections WHERE id = ?"),
      listAllModels: db.prepare("SELECT * FROM model_info ORDER BY connection_id, model_id"),
      listModels: db.prepare("SELECT * FROM model_info WHERE connection_id = ? ORDER BY model_id"),
      getModel: db.prepare("SELECT * FROM model_info WHERE connection_id = ? AND model_id = ?"),
      deleteModels: db.prepare("DELETE FROM model_info WHERE connection_id = ?"),
      insertModel: db.prepare(
        "INSERT INTO model_info (connection_id, model_id, display_name, capabilities, capability_version, probed_at) VALUES (?, ?, ?, ?, ?, ?)",
      ),
      getBinding: db.prepare("SELECT * FROM session_models WHERE session_id = ?"),
      setBinding: db.prepare(
        `INSERT INTO session_models (session_id, connection_id, model_id, provider_kind, capability_version, billing, data_policy, fallback_connection_id, fallback_model_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET connection_id = excluded.connection_id, model_id = excluded.model_id,
           provider_kind = excluded.provider_kind, capability_version = excluded.capability_version, billing = excluded.billing,
           data_policy = excluded.data_policy, fallback_connection_id = excluded.fallback_connection_id,
           fallback_model_id = excluded.fallback_model_id, updated_at = excluded.updated_at`,
      ),
      bindingsUsing: db.prepare("SELECT COUNT(*) AS n FROM session_models WHERE connection_id = ? OR fallback_connection_id = ?"),
      insertUsage: db.prepare(
        `INSERT INTO model_usage (run_id, session_id, connection_id, model_id, used_fallback, input_tokens, output_tokens, cost_micro_usd, billing, finish_reason, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      getUsage: db.prepare("SELECT * FROM model_usage WHERE run_id = ?"),
    });
    let mqCache: ReturnType<typeof prepareModels> | undefined;
    const mq = () => (mqCache ??= prepareModels());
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
      *backward(sessionId) {
        for (const row of q.recent.iterate(sessionId) as Iterable<Row>) yield rowToEvent(row);
      },
    };
    const models: ModelRepository = {
      listConnections: () => (mq().listConnections.all() as Row[]).map(rowToConnection),
      getConnection: (id) => {
        const r = mq().getConnection.get(id) as Row | undefined;
        return r ? rowToConnection(r) : undefined;
      },
      upsertConnection: (c) => {
        requireTx();
        const v = ModelConnection.parse(c);
        mq().upsertConnection.run(
          v.id,
          v.kind,
          v.label,
          v.baseUrl,
          JSON.stringify(v.allowedHosts),
          v.billing,
          v.dataPolicy,
          v.credentialRef,
          v.pricing === null ? null : JSON.stringify(v.pricing),
          v.createdAt,
        );
      },
      removeConnection: (id) => {
        requireTx();
        if (Number((mq().bindingsUsing.get(id, id) as Row | undefined)?.["n"] ?? 0) > 0) {
          throw new DomainError("CONFLICT", "connection is still selected by a session; select another model first");
        }
        return Number(mq().removeConnection.run(id).changes) === 1;
      },
      listModels: (connectionId) =>
        ((connectionId === undefined ? mq().listAllModels.all() : mq().listModels.all(connectionId)) as Row[]).map(rowToModelInfo),
      getModel: (connectionId, modelId) => {
        const r = mq().getModel.get(connectionId, modelId) as Row | undefined;
        return r ? rowToModelInfo(r) : undefined;
      },
      replaceModels: (connectionId, list) => {
        requireTx();
        mq().deleteModels.run(connectionId);
        for (const m of list) {
          const v = ModelInfo.parse(m);
          if (v.connectionId !== connectionId) throw new DomainError("INTERNAL", "model info belongs to another connection");
          mq().insertModel.run(v.connectionId, v.modelId, v.displayName, JSON.stringify(v.capabilities), v.capabilityVersion, v.probedAt);
        }
      },
      getBinding: (sessionId) => {
        const r = mq().getBinding.get(sessionId) as Row | undefined;
        return r ? rowToBinding(r) : undefined;
      },
      setBinding: (sessionId, b, updatedAt) => {
        requireTx();
        const v = ModelBinding.parse(b);
        mq().setBinding.run(
          sessionId,
          v.connectionId,
          v.modelId,
          v.providerKind,
          v.capabilityVersion,
          v.billing,
          v.dataPolicy,
          v.fallback?.connectionId ?? null,
          v.fallback?.modelId ?? null,
          updatedAt,
        );
      },
      bindingsUsing: (connectionId) => Number((mq().bindingsUsing.get(connectionId, connectionId) as Row | undefined)?.["n"] ?? 0),
      recordUsage: (u) => {
        requireTx();
        mq().insertUsage.run(
          u.runId,
          u.sessionId,
          u.connectionId,
          u.modelId,
          u.usedFallback ? 1 : 0,
          u.inputTokens,
          u.outputTokens,
          u.costMicroUsd,
          u.billing,
          u.finishReason,
          u.recordedAt,
        );
      },
      getUsage: (runId) => {
        const r = mq().getUsage.get(runId) as Row | undefined;
        return r ? rowToUsage(r) : undefined;
      },
    };
    this.ctx = { sessions, events, models, mcp: mcpRepository(db, requireTx), review: reviewRepository(db, requireTx), workflow: workflowRepository(db, requireTx), reviewer: reviewerRepository(db, requireTx), orchestration: orchestrationRepository(db, requireTx), context: contextRepository(db, requireTx) };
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

