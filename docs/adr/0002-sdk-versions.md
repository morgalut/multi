# ADR 0002 — SDK and toolchain versions

- Status: **accepted** by the user (project owner) on 2026-12-08 as part of Stage 00 acceptance.
- Date: 2026-12-08
- Stage: 00 (discovery), part C
- Evidence: [docs/feasibility/dependencies.md](../feasibility/dependencies.md), `prototypes/sdk-probe/`

## Context

DESIGN §2.2 mandates TypeScript + Node for the extension/runtime and Rust for the native core, pinned toolchains and lockfiles. DESIGN §7 requires "the official pinned TypeScript MCP SDK" and "select a stable supported major, do not mix SDK versions". DESIGN §5 requires official provider SDKs or plain HTTP behind one gateway. VS Code 1.147.0 is installed locally; its Electron is 43.8.9 with Node 24.22.1 (local probe). `@types/vscode` latest is 1.146.0.

The MCP TypeScript SDK is split: v1 `@modelcontextprotocol/sdk` (1.32.2, MIT, legacy, maintained on `v1.x` "for at least six months after the v2 release (2026-07-27)") and v2 `@modelcontextprotocol/client` / `server` / `core` (2.5.0 latest, Apache-2.0, "the stable release line") — https://github.com/modelcontextprotocol/typescript-sdk README, fetched 2026-12-08.

## Decision (proposed)

1. **MCP:** use v2 only: `@modelcontextprotocol/client@2.4.0` (+ matching `@modelcontextprotocol/core@2.4.0`). Do not depend on `@modelcontextprotocol/sdk` (v1). 2.5.0 was published the day of this check; reassess the pin at stage 04. Do not use the SDK's `StdioClientTransport` to spawn processes (it inherits `HOME, LOGNAME, PATH, SHELL, TERM, USER` by default); local servers are launched by the native broker and connected through a custom transport.
2. **Schema library:** `zod@4.6.7` (satisfies MCP v2 `^4.2.0` and provider SDK peers `^3.25 || ^4.0`). One zod major in the tree.
3. **VS Code:** `engines.vscode: "^1.146.0"`, `@types/vscode@1.146.0` (typings must not exceed engine). Revisit the floor once the extension-host agent confirms Node/`node:sqlite` availability for 1.146.x.
4. **Build/test tooling:** `typescript@6.0.3` (not 7.0.2: 7.x ships native binaries with `tsc` only and `typescript-eslint@8.75.0` requires `<6.1.0`), `esbuild@0.28.2`, `vitest@5.1.2` for pure TS unit tests, `@vscode/test-cli@0.0.15` + `@vscode/test-electron@3.1.0` for extension-host E2E, `@vscode/vsce@4.1.1` for packaging. `@types/node` major matches the bundled runtime Node (24.x on VS Code 1.147).
5. **Providers (stage 03, behind the gateway port):** `openai@7.71.0`, `@anthropic-ai/sdk@1.18.0`, `@google/genai@3.8.0` — install only when the adapter is built; recheck versions then. Ollama via the runtime's own `fetch`-based HTTP adapter (no `ollama` package).
6. **Rust:** `serde 1.0.229`, `serde_json 1.0.157`, `rustix 1.1.6` (fs/process) — or `nix 0.32.0`, not both; `rusqlite 0.43.0` with `bundled` only if ADR 0006 option is chosen; `tokio` deferred until a measured need. Toolchain pinned via `rust-toolchain.toml` (local: 1.100.1; max MSRV in set: rusqlite 1.89.0).
7. **Package manager:** DESIGN requires pnpm; pnpm is **not installed** locally. Stage 01 must pin a pnpm version (e.g. via `packageManager` + corepack) after human approval to install it. Lockfiles committed; upgrades are explicit, reviewed changes.

## Alternatives

- MCP v1 (`@modelcontextprotocol/sdk@1.32.2`): mature, MIT, but legacy with a bounded support window; would force a migration mid-project. Rejected.
- MCP v2 latest 2.5.0: acceptable after a cooling period; not chosen today only because it is <24 h old.
- TypeScript 7.0.2: faster native compiler, but lint ecosystem incompatibility (peer range) and missing `tsserver`/JS API in package bin; revisit later.
- Lower VS Code engine floor (e.g. older LTS-like versions): increases reach but `node:sqlite` and Node ≥22 assumptions become unverified; rejected until data exists.

## Consequences

- Single MCP major and single zod major; any MCP v2 minor upgrade requires rerunning stage 04 conformance tests.
- **Open discrepancy:** MCP v2 2.4.0/2.5.0 code reports `LATEST_PROTOCOL_VERSION = "2025-11-25"` while README claims 2026-07-28 spec support; stage 04 must record the actually negotiated version.
- Several pins are days old (openai, anthropic, genai); expect re-pinning at stage 03.
- Engine floor 1.146 excludes older VS Code installs.

## Evidence

- `npm view ... --json`, `cargo search`, `cargo info -v` outputs on 2026-12-08 (summarised in dependencies.md §2–3).
- `prototypes/sdk-probe/mcp-probe.mjs`: v2 client import surface OK under Node 22.22.1 and Electron 43.8.9/Node 24.22.1 (exit 0 both).
- MCP README: https://github.com/modelcontextprotocol/typescript-sdk (raw README fetched 2026-12-08).
