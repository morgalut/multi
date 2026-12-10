# ADR 0001 — Language split

- Status: **accepted** by the user (project owner) on 2026-12-08 as part of Stage 00 acceptance.
- Date: 2026-12-08
- Context refs: DESIGN.md §2.1, §2.2, §2.3; AGENTS.md "Keep TypeScript and Rust mandatory, Python optional, Go deferred"; evidence `docs/feasibility/vscode.md`

## Context

Agent Studio is a VS Code extension with a long-running agent runtime (network/SDK heavy) and a set of safety-critical native operations (process trees, OS isolation, path handling, patch validation/application). The VS Code extension host runs on VS Code's bundled Electron Node; on the reference machine that is Electron 43.8.9 / Node 24.22.1 / ABI 148, while the system Node is 22.22.1 / ABI 127 [EXEC, feasibility §1].

## Decision

| Component | Language / runtime | Ships in VSIX? |
|---|---|---|
| Extension (UI, commands, editor adapters, SecretStorage, webviews) | TypeScript on the VS Code extension host | yes |
| Agent runtime worker (sessions, workflow/DAG, model gateway, MCP client, persistence owner) | TypeScript, run as a separate process on VS Code's bundled Electron Node (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`) | yes, as bundled JS |
| Native core broker (policy authority, sandbox, process supervision, filesystem/patch ops) | Rust, a standalone **executable** per platform target (not a Node `.node` addon) | yes, platform-specific VSIX |
| Rich UI (sidebar, findings, events) | React + TypeScript in webviews, only where native VS Code UI is insufficient | yes |
| Offline evaluation / statistics / optional local ML | Python, pinned venv | **no** — not a runtime prerequisite |
| Remote multi-user worker service | Go | **deferred**; no measured need |

## Evidence

- [EXEC] A worker forked from the extension host with `process.execPath` and `ELECTRON_RUN_AS_NODE=1` runs on the bundled Node (24.22.1, Electron 43.8.9), completes a versioned handshake and request/response — so no system Node is required for the shipped VSIX (feasibility §3.2).
- [EXEC] `vsce package --target linux-x64` included a placeholder native binary under `bin/linux-x64/` with its exec bit preserved; it installs into a clean profile (feasibility §3.3).
- [EXEC] Electron ABI (148) differs from the system Node ABI (127). A Rust Node addon would need to be rebuilt per Electron ABI for every VS Code release; a separate executable avoids ABI coupling and keeps the trusted broker out of the extension-host address space.
- [EXEC] Electron `utilityProcess` is not available to extensions (`require('electron').utilityProcess === undefined` in the extension host), so the worker uses `child_process`.
- [DOC] Platform-specific VSIX targets: https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platformspecific-extensions

## Consequences

- Positive: one runtime language for the async/network-heavy parts; memory-safe native code for privileged operations; no system Node/Python install for users; the native core can be fuzzed and adversarially tested on its own.
- Negative: one VSIX per platform target; Rust cross-compilation and signing per target; protocol versioning between three processes (ADR 0003).
- Risks / fail-closed rules:
  - Local VSIX install did **not** enforce `TargetPlatform` in VS Code 1.147.0 [EXEC]. At activation, verify a bundled binary manifest (platform, arch, sha256, protocol version) and **disable all execution features** on mismatch or missing binary.
  - Bundled Node version follows VS Code releases; the runtime must not depend on Node features newer than the minimum supported VS Code's Electron Node. Pin `engines.vscode` to the minimum tested version.
  - Remote/WSL/web extension hosts are unsupported for execution until tested.
- Tooling: pnpm workspace is the planned TS toolchain; pnpm is **not installed** on the reference machine (corepack 0.24.0 present, not enabled). Stage 01 must document installation (e.g. a pinned `packageManager` field + corepack) without global changes being made by agents.

## Alternatives considered

- Native code as a Node addon (napi-rs): rejected — Electron ABI coupling, crash takes down the extension host, weaker privilege separation.
- Runtime inside the extension host (no worker): rejected for v1 — a runaway agent loop or SDK crash would stall the UI; process boundary also enables crash recovery. Kept as a possible simplification only with measured evidence.
- Python or Go runtime: rejected — would require shipping another interpreter/toolchain; no measured need.
