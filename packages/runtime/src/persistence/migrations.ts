/**
 * Ordered, forward-only schema migrations (ADR 0006). Embedded as constants so the worker stays
 * bundleable (no runtime file reads). NEVER edit an applied migration: append a new version.
 */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const MIGRATIONS: readonly Migration[] = Object.freeze([
  {
    version: 1,
    name: "sessions_and_events",
    sql: `
      CREATE TABLE sessions (
        id             TEXT PRIMARY KEY NOT NULL,
        workspace_id   TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 256),
        mode           TEXT NOT NULL CHECK (mode IN ('PLAN','CODE','ORCHESTRATOR','REVIEWER')),
        policy         TEXT NOT NULL CHECK (policy IN ('MANUAL','AUTO')),
        policy_version INTEGER NOT NULL CHECK (policy_version >= 0),
        status         TEXT NOT NULL CHECK (status IN ('active','running','closed')),
        created_at     TEXT NOT NULL
      ) STRICT;

      CREATE TABLE events (
        id              TEXT PRIMARY KEY NOT NULL,
        session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        seq             INTEGER NOT NULL CHECK (seq > 0),
        trace_id        TEXT NOT NULL,
        parent_event_id TEXT REFERENCES events(id) ON DELETE RESTRICT,
        kind            TEXT NOT NULL,
        timestamp       TEXT NOT NULL,
        payload         TEXT NOT NULL,
        UNIQUE (session_id, seq)
      ) STRICT;

      CREATE INDEX idx_events_session_seq ON events (session_id, seq);
    `,
  },
  {
    version: 2,
    name: "sessions_workspace_index",
    sql: `
      CREATE INDEX idx_sessions_workspace ON sessions (workspace_id, created_at);
      CREATE INDEX idx_sessions_status ON sessions (status);
    `,
  },
]);

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
