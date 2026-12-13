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
  {
    // Stage 03 (ADR 0012). Additive. No column holds a secret: connections store a SecretStorage reference only.
    version: 3,
    name: "model_gateway",
    sql: `
      CREATE TABLE model_connections (
        id             TEXT PRIMARY KEY NOT NULL,
        kind           TEXT NOT NULL CHECK (kind IN ('fake','openai_compatible','ollama','anthropic','gemini','openrouter')),
        label          TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 128),
        base_url       TEXT,
        allowed_hosts  TEXT NOT NULL,
        billing        TEXT NOT NULL CHECK (billing IN ('subscription','metered','free_quota','local','unknown')),
        data_policy    TEXT NOT NULL CHECK (data_policy IN ('local_only','cloud_allowed')),
        credential_ref TEXT CHECK (credential_ref IS NULL OR credential_ref LIKE 'agentStudio.credential.%'),
        pricing        TEXT,
        created_at     TEXT NOT NULL
      ) STRICT;

      CREATE TABLE model_info (
        connection_id      TEXT NOT NULL REFERENCES model_connections(id) ON DELETE CASCADE,
        model_id           TEXT NOT NULL,
        display_name       TEXT NOT NULL,
        capabilities       TEXT NOT NULL,
        capability_version TEXT NOT NULL CHECK (length(capability_version) = 64),
        probed_at          TEXT NOT NULL,
        PRIMARY KEY (connection_id, model_id)
      ) STRICT;

      CREATE TABLE session_models (
        session_id             TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        connection_id          TEXT NOT NULL REFERENCES model_connections(id) ON DELETE RESTRICT,
        model_id               TEXT NOT NULL,
        provider_kind          TEXT NOT NULL,
        capability_version     TEXT NOT NULL CHECK (length(capability_version) = 64),
        billing                TEXT NOT NULL,
        data_policy            TEXT NOT NULL,
        fallback_connection_id TEXT REFERENCES model_connections(id) ON DELETE RESTRICT,
        fallback_model_id      TEXT,
        updated_at             TEXT NOT NULL,
        CHECK ((fallback_connection_id IS NULL) = (fallback_model_id IS NULL))
      ) STRICT;
      CREATE INDEX idx_session_models_connection ON session_models (connection_id);
      CREATE INDEX idx_session_models_fallback ON session_models (fallback_connection_id);

      -- connection_id is deliberately not a foreign key: usage history outlives a removed connection.
      CREATE TABLE model_usage (
        run_id         TEXT PRIMARY KEY NOT NULL,
        session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        connection_id  TEXT NOT NULL,
        model_id       TEXT NOT NULL,
        used_fallback  INTEGER NOT NULL CHECK (used_fallback IN (0, 1)),
        input_tokens   INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0),
        output_tokens  INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0),
        cost_micro_usd INTEGER CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
        billing        TEXT NOT NULL CHECK (billing IN ('subscription','metered','free_quota','local','unknown')),
        finish_reason  TEXT NOT NULL,
        recorded_at    TEXT NOT NULL
      ) STRICT;
      CREATE INDEX idx_model_usage_session ON model_usage (session_id);

      -- Built-in offline fake connection (models/adapters/fake.ts BUILTIN_FAKE_CONNECTION; kept equal by test).
      INSERT INTO model_connections (id, kind, label, base_url, allowed_hosts, billing, data_policy, credential_ref, pricing, created_at)
      VALUES ('fa4e0000-0000-4000-8000-000000000001', 'fake', 'Built-in fake (offline)', NULL, '[]', 'local', 'local_only', NULL, NULL, '2026-01-01T00:00:00.000Z');
    `,
  },
  {
    version: 4,
    name: "mcp_host",
    sql: `
      -- Transport configs contain only explicit non-secret literals and credential references.
      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL UNIQUE,
        config_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE mcp_tool_policies (
        server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        tool_id TEXT NOT NULL,
        schema_hash TEXT NOT NULL CHECK (length(schema_hash) = 64),
        config_digest TEXT NOT NULL CHECK (length(config_digest) = 64),
        classification TEXT NOT NULL CHECK (classification IN ('unknown','read_only','mutating')),
        PRIMARY KEY (server_id, tool_id)
      ) STRICT;
    `,
  },
  {
    version: 5,
    name: "patch_review",
    sql: `
      CREATE TABLE patch_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        patch_id TEXT NOT NULL,
        revision_number INTEGER NOT NULL,
        view_json TEXT NOT NULL,
        UNIQUE(patch_id, revision_number)
      ) STRICT;
      CREATE INDEX patch_revisions_session ON patch_revisions(session_id, patch_id, revision_number);
      CREATE TABLE review_comments (
        id TEXT PRIMARY KEY NOT NULL,
        revision_id TEXT NOT NULL REFERENCES patch_revisions(id) ON DELETE RESTRICT,
        comment_json TEXT NOT NULL
      ) STRICT;
      CREATE INDEX review_comments_revision ON review_comments(revision_id, id);
    `,
  },
  {
    version: 6,
    name: "plan_code_workflow",
    sql: `
      CREATE TABLE workflow_plans (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        plan_id TEXT NOT NULL,
        revision_number INTEGER NOT NULL CHECK (revision_number > 0),
        view_json TEXT NOT NULL,
        UNIQUE(plan_id, revision_number)
      ) STRICT;
      CREATE INDEX workflow_plans_session ON workflow_plans(session_id, plan_id, revision_number);
      CREATE TABLE workflow_approvals (
        id TEXT PRIMARY KEY NOT NULL,
        plan_revision_id TEXT NOT NULL REFERENCES workflow_plans(id) ON DELETE RESTRICT,
        record_json TEXT NOT NULL
      ) STRICT;
      CREATE INDEX workflow_approvals_plan ON workflow_approvals(plan_revision_id);
      CREATE TABLE workflow_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        plan_revision_id TEXT NOT NULL REFERENCES workflow_plans(id) ON DELETE RESTRICT,
        approval_id TEXT NOT NULL UNIQUE REFERENCES workflow_approvals(id) ON DELETE RESTRICT,
        task_json TEXT NOT NULL
      ) STRICT;
      CREATE INDEX workflow_tasks_session ON workflow_tasks(session_id, id);
    `,
  },
  {
    version: 7,
    name: "readonly_reviewer",
    sql: `
      CREATE TABLE reviewer_reviews (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        review_json TEXT NOT NULL,
        identity_hash TEXT NOT NULL
      ) STRICT;
      CREATE INDEX reviewer_reviews_session ON reviewer_reviews(session_id,id);
      CREATE TABLE reviewer_findings (
        id TEXT PRIMARY KEY NOT NULL,
        review_id TEXT NOT NULL REFERENCES reviewer_reviews(id) ON DELETE RESTRICT,
        finding_json TEXT NOT NULL,
        identity_hash TEXT NOT NULL,
        initial_verification TEXT NOT NULL CHECK(initial_verification IN ('unverified','supported'))
      ) STRICT;
      CREATE INDEX reviewer_findings_review ON reviewer_findings(review_id,id);
    `,
  },
  {
    version: 8,
    name: "bounded_orchestration",
    sql: `
      CREATE TABLE orchestration_runs (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        patch_id TEXT NOT NULL UNIQUE,
        run_json TEXT NOT NULL,
        identity_hash TEXT NOT NULL
      ) STRICT;
      CREATE INDEX orchestration_runs_session ON orchestration_runs(session_id,id);
      CREATE TABLE orchestration_approvals (
        id TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL REFERENCES orchestration_runs(id) ON DELETE RESTRICT,
        phase TEXT NOT NULL CHECK(phase IN ('plan','edits')),
        record_json TEXT NOT NULL
      ) STRICT;
      CREATE INDEX orchestration_approvals_run ON orchestration_approvals(run_id,phase);
    `,
  },
  {
    version: 9,
    name: "scoped_context_evidence",
    sql: `
      CREATE TABLE context_snapshots (
        id TEXT PRIMARY KEY NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
        snapshot_digest TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        identity_hash TEXT NOT NULL,
        UNIQUE(session_id, snapshot_digest)
      ) STRICT;
      CREATE TABLE context_documents (
        snapshot_id TEXT NOT NULL REFERENCES context_snapshots(id) ON DELETE RESTRICT,
        path TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        source_text TEXT NOT NULL,
        PRIMARY KEY(snapshot_id,path)
      ) STRICT;
      CREATE TABLE context_evidence (
        id TEXT PRIMARY KEY NOT NULL,
        snapshot_id TEXT NOT NULL REFERENCES context_snapshots(id) ON DELETE RESTRICT,
        path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('file','chunk')),
        item_json TEXT NOT NULL,
        identity_hash TEXT NOT NULL
      ) STRICT;
      CREATE INDEX context_evidence_scope ON context_evidence(snapshot_id,kind,path,start_line,id);
      CREATE TABLE context_symbols (
        snapshot_id TEXT NOT NULL REFERENCES context_snapshots(id) ON DELETE RESTRICT,
        name_key TEXT NOT NULL,
        evidence_id TEXT NOT NULL REFERENCES context_evidence(id) ON DELETE RESTRICT,
        PRIMARY KEY(snapshot_id,name_key,evidence_id)
      ) STRICT;
      CREATE VIRTUAL TABLE context_fts USING fts5(evidence_id UNINDEXED,snapshot_id UNINDEXED,body,symbols,tokenize='unicode61');
    `,
  },
]);

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
