# Development guide

Supported development platform (verified): Linux x64, VS Code 1.147.0 (Electron Node 24.22.1), system Node ≥ 22.13 (tested 22.22.1), Rust 1.100.1 (pinned in `rust-toolchain.toml`).

## Toolchain

- **pnpm 12.26.0** is pinned in `package.json#packageManager`. It is not installed globally; run it through `./scripts/pnpm.sh` (wraps `npx --yes pnpm@12.26.0`). corepack 0.24 cannot launch pnpm 12 on this host.
- Rust via rustup honoring `rust-toolchain.toml`.

## Commands

| Purpose | Command |
|---|---|
| Install (from lockfile) | `./scripts/pnpm.sh install --frozen-lockfile` |
| Build all TS packages + extension bundle | `./scripts/pnpm.sh build` |
| Typecheck | `./scripts/pnpm.sh typecheck` |
| Lint | `./scripts/pnpm.sh lint` |
| Unit tests (TS) | `./scripts/pnpm.sh test` |
| Integration tests (worker process, real SQLite file) | `./scripts/pnpm.sh test:integration` |
| VS Code E2E (opens VS Code windows; no xvfb required if a display exists) | `./scripts/pnpm.sh test:e2e` |
| Regenerate JSON Schemas from contracts | `./scripts/pnpm.sh schemas:generate` |
| Rust format / lint / test | `cargo fmt --all -- --check` · `cargo clippy --workspace --all-targets -- -D warnings` · `cargo test --workspace` |
| Dev VSIX with native broker (Linux x64, never published) | `./scripts/pnpm.sh --filter agent-studio-vscode run package` → builds and hashes the native core and shim before packaging `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix` |

## Running the dev extension

1. `./scripts/pnpm.sh install --frozen-lockfile && ./scripts/pnpm.sh build`
2. Install the dev VSIX: `code --install-extension apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`.
3. Open the **Agent Studio** activity bar view. The model is still the offline fake provider. Stage 02 adds a palette command for a JSON argv list; it requires a clean, trusted, single-folder local Git workspace, Linux x64, a verified native package, root-protected Bubblewrap and static BusyBox runtime files, a successful profile probe, and one explicit approval per command. Commands run in a disposable private snapshot with no network or original workspace mount. The runtime provides a limited set of BusyBox applets plus files in the approved snapshot; host `/usr` tools are not exposed. Other environments refuse execution.

## Repository layout (Stages 01–02)

`packages/contracts` (frozen v1 and additive v2 contracts, frame codec) · `protocols/` (spec, generated JSON Schemas, shared TS/Rust fixtures) · `packages/runtime` (domain, ports, fake model, node:sqlite persistence, fd-3 worker and private safety adapter) · `apps/vscode-extension` (activation, webview view, approval command, output channels, worker launcher) · `crates/native-core` (Rust v1 fake broker plus Linux x64 v2 snapshot, receipt and Bubblewrap execution path).

## Notes

- Dependency install scripts are denied (`allowBuilds` in `pnpm-workspace.yaml`); approve new ones explicitly.
- Keybindings: `ctrl+alt+a` then `p`/`c`/`o`/`r` (modes) or `m` (mode picker); `cmd+alt+a` on macOS. Status bar item opens the picker.
- Runtime DB: VS Code global storage `sessions/<sha256(folder URI)>.db`. The runtime holds SQLite's exclusive lock for its whole lifetime, so exactly one window writes a workspace DB; a second window's runtime exits 75 and the extension explains why. The OS releases the lock when the process dies (no stale locks). Restricted Mode does not start the runtime.
- Compatibility: new events are checked against the 64 KiB frame limit before commit. A database from the old writer can still contain an oversized event that blocks replay with an explicit size error. Preserve that database; lossless recovery is pending [ADR 0009](adr/0009-legacy-event-recovery.md). Cross-connection mutation retries remain disabled pending [ADR 0008](adr/0008-durable-mutation-identity.md).
- Stage 02 limits: one command per native broker instance; only the scratch root is accepted as cwd; command output is capped at 8 KiB by the extension; Linux per-process limits are active but aggregate cgroup limits are unavailable. The native broker fsyncs a checksummed evidence journal and a separate head checkpoint inaccessible to the sandbox. This detects sandbox-command tampering but not another same-account process changing both files. Seccomp and aggregate cgroup limits remain unimplemented, and the Stage 02 gate is not accepted.
