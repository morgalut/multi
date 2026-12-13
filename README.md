# Agent Studio

A review-first VS Code extension with PLAN, CODE, ORCHESTRATOR and REVIEWER modes, local/cloud model connections, scoped context and explicit patch approvals. This is a development candidate; verified execution support is local Linux x64.

## Choose your environment

| Computer / environment | Installation status |
|---|---|
| Local Linux x64 desktop, one trusted Git folder | Verified; use the instructions below. |
| Linux ARM64, Windows, macOS | No compatible native package; not supported by this candidate. |
| WSL, Remote SSH, containers, Codespaces, virtual machines | Unverified; a Linux guest alone does not establish sandbox support. |
| Browser VS Code / multi-root workspace | Unsupported. |
| Headless Linux x64 build machine | Source/package checks can run with the required toolchain and permissions; editor E2E needs a display. |

The package is **not a universal installer**. Use a verified local Linux x64 machine for the working application. Other platforms need their own tested native isolation adapter; changing the VSIX target does not supply one. See [supported environments](docs/PLATFORMS.md).

## Build and install on Linux x64

1. Check `uname -sm` reports Linux and `x86_64`. Install Git, Node.js **22.22.1**, Rust **1.100.1** through rustup, and desktop VS Code (verified **1.147.0**). Native execution needs distro-managed `/usr/bin/bwrap`, static BusyBox and successful namespace/seccomp probes; see [Development](docs/DEVELOPMENT.md) and [isolation prerequisites](docs/feasibility/isolation.md). Unsupported isolation leaves execution disabled.
2. Clone the tested branch:
   ```sh
   git clone --branch agent-studio-completion https://github.com/morgalut/multi.git
   cd multi
   ```
3. Install locked dependencies, fetch Rust dependencies once, then build:
   ```sh
   ./scripts/pnpm.sh install --frozen-lockfile
   cargo fetch --locked
   node apps/vscode-extension/scripts/build.mjs --release
   node apps/vscode-extension/scripts/release-artifacts.mjs
   ```
   Initial dependency installation needs network access; release Cargo builds use the fetched cache offline. Keep both lockfiles unchanged.
4. Verify the checksum and install:
   ```sh
   cd apps/vscode-extension
   sha256sum --check agent-studio-vscode-linux-x64.vsix.sha256
   code --install-extension agent-studio-vscode-linux-x64.vsix
   cd ../..
   ```
   With an existing reviewed VSIX, use **Extensions: Install from VSIX...** instead; building is optional. The installed extension uses VS Code's Node runtime, so Node/Rust are build tools, not separate installed-app services.
5. Open a disposable, trusted, single-folder Git project, then **Agent Studio** in the activity bar. Start with the offline fake model in **PLAN**. For a real model, run **Agent Studio: Add Model Connection**, then **Select Model**. Enter credentials through the application; never commit keys. No API key is required for the offline check.
6. Use CODE/ORCHESTRATOR to propose scratch edits. Review the diff and approve the exact revision before applying it to original files. REVIEWER stays read-only.

Mode/model changes affect future actions. Active jobs retain their approved settings; changed plan budgets require a new plan approval. Native memory/CPU limits are not live VS Code settings. If a control reports stale or unknown state, inspect the retained timeline and reopen it rather than repeatedly submitting it.

## Verify

Run checks sequentially to limit memory use:

```sh
./scripts/pnpm.sh typecheck
./scripts/pnpm.sh lint
./scripts/pnpm.sh -r --workspace-concurrency=1 run test
cargo test --workspace --locked --offline
./scripts/pnpm.sh test:integration
./scripts/pnpm.sh test:e2e
node apps/vscode-extension/scripts/install-smoke.mjs
```

Desktop tests open disposable VS Code windows and require working native isolation. Ordinary tests use fixtures; paid provider tests are opt-in. For persistent HTML/log results, run `node scripts/ci.mjs --checks`, `--release`, then `--desktop` with pnpm **12.26.0** available on PATH. Process/IPC restrictions in an outer command sandbox can block these checks; use its normal approval flow for a permitted host run.

If startup fails, inspect **Output → Agent Studio**. `EPERM`/unsupported protocol descriptors point to execution-environment permissions; another window owning the database requires closing that instance. VS Code's SDK-receipt warning has a separate [investigation and tested workaround](docs/reviews/EDITOR-WARNINGS-2026-12-13.md). Never bypass containment to make execution start.

Uninstall: `code --uninstall-extension agent-studio-dev.agent-studio-vscode`. Local session data is retained separately; follow [Recovery](docs/RECOVERY.md) for deliberate backup/removal.

See [installation](docs/INSTALL.md), [current status](docs/STATUS.md) and [latest release/editor verification](docs/reviews/VERIFICATION-UNBLOCK-2026-12-13.md). External account harnesses remain disabled; the independent local-model quality failure is documented and is not a validated default.
