# Agent Studio

A review-first VS Code extension with PLAN, CODE, ORCHESTRATOR and REVIEWER modes, local/cloud model connections, scoped context and explicit patch approvals. This is a development candidate; verified execution support is local Linux x64.

## Run

1. Install Git, Node.js 22.22.1, Rust 1.100.1 and desktop VS Code. Native execution also requires the verified Bubblewrap/BusyBox setup in [Development](docs/DEVELOPMENT.md); unsupported isolation leaves execution disabled.
2. Clone this repository and enter its root:
   ```sh
   git clone --branch agent-studio-completion https://github.com/morgalut/multi.git
   cd multi
   ```
3. Install the locked dependencies and build the extension:
   ```sh
   ./scripts/pnpm.sh install --frozen-lockfile
   node apps/vscode-extension/scripts/build.mjs --release
   node apps/vscode-extension/scripts/release-artifacts.mjs
   ```
4. Install the VSIX, then open a disposable, trusted, single-folder Git project:
   ```sh
   code --install-extension apps/vscode-extension/agent-studio-vscode-linux-x64.vsix
   ```
5. Open **Agent Studio** in the activity bar. Start with the offline fake model in **PLAN**. For a real model, run **Agent Studio: Add Model Connection**, then **Select Model**. Enter credentials through the application; never commit keys.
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

Desktop tests open disposable VS Code windows and require working native isolation. Ordinary tests use fixtures; paid provider tests are opt-in. For persistent HTML/log results, run `node scripts/ci.mjs --checks`, `--release`, then `--desktop` with pinned pnpm available on PATH.

See [installation](docs/INSTALL.md), [recovery](docs/RECOVERY.md), [current status](docs/STATUS.md) and [saved verification results](docs/reviews/evidence/FINAL-TEST-RESULTS.html). External account harnesses remain disabled; the independent local-model quality failure is documented and is not a validated default.
