# Stage 02 — Codex continuation report

Stage / task ID: 02 / Native safety broker
Status: blocked; same-account journal rollback remains unresolved under immutable-evidence requirements
Base commit / workspace: `f2526278a6d63606c33d111e54e72ad7d1b9f420` (`main`) plus the authorized Stage 01 working-copy baseline. Changes remain uncommitted in `/home/mor/Desktop/multi`.

## Summary and requirements covered

Implemented an additive v2 native safety protocol and manual approval workflow while retaining the v1 fake broker as the default compatibility path. The sandbox exposes only a root-protected static BusyBox binary, exact shim loader libraries, and the scratch snapshot; it does not bind the host `/usr` tree. A successful v2 action was approved and executed under this profile. Receipt replay was rejected and the original workspace remained unchanged. The journal checkpoint detects sandbox-command corruption and truncation, but another same-account process can delete or roll back both files. That remains unresolved under the immutable-evidence invariant. See [Claude feedback](STAGE-02-CLAUDE-FEEDBACK.md) and [ADR 0010](../adr/0010-scoped-execution-runtime.md).

## Changed paths and key decisions

Modified: `.gitignore`; `Cargo.lock`; `apps/vscode-extension/package.json`; `apps/vscode-extension/scripts/build.mjs`; `apps/vscode-extension/src/extension.ts`; `apps/vscode-extension/src/handshake.ts`; `apps/vscode-extension/src/rpc-client.ts`; `apps/vscode-extension/src/session-controller.ts`; `apps/vscode-extension/src/storage.ts`; `apps/vscode-extension/src/studio.ts`; `apps/vscode-extension/src/worker-launcher.ts`; `apps/vscode-extension/test/integration/worker-bundle.test.ts`; `apps/vscode-extension/test/unit/handshake.test.ts`; `apps/vscode-extension/test/unit/helpers.ts`; `apps/vscode-extension/test/unit/rpc-client.test.ts`; `apps/vscode-extension/test/unit/session-controller.test.ts`; `apps/vscode-extension/test/unit/storage.test.ts`; `crates/native-core/Cargo.toml`; `crates/native-core/src/bin/agentstudio-core.rs`; `crates/native-core/src/lib.rs`; `crates/native-core/tests/core_process.rs`; `docs/DEVELOPMENT.md`; `docs/STATUS.md`; `docs/adr/0006-storage.md`; `docs/adr/README.md`; `eslint.config.mjs`; `packages/contracts/scripts/generate-schemas.mjs`; `packages/contracts/src/index.ts`; `packages/contracts/test/generated-schemas.test.ts`; `packages/runtime/src/application/runtime-service.ts`; `packages/runtime/src/persistence/sqlite.ts`; `packages/runtime/src/worker/main.ts`; `packages/runtime/src/worker/protocol-server.ts`; `packages/runtime/test/architecture.test.ts`; `packages/runtime/test/integration/worker-process.test.ts`; `packages/runtime/test/persistence.test.ts`; `packages/runtime/test/service.test.ts`; `packages/runtime/test/worker.test.ts`; `protocols/README.md`.

Added: `apps/vscode-extension/src/safety-command.ts`; `apps/vscode-extension/test/unit/safety-command.test.ts`; `crates/native-core/src/authorization.rs`; `crates/native-core/src/bin/agentstudio-exec-shim.rs`; `crates/native-core/src/safety_server.rs`; `crates/native-core/src/sandbox.rs`; `crates/native-core/src/workspace.rs`; `crates/native-core/tests/authorization_security.rs`; `crates/native-core/tests/sandbox_security.rs`; `crates/native-core/tests/workspace_security.rs`; `docs/adr/0008-durable-mutation-identity.md`; `docs/adr/0009-legacy-event-recovery.md`; `docs/adr/0010-scoped-execution-runtime.md`; `docs/reviews/STAGE-02-CODEX-CONTINUATION.md`; `docs/reviews/STAGE-02-CLAUDE-FEEDBACK.md`; `packages/contracts/src/safety-wire.ts`; `packages/contracts/src/safety.ts`; `packages/contracts/test/safety.test.ts`; `packages/runtime/src/adapters/native-safety.ts`; `packages/runtime/src/workflow/safety-service.ts`; `packages/runtime/test/replay-regression.test.ts`; `packages/runtime/test/review-fixes.test.ts`; `packages/runtime/test/safety-service.test.ts`; `protocols/schemas/safety-v2-methods.schema.json`.

Generated local artifacts are ignored: `apps/vscode-extension/native/` and `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`.

## Tests and build evidence

Linux x86_64; Node 22.22.1; Rust 1.100.1; VS Code host 1.147.0 / Electron Node 24.22.1. Commands below were run against this working copy. Rust native isolation/process tests requiring kernel namespace support were run outside the managed sandbox with tool approval; sandbox-local fd3 IPC attempts failed with `Operation not permitted` and were not counted as passing.

- `cargo fmt --all -- --check` -> exit 0.
- `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` -> exit 0.
- `cargo check --locked --offline --all-targets` -> exit 0.
- `cargo test --workspace --locked --offline` -> exit 0 outside sandbox: 16 library, 6 authorization, 3 conformance, 9 process passed / 1 ignored, 1 sandbox passed / 5 ignored, 4 workspace security tests. The sandbox-local attempt failed because process communication returned `Operation not permitted`; it is not counted as passing.
- `cargo test -p agentstudio-native-core --test sandbox_security --locked --offline -- --ignored` -> exit 0, 5/5 actual Bubblewrap checks: scratch and symlink boundary, host-sentinel read denial, loopback denial and environment scrub, output/time limits, and detached descendant cancellation.
- `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --ignored safety_v2_runs_only_after_digest_bound_approval_and_detects_journal_loss` -> exit 0, 1/1 actual broker execution after digest-bound approval; verifies one-time receipt replay rejection, original preservation, journal checksum validation, complete-record truncation refusal, and journal deletion refusal.
- Contracts `vitest run` -> exit 0, 179/179; runtime `vitest run --config vitest.config.ts` -> exit 0, 76/76; extension `vitest run --config vitest.config.mts` -> exit 0, 83/83.
- Runtime build and worker integration: `tsc -p tsconfig.build.json && vitest run --config vitest.integration.config.ts` -> exit 0, 7/7. Extension process integration `vitest run --config vitest.integration.config.mts` -> exit 0, 4/4. Both integrations ran outside the sandbox because fd3 process communication is denied within it.
- ESLint `node_modules/.bin/eslint .` -> exit 0. TypeScript checks for contracts, contracts tests, runtime, extension, webview/client and extension tests -> exit 0.
- `node apps/vscode-extension/scripts/build.mjs` and `node apps/vscode-extension/scripts/build.mjs --native` -> exit 0.
- `node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` and `vsce ls --no-dependencies` -> exit 0; 11 entries include the native manifest/core/shim. VSIX SHA-256 `d362b5b06ed2b7552924e739bfd687b2860f00e1ddd6d2fd792d8cf70ed6d99c`; core `a5269f62386a7e07dcf82f6c2423661f1b464355ee7574f78ea850f5fbcc38f6`, shim `6b7c5987f60e8af8d84f017948bcb72e70c3082ceae2b37055a97e03f289ed79`, manifest `c7c16f9eb0f5a87ac579bd9ea874319867931364c5ba522e524253d74c827a3f`. Manifest binary hashes match. The packaged shim is static PIE; no fresh VS Code installation/GUI test was run.
- `git diff --check` -> exit 0.

`pnpm.sh` was not used for Stage 02 verification because its wrapper attempted an `npx` fetch and hung in this network-restricted environment; direct locked/offline tools were used. No test result is inferred from that attempt.

## Security and permission boundaries checked

No model/harness path grants permission. The extension asks for explicit manual approval and binds the displayed argv, digest, snapshot, workspace, session, policy and identity. Receipt reuse, expiry and stale state are rejected. Scratch snapshots reject dirty tracked state, untracked content, symlinks, unsafe Git metadata and drift. The native core is hash-verified before launch and receives no inherited host environment. The sandbox binds only a static BusyBox utility, exact shim loader libraries, and private scratch; a sentinel outside scratch is unreadable. The journal head checkpoint detects sandbox-command corruption, suffix truncation and deletion; a same-host-account process is outside this guarantee. No source apply/write route was added.

## Skipped tests, blockers and unresolved risks

- Host runtime: exact-file BusyBox and shim loader mounts tested on this Linux x86_64 host. Other distribution paths or unprotected/missing runtime files fail closed.
- Journal checkpoint catches deletion, truncation and mutation by sandboxed commands; a same-host-account process can delete or roll back both files, so the immutable-evidence invariant remains unresolved.
- `seccomp` filtering and aggregate cgroup resource caps are unavailable in this implementation/host profile. Per-process limits are applied; the UI discloses degraded limits.
- Live VS Code GUI approval-modal/E2E and install into a fresh isolated VS Code profile were not rerun for this stage. Unit and process integration suites passed; no visual assertion is claimed.
- macOS, Windows, WSL/Remote, untrusted folders, network filesystems, dirty/multi-root workspaces and unsupported Bubblewrap profiles are not supported and must refuse execution; they were not claimed as host-tested.
- The actual namespace/network verification is evidence for this Linux host only. Distribution and minimum-version reproducibility remain for human review.
- Stage 01 proposed ADR 0008/0009 remain unaccepted pending owner review; Stage 02 implementation does not resolve those decisions.

## Diff, rollback and recovery notes

`git diff --check` is clean. Product edits are uncommitted; no commit, merge, push or original-workspace apply was performed. To discard this continuation, revert only the paths listed above after confirming the current diff is still this change set; preserve generated evidence and any concurrent edits until reviewed. The native evidence journal is fail-closed on missing, corrupt, partial or unwritable state. There is no automatic recovery that overwrites the original workspace.

## Gate checklist

- Versioned v2 protocol and v1 compatibility: pass (automated conformance/process tests).
- Deterministic approval, bound single-use receipt, expiry and replay rejection: pass (authorization and native process tests).
- Snapshot/path/symlink/drift guards: pass (workspace security tests; supported local Git fixture).
- No original write path; private scratch, host-sentinel denial and denied network: pass on tested Linux host.
- Credential environment scrubbing, process/output bounds and cancellation: pass on tested Linux host.
- Unsupported isolation/environment refusal: pass for missing Bubblewrap/runtime requirements; non-Linux/Remote environments not host-tested.
- UI exact-action manual approval and stale-state checks: pass (unit tests); live GUI review not run.
- Journal loss/tampering detection: pass for sandboxed-command access and partial/complete-record deletion; fail/unresolved for same-host-account deletion or rollback.
- Seccomp and aggregate cgroup limits: not implemented; limitation disclosed and gate review required.
- Human security review and acceptance: not run; status remains blocked on the journal rollback boundary.

Next stage (do not start without approval): Stage 03. Resolve the journal trust boundary and obtain explicit human Stage 02 acceptance; no later stage work has started.
