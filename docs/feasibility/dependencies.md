# Stage 00 — Dependency, SDK and storage feasibility (part C)

Status: **proposed** (not accepted; human review required)
Date checked: 2026-12-08
Agent: Claude (claude-opus-5-5) via Claude Code, Stage 00 part C
Workspace: `/home/mor/Desktop/multi` (not a Git repository at time of check)

Related ADRs: [0002 SDK versions](../adr/0002-sdk-versions.md), [0005 authentication](../adr/0005-authentication.md), [0006 storage](../adr/0006-storage.md), [0007 license](../adr/0007-license.md).

## 1. Environment (local command output)

| Item | Value | Source |
|---|---|---|
| System Node | 22.22.1 (bundled SQLite 3.46.1) | `node -e 'console.log(process.versions.node, process.versions.sqlite)'` |
| npm | 9.2.0 | task environment |
| pnpm | not installed | task environment |
| rustc / cargo | 1.100.1 | task environment |
| Python | 3.14.4 | task environment |
| VS Code | 1.147.0, commit `8a14f0cc1b08d531eb83255ea3764ae22aa932b5`, x64 | `code --version` |
| VS Code Electron | 43.8.9 | `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code sqlite-probe.mjs` (`process.versions.electron`) |
| VS Code Electron Node | 24.22.1 (bundled SQLite 3.53.4) | same probe (`process.versions.node`, `process.versions.sqlite`) |

Caveat: the Electron Node version was read by running the VS Code binary with `ELECTRON_RUN_AS_NODE=1`; the extension host process is assumed (not proven here) to use the same Node build. Another Stage 00 agent owns the authoritative extension-host / bundled-worker determination. Remote extension hosts (SSH/WSL/containers) run the VS Code Server's own Node — **unknown**, not checked.

## 2. Registry queries (commands run 2026-12-08)

```
npm view <pkg> version license dist-tags --json        # all npm packages below
npm view <pkg>@latest engines --json; npm view <pkg> time.modified
npm view @modelcontextprotocol/{sdk,client,server,core} version dist-tags peerDependencies dependencies engines license --json
npm view @modelcontextprotocol/client time --json
npm view typescript@7.0.2 bin optionalDependencies dependencies main --json
npm view typescript-eslint version peerDependencies --json
cargo search <crate> --limit 1 ; cargo info [-v] <crate>
```

All exited 0. Raw results are summarised in the table in §3; registry data can change after this date.

## 3. Candidate version table (proposed pins)

"Latest" = registry `latest` dist-tag on 2026-12-08. "Proposed pin" = exact version to put in lockfiles at stage 01 (recheck before pinning).

### TypeScript / Node (npm)

| Package | Latest (publish/modified date) | Proposed pin | License (registry field) | Engines (registry) | Notes |
|---|---|---|---|---|---|
| `@modelcontextprotocol/client` (MCP TS SDK **v2**) | 2.5.0 (2026-12-08T15:40Z) | **2.4.0** | Apache-2.0 (LICENSE text: MIT→Apache-2.0 transition, see ADR 0007) | node >=20 | 2.5.0 is <24 h old; pin 2.4.0 (2026-10-23) and reassess at stage 04. Deps: `@modelcontextprotocol/core`, zod ^4.2.0, jose, cross-spawn, eventsource, pkce-challenge, @opentelemetry/api |
| `@modelcontextprotocol/core` | 2.5.0 | 2.4.0 (transitive, must match client) | Apache-2.0 | node >=20 | Do not mix with v1 |
| `@modelcontextprotocol/sdk` (MCP **v1**, legacy) | 1.32.2 (2026-10-23) | **not used** | MIT | node >=18 | Legacy line; see §4 |
| `zod` | 4.6.7 | 4.6.7 | MIT | — | Satisfies MCP v2 `^4.2.0`, openai/anthropic peer `^3.25 \|\| ^4.0` |
| `@vscode/test-electron` | 3.1.0 | 3.1.0 | MIT | node >=22 | |
| `@vscode/test-cli` | 0.0.15 | 0.0.15 | MIT | node >=22 | Pulls mocha ^11.7.6, c8 |
| `@vscode/vsce` | 4.1.1 (`next` 4.1.2-5) | 4.1.1 | MIT | node >=22 | |
| `@types/vscode` | 1.146.0 (2026-11-11) | 1.146.0 | MIT | — | No 1.147 typings published; engine floor `^1.146.0` (see ADR 0002) |
| `typescript` | 7.0.2 (`latest`); 6.0.3 (2026-04-16) | **6.0.3** | Apache-2.0 | 6.x: node >=16.20.0 (7.0.2 registry) | 7.0.2 ships per-platform native binaries, `bin` has only `tsc` (no `tsserver`); `typescript-eslint@8.75.0` peer is `>=4.8.4 <6.1.0`. Pin 6.0.3; evaluate 7.x separately |
| `esbuild` | 0.28.2 | 0.28.2 | MIT | node >=18 | Native platform binary via optional deps |
| `vitest` | 5.1.2 | 5.1.2 | MIT | node ^22.12.0 \|\| ^24 \|\| >=26 | Peer `vite` ^6.4\|^7\|^8 (vite 8.4.2, MIT); domain/runtime unit tests only, not extension-host E2E |
| `@types/node` | 26.6.11 | match bundled runtime Node major (24.x) — exact pin at stage 01 | MIT | — | Must not exceed actual Electron/worker Node APIs |
| `openai` | 7.71.0 (2026-12-05) | 7.71.0 | Apache-2.0 | node >=22.0.0 | Optional peers (ws, zod, undici, AWS/Google auth libs) — do not install unless needed |
| `@anthropic-ai/sdk` | 1.18.0 (2026-12-07) | 1.18.0 | Apache-2.0 | — | Peer zod ^3.25\|\|^4; deps standardwebhooks, json-schema-to-ts, @opentelemetry/api |
| `@google/genai` | 3.8.0 (2026-12-08) | 3.8.0 | Apache-2.0 | node >=22.0.0 | Deps include google-auth-library, protobufjs, ws, p-retry — heavier; recheck at stage 03 |
| Ollama | `ollama` npm 0.6.4 (MIT) exists | **no package** — plain `fetch` HTTP adapter | n/a | — | Use runtime's own HTTP client against an explicitly allowlisted localhost endpoint (native `/api/*` or OpenAI-compatible endpoint via the OpenAI-compatible adapter). Ollama API docs **not re-verified today** — verify at stage 03 |
| `better-sqlite3` | 13.2.0 (2026-11-14) | **fallback only, not pinned** | MIT | node >=22 | Native addon; needs Electron-ABI binary per platform. README (https://github.com/WiseLibs/better-sqlite3, fetched 2026-12-08): "Prebuilt binaries are available for major platforms/architectures." — README did not mention Electron |
| `sql.js` | 1.17.0 | **rejected** | MIT | — | Local probe: default build fails `CREATE VIRTUAL TABLE ... USING fts5` with `no such module: fts5` |

Versions 2.5.0/3.8.0/7.71.0 etc. published within days of this check should be treated as "fresh"; ADR 0002 policy is to pin with lockfile and let a human accept upgrades.

### Rust (crates.io via `cargo search` / `cargo info`)

| Crate | Latest | Proposed pin | License | MSRV (rust-version) | Notes |
|---|---|---|---|---|---|
| `serde` | 1.0.229 | 1.0.229 (`derive`) | MIT OR Apache-2.0 | 1.56 | |
| `serde_json` | 1.0.157 | 1.0.157 | MIT OR Apache-2.0 | 1.71 | |
| `rusqlite` | 0.43.0 | 0.43.0 with `bundled` (`default-features = false` to drop `ffi-sqlite-wasm-rs`; verify at stage 02) | MIT | 1.89.0 | `bundled = [libsqlite3-sys?/bundled, modern_sqlite]`; default features are `cache, ffi-sqlite-wasm-rs`. libsqlite3-sys latest 0.40.0, MIT. Only if native journal uses SQLite (ADR 0006) |
| `tokio` | 1.54.1 | defer — add only if broker needs async IPC | MIT | 1.85 | Prefer blocking threads first (no premature dependency) |
| `rustix` | 1.1.6 | 1.1.6 (`fs`, `process`) | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | 1.65 | Candidate for handle-based fs ops; `openat2` support to be verified in stage 02 code, not checked here |
| `nix` | 0.32.0 | alternative to rustix (choose one, not both) | MIT | 1.69 | |
| `openat2` | 0.1.2 | evaluate only | (license not checked) | — | Small wrapper crate; prefer rustix if it exposes openat2 |

Rust toolchain: local rustc 1.100.1 satisfies all MSRVs above. Pin via `rust-toolchain.toml` at stage 01.

## 4. MCP TypeScript SDK v1 / v2 split

Source: https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/main/README.md (fetched 2026-12-08):

> "**This is the `main` branch: v2 of the SDK** (`@modelcontextprotocol/server`, `@modelcontextprotocol/client`), the stable release line, implementing the 2026-07-28 MCP spec."
> "**v1.x** (`@modelcontextprotocol/sdk`) lives on the `v1.x` branch and continues to receive bug fixes and security updates for at least six months after the v2 release (2026-07-27)."

Registry confirms `@modelcontextprotocol/client@2.0.0` published 2026-07-27T23:55Z. Schemas use Standard Schema ("bring Zod v4, Valibot, ArkType, or any compatible library").

**Discrepancy (unresolved):** the installed `@modelcontextprotocol/client@2.4.0` exports `LATEST_PROTOCOL_VERSION = "2025-11-25"` and `SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25","2025-06-18","2025-03-26","2024-11-05","2024-10-07"]`; the `@modelcontextprotocol/core@2.5.0` tarball (grep of `dist/`) also contains `LATEST_PROTOCOL_VERSION = "2025-11-25"`. This does not match the README's "implementing the 2026-07-28 MCP spec". Stage 04 must determine the negotiated protocol version empirically and record it; do not assume 2026-07-28 support.

**Security note for stage 04:** `@modelcontextprotocol/client/stdio` exports `DEFAULT_INHERITED_ENV_VARS = ["HOME","LOGNAME","PATH","SHELL","TERM","USER"]` and `getDefaultEnvironment`. The product must not use `StdioClientTransport`'s own process spawning for local servers (DESIGN §7 requires launch via the native sandbox with an explicit env allowlist); use a custom transport over broker-provided stdio instead.

## 5. Local probes

Location: `prototypes/sdk-probe/` (disposable; not production code). `node_modules/` removed after the run; reproduce with `npm ci --ignore-scripts` in that directory (npm 9.2.0, lockfile `package-lock.json`).

### 5.1 Install

```
cd prototypes/sdk-probe
npm install --ignore-scripts --save-exact --no-audit --no-fund @modelcontextprotocol/client@2.4.0 zod@4.6.7 sql.js@1.17.0
-> exit 0, "added 14 packages"
```

Transitive licenses observed (from installed `package.json`): cross-spawn 7.1.2 MIT, eventsource 3.0.7 MIT, eventsource-parser 3.1.1 MIT, isexe 2.0.0 ISC, jose 6.3.1 MIT, @modelcontextprotocol/client 2.4.0 Apache-2.0, @modelcontextprotocol/core 2.4.0 Apache-2.0, path-key 3.1.1 MIT, pkce-challenge 5.0.2 MIT, shebang-command 2.0.0 MIT, shebang-regex 3.0.0 MIT, sql.js 1.17.0 MIT, which 2.0.2 ISC, zod 4.6.7 MIT. No NOTICE files present.

### 5.2 `node:sqlite` probe (`sqlite-probe.mjs`)

Creates a temp DB, sets WAL, enables FKs, creates an FTS5 table and FK-constrained tables, commits a `BEGIN IMMEDIATE` transaction, runs an FTS5 MATCH, then verifies an FK violation rolls back.

| Runtime | Command | Exit | Result |
|---|---|---|---|
| System Node 22.22.1 | `node sqlite-probe.mjs` | 0 | import ok; SQLite 3.46.1; `journal_mode` → `wal`; `foreign_keys` 1; compile options include `ENABLE_FTS5`; FTS5 MATCH returned `["a.ts"]`; FK enforced; event count after rollback 1. stderr: `ExperimentalWarning: SQLite is an experimental feature and might change at any time` |
| VS Code 1.147.0 Electron 43.8.9 / Node 24.22.1 | `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code sqlite-probe.mjs` | 0 | import ok; SQLite 3.53.4; `wal`; FK 1; `ENABLE_FTS5`; FTS5 MATCH `["a.ts"]`; FK enforced; count 1. No warning observed on stderr. `node:sqlite` exports: `DatabaseSync, StatementSync, Session, constants, backup` |

Node docs (https://nodejs.org/docs/latest-v24.x/api/sqlite.html, fetched 2026-12-08): "Stability: 1.2 - Release candidate." History: added v22.5.0; "no longer behind `--experimental-sqlite` but still experimental" in v22.13.0/v23.4.0; "SQLite is now a release candidate" in v24.15.0. The `defensive` option was added in v24.12.0 and enabled by default since v24.14.0; extension loading requires `allowExtension: true` at construction (default false).

### 5.3 MCP v2 client + sql.js probe (`mcp-probe.mjs`)

| Runtime | Exit | Result |
|---|---|---|
| Node 22.22.1 | 0 | `Client`, `StreamableHTTPClientTransport`, `InMemoryTransport`, `SSEClientTransport` exported from `@modelcontextprotocol/client`; `StdioClientTransport` from `/stdio`; `zod/v4` import ok; sql.js FTS5: `FAILED: no such module: fts5` |
| Electron 43.8.9 / Node 24.22.1 | 0 | Same: client/transports import ok; zod v4 ok; sql.js FTS5 failed |

No MCP server was contacted; this only proves the import surface loads in both runtimes. Connection, auth, cancellation and schema-drift tests are stage 04.

## 6. Not done / unknowns

- better-sqlite3 was **not installed or built** (native install scripts not run). Electron-ABI prebuild availability per platform: unknown.
- Provider SDKs (openai, @anthropic-ai/sdk, @google/genai) were not installed or exercised; only registry metadata read. No network calls to providers, no logins.
- Windows/macOS: nothing executed; Electron/Node versions there assumed equal to Linux for the same VS Code release — unverified.
- VS Code 1.146.x Electron/Node version (engine floor) — not checked locally; owned by the extension-host agent.
- Crate `openat2` license, rustix `openat2` API: not checked.
- Ollama HTTP API docs not re-fetched today.
