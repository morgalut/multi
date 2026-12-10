# ADR 0006 — Local storage

- Status: **accepted** by the user (project owner) on 2026-12-08 as part of Stage 00 acceptance.
- Date: 2026-12-08
- Stage: 00 (discovery), part C
- Evidence: [docs/feasibility/dependencies.md §5](../feasibility/dependencies.md), `prototypes/sdk-probe/sqlite-probe.mjs`

## Context

DESIGN §2.2/§3.3: one runtime-owned SQLite DB (WAL, FTS5, FK constraints, migrations, explicit transactions); workflow change + event in one transaction; large blobs outside the DB with integrity hashes; native broker owns receipts and the apply journal in separate private storage; credentials in SecretStorage only. The runtime runs inside VS Code's Electron-hosted Node (extension host or a bundled worker launched with the VS Code runtime), not system Node, so a native addon must match Electron's ABI on every platform.

Driver options and findings:

| Option | Finding (2026-12-08) |
|---|---|
| `node:sqlite` (built-in) | Works in VS Code 1.147.0 / Electron 43.8.9 / Node 24.22.1: WAL, FTS5, FK, transactions and rollback all pass (probe exit 0, SQLite 3.53.4). Also works on system Node 22.22.1 (SQLite 3.46.1) with an ExperimentalWarning. Node docs: "Stability: 1.2 - Release candidate", RC since v24.15.0, unflagged since v22.13.0 (https://nodejs.org/docs/latest-v24.x/api/sqlite.html). No native build or per-platform binaries. Synchronous API. |
| `better-sqlite3@13.2.0` (MIT) | Native addon; requires Electron-ABI binaries per OS/arch; README says prebuilts exist for "major platforms/architectures" but does not mention Electron. Not built or tested here. |
| `sql.js@1.17.0` (MIT, wasm) | Default build: `no such module: fts5` in both runtimes (probe). Also in-memory with manual file export — weak durability. Rejected. |

## Decision (proposed)

1. **Runtime DB driver: `node:sqlite` (`DatabaseSync`)** behind a persistence port (`packages/runtime/src/persistence/`); no SQLite import in domain code. At startup the runtime checks: `node:sqlite` importable, `sqlite_version()` ≥ a pinned minimum, `ENABLE_FTS5` in `pragma_compile_options`, `journal_mode=WAL` accepted. If any check fails, persistence is **unavailable and the extension fails closed** (no silent in-memory fallback for workflow state).
2. Connection settings: `PRAGMA journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout`, `synchronous=FULL` (or NORMAL only after a recorded durability decision), `allowExtension: false`, `defensive: true` where supported. Mutations via `BEGIN IMMEDIATE` and a single writer in the runtime. Migrations: ordered, versioned SQL files recorded in `schema_migrations`, forward-only, tested from empty and from each prior version.
3. Synchronous driver must not block the extension host UI thread: run the DB in the runtime worker (DESIGN §2.1), not in the extension host main thread.
4. **Fallback (only if node:sqlite proves unavailable on a supported platform/VS Code floor):** `better-sqlite3` with verified Electron-ABI prebuilt binaries packaged per platform VSIX — requires a new ADR revision and packaging verification at stage 12.
5. **Native core:** separate private storage owned only by the Rust broker for receipts and the apply journal. Default proposal: append-only, length-prefixed, checksummed journal file with fsync per DESIGN §4.3; `rusqlite 0.43.0` with `bundled` is the alternative if indexed queries are needed. The runtime never opens this store; outcomes are mirrored as runtime events.
6. **Blobs:** content-addressed files under the extension's global/workspace storage directory with SHA-256 integrity, atomic write (temp + rename), quotas and GC of unreferenced blobs.
7. **Credentials:** VS Code SecretStorage only (ADR 0005); DB stores references.

## Alternatives

- better-sqlite3 as primary: mature, fast, but native ABI/packaging burden for every platform and Electron upgrade. Kept as fallback.
- sql.js/wasm: no FTS5 in default build, weak durability. Rejected.
- Custom wasm SQLite build with FTS5 + OPFS/file VFS: more complexity, unproven in Node/Electron. Not pursued.
- Shared DB between runtime and Rust core: violates "one storage owner per database". Rejected.

## Consequences

- No native Node addon for storage; simpler platform VSIX packaging.
- Depends on `node:sqlite` remaining available in VS Code's Electron; its stability level is "Release candidate" (not "Stable") — API changes are possible across Node majors. Pin behaviour with conformance tests; re-run the probe on each VS Code engine bump.
- SQLite version is whatever Electron's Node bundles (3.53.4 on 1.147.0; 3.46.1 on system Node 22.22.1); SQL must target the pinned minimum.
- Unknown: availability on the VS Code 1.146 floor, Windows/macOS builds, and remote extension hosts (VS Code Server Node). Each must be probed before being declared supported.

## Amendment (2026-12-08, Stage 01 review R-01) — proposed

The "single writer in the runtime" rule is enforced by the database itself, not by an extension lock file. The runtime opens its DB with `PRAGMA locking_mode=EXCLUSIVE` (set before the first WAL access) and immediately runs `BEGIN EXCLUSIVE; COMMIT`, so it holds SQLite's exclusive lock for the connection's whole lifetime. A second opener (another process or another connection in the same process) fails with SQLITE_BUSY → `CONFLICT` → worker exit 75. The OS releases the lock when the owner's process dies, so there is no stale-lock recovery and no window in which two owners coexist.

Evidence: a probe under VS Code 1.147.0's Electron Node showed a second process refused while the lock was held, a same-process second connection refused, and the lock acquired immediately after the holder was killed with SIGKILL. Covered by `packages/runtime/test/review-fixes.test.ts`, the R-01 case in `packages/runtime/test/integration/worker-process.test.ts`, and `apps/vscode-extension/test/integration/worker-bundle.test.ts`.

Consequence: no other connection can read the DB while a runtime owns it (exclusive mode also blocks readers), so external inspection requires stopping the runtime. Network filesystems with unreliable POSIX locks are unsupported for the session DB, which lives in local VS Code global storage.

## Evidence

- `node prototypes/sdk-probe/sqlite-probe.mjs` → exit 0, Node 22.22.1, SQLite 3.46.1, `journalMode: "wal"`, `ENABLE_FTS5`, FTS5 MATCH `["a.ts"]`, `fkEnforced: true`, `eventCountAfterRollback: 1`; stderr ExperimentalWarning.
- `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code prototypes/sdk-probe/sqlite-probe.mjs` → exit 0, Electron 43.8.9, Node 24.22.1, SQLite 3.53.4, same results, no warning.
- `node prototypes/sdk-probe/mcp-probe.mjs` (both runtimes) → sql.js `FAILED: no such module: fts5`.
