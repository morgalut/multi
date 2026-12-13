# Phase 05 completion candidate

Stage / task ID: 05 — Patch reviewer and application

Status: **proposed; implementation and declared verification complete, human security acceptance pending**.

Base commit / workspace: branch `stage04-mcp-host`, HEAD `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, plus preserved uncommitted work in `.claude/worktrees/stage01-review-fixes`. Main is an older development baseline and was not synchronized. No commit, merge, push or distribution performed.

## Summary and requirements covered

Implemented complete scratch capture and immutable native blob/revision storage; native virtual old/new diff documents and VS Code line-comment threads; persistent review disposition, comment anchors/remapping/explicit human resolution; exact-revision verification and manual apply approval; source dirty/document-version/context guards; journaled per-file atomic replacement, backups, restart status and explicit drift-protected finalize/rollback.

The user explicitly authorized three agents for quality and speed. Editor, native and runtime/contracts changes were implemented in disjoint paths; the lead integrated and tested. Native and runtime agents independently reviewed the other boundaries, and native independently reviewed editor controls. This is engineering review evidence, not security-gate acceptance. A temporary account usage limit stopped the agents; the owner authorized continuation using credits and all three resumed their preserved work.

## Reviewable identity

- Source manifest: [STAGE-05-SOURCE-MANIFEST.sha256](STAGE-05-SOURCE-MANIFEST.sha256), **316 files**, SHA-256 `5057a5b6a9c55a67567eff87f00640ecc927311366bddfc89e6f452bb65de640`.
- Manifest covers product sources/tests/schemas/scripts/root instructions and adds existing provider-fixture coverage omitted from the older Stage 04 manifest. Those coverage additions and unchanged root instruction files are not represented as newly developed features. Generated output, ignored artifacts and review documents are excluded.
- VSIX: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, SHA-256 `75d20c698432dc98b324f451294bf6dac01987922c843fd67705d6752d9fd265`.
- Packaged native core SHA-256 `f0e29fc67404c4f62f3267e3ac48bdec47a4baedb3bc00e8cbe32101cf64cdd0`; shim SHA-256 `e548fae619a9ab0bfbe3faaebe96a12ab214a09ede7ac2031aaf4583ba12aabf`.
- Packaged JS/native/manifest entries were compared byte-for-byte with final build output. Installation into a disposable VS Code profile passed; installed hashes match and both binaries have mode0700. Disposable profile was removed.

## Changed paths and key decisions

Proposed [ADR 0014](../adr/0014-patch-review-gateway.md) describes bounds, authority, concurrent-write limitations and recovery. Reuse existing native authorization/receipt/journal, runtime SQLite transaction/event writer and model gateway. No source apply port or receipt tokens are exposed to models or webview content. Runtime v5 gates patch operations; explicit older-version method compatibility tests remain.

The full candidate's Stage 05 source paths changed/added relative to the Stage 04 manifest, plus maintenance documents, are listed below. Existing Stage 04 working-copy changes remain present; a blanket Git reset would erase prior work and is not a rollback procedure.

- `apps/vscode-extension/package.json`
- `apps/vscode-extension/src/comments/controls.ts`
- `apps/vscode-extension/src/comments/editor.ts`
- `apps/vscode-extension/src/extension.ts`
- `apps/vscode-extension/src/handshake.ts`
- `apps/vscode-extension/src/rpc-client.ts`
- `apps/vscode-extension/src/studio.ts`
- `apps/vscode-extension/test/e2e/run.ts`
- `apps/vscode-extension/test/e2e/suite/index.ts`
- `apps/vscode-extension/test/e2e/suite/phase1.ts`
- `apps/vscode-extension/test/e2e/suite/phase4.ts`
- `apps/vscode-extension/test/e2e/suite/phase5.ts`
- `apps/vscode-extension/test/e2e/suite/phase6.ts`
- `apps/vscode-extension/test/integration/worker-bundle.test.ts`
- `apps/vscode-extension/test/unit/handshake.test.ts`
- `apps/vscode-extension/test/unit/mcp-rpc.test.ts`
- `apps/vscode-extension/test/unit/patch-controls.test.ts`
- `apps/vscode-extension/test/unit/patch-rpc.test.ts`
- `crates/native-core/src/authorization.rs`
- `crates/native-core/src/authorization/patch.rs`
- `crates/native-core/src/lib.rs`
- `crates/native-core/src/patch/mod.rs`
- `crates/native-core/src/patch/testing.rs`
- `crates/native-core/src/patch/transaction.rs`
- `crates/native-core/src/safety_server.rs`
- `crates/native-core/src/safety_server/patch.rs`
- `crates/native-core/src/workspace.rs`
- `crates/native-core/tests/patch_authorization_security.rs`
- `crates/native-core/tests/patch_security.rs`
- `docs/DEVELOPMENT.md`
- `docs/STATUS.md`
- `docs/adr/0014-patch-review-gateway.md`
- `docs/adr/README.md`
- `docs/reviews/STAGE-05-COMPLETION-REPORT.md`
- `docs/reviews/STAGE-05-SOURCE-MANIFEST.sha256`
- `docs/reviews/STAGE-06-IMPLEMENTATION-PLAN.md`
- `docs/reviews/evidence/STAGE-05-VERIFICATION.txt`
- `packages/contracts/scripts/generate-schemas.mjs`
- `packages/contracts/src/events.ts`
- `packages/contracts/src/index.ts`
- `packages/contracts/src/patch.ts`
- `packages/contracts/test/generated-schemas.test.ts`
- `packages/contracts/test/patch.test.ts`
- `packages/contracts/test/schemas.test.ts`
- `packages/runtime/src/adapters/native-patch.ts`
- `packages/runtime/src/adapters/native-safety.ts`
- `packages/runtime/src/application/runtime-service.ts`
- `packages/runtime/src/persistence/migrations.ts`
- `packages/runtime/src/persistence/review.ts`
- `packages/runtime/src/persistence/sqlite.ts`
- `packages/runtime/src/ports/index.ts`
- `packages/runtime/src/review/comments.ts`
- `packages/runtime/src/review/ports.ts`
- `packages/runtime/src/review/review-service.ts`
- `packages/runtime/src/worker/main.ts`
- `packages/runtime/src/worker/protocol-server.ts`
- `packages/runtime/src/workflow/safety-service.ts`
- `packages/runtime/test/integration/patch-native.test.ts`
- `packages/runtime/test/native-patch-transport.test.ts`
- `packages/runtime/test/review-comments.test.ts`
- `packages/runtime/test/review-service.test.ts`
- `packages/runtime/test/worker.test.ts`
- `protocols/README.md`
- `protocols/schemas/event.schema.json`
- `protocols/schemas/patch-native-methods.schema.json`
- `protocols/schemas/patch-v5-methods.schema.json`
- `protocols/schemas/runtime-methods.schema.json`

## Tests: exact commands and actual evidence

Environment: Linux7.0.0-44-generic x86_64, Rust1.100.1/Cargo1.100.1, Node22.22.1; installed VS Code1.147.0 for real editor/Electron checks. Runtime SQLite emits its normal experimental warning. Host isolation, GUI and process integration commands used explicit tool approvals; no sandbox bypass was attempted.

Commands run from the repository root unless a directory is specified. Summary evidence: [STAGE-05-VERIFICATION.txt](evidence/STAGE-05-VERIFICATION.txt). Full logs remain under `/tmp/agentstudio-stage05-*.log` on this host.

| Command | Observed result |
|---|---|
| `node_modules/.bin/eslint .` | exit0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json --noEmit` and `-p packages/contracts/test/tsconfig.json` | both exit0 |
| `node_modules/.bin/tsc -p packages/runtime/tsconfig.json` | exit0 |
| `node_modules/.bin/tsc -p apps/vscode-extension/tsconfig.json`, `-p apps/vscode-extension/src/webview/client/tsconfig.json`, `-p apps/vscode-extension/test/tsconfig.json` | all exit0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json` and `-p packages/runtime/tsconfig.build.json` | builds exit0 |
| `../../node_modules/.bin/vitest run` — packages/contracts | exit0;202 passed |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` — packages/runtime | exit0;425 passed,2 opt-in live skipped |
| `../../node_modules/.bin/vitest run --config vitest.config.mts` — extension | exit0;182 passed, including16 editor controls regressions |
| `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` — packages/runtime | exit0;11 passed,1 opt-in live skipped; actual native MCP and patch test enabled |
| `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` — extension | exit0;4 passed |
| `cargo fmt --all -- --check` | exit0 |
| `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` | exit0 |
| `cargo build --workspace --examples --bins --locked --offline` | exit0 |
| `cargo test --workspace --locked --offline` | final exit0;82 passed,14 host cases ignored in default run; included13 patch filesystem and4 patch authorization tests |
| `cargo test -p agentstudio-native-core --test sandbox_security --locked --offline -- --ignored` | exit0;12 passed including child helper |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --include-ignored` | exit0;12 passed |
| `node scripts/build.mjs --e2e --native` — extension | exit0; bundled worker/UI/native and static shim |
| `node out/e2e/run.js` — extension | final exit0; launches9+1+7+8+5+7 =37 tests passed |
| `node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` — extension | exit0;11 VSIX entries |
| `node scripts/install-smoke.mjs` — extension | exit0; clean-profile install/list/hash/permissions PASS |
| `git diff --check` | exit0 |
| JSON/ZIP byte comparison and `sha256sum -c docs/reviews/STAGE-05-SOURCE-MANIFEST.sha256` | byte comparison pass; final manifest check recorded in ledger |

### Reproduced failures and corrections

- Initial pnpm launcher failed registry DNS inside sandbox; approved retry reached TypeScript and failed the newly added GUI conformance test before the editor test API existed. Final direct installed-tool checks passed.
- Native regressions caught invalid UUID acceptance, decreasing mandatory verification, permission drift omitted from recovery digest and historical transaction-ID reuse detected only after writes. All now fail before unauthorized progress or retain recovery state. An intermediate full Rust run failed12/13 patch tests; final13/13 and full workspace pass.
- Runtime tests caught cross-session metadata, async mode changes, missing mandatory test results, invalid comment associations and loss of blocking feedback after successful native capture followed by remap/SQLite failure. Orphan successor reconciliation now atomically carries prior feedback as outdated/blocking; it cannot silently enable approval. Original comments remain.
- Seven lead regressions initially returned PROTOCOL_ERROR for malformed responses after native patch dispatch. They now return UNKNOWN_OUTCOME and never retry. Root full runtime suite includes them.
- Independent editor review added signed request intent checks and retained newer untitled draft edits made during delayed capture. Eight new regressions failed before the fixes; all16 controls tests now pass.
- Initial GUI command-inventory test expected26 commands; Phase05 adds12 explicitly checked commands. An older integration assertion expected negotiatedv4; it now expects5 while explicit legacy-method tests remain. Final GUI37/37 and worker integration4/4 pass.

## Security and permission boundaries checked

- Original source remains untouched through draft/capture/comment/revision/test and dismissed/denied approval. Exact manual approval is required even in Auto; PLAN/REVIEWER cannot edit/apply. Native receipts bind revision/base/review/editor/context and expire, are connection-bound and single-use.
- Whole-scratch diff and scope validation reject unsafe paths, symlinks, binaries, secret paths, unsupported modes and scope omissions. Required native verification binds full before/after scratch hashes and revision identity; a caller cannot supply a passing result to IPC.
- Actual VS Code checks exercise native virtual diff/comment threads, correction/remapping, explicit resolution, unsaved original preservation, approved exact apply, broker restart and denied/approved rollback. Test hooks are gated by ExtensionMode.Test.
- Filesystem fixtures interrupt between operations and reopen storage. Recovery binds current target/staged hashes and all permissions/root identity; unknown edits/backups are preserved. Dismissal cancels only untouched private rollback preparation, never an interrupted source transaction. Uncertain operations do not retry.

## Skipped tests / blockers / unresolved risks

- Human security gate/ADR0014 acceptance remains mandatory. Phase06 implementation has not started; its bounded plan and acceptance tests are prepared in [STAGE-06-IMPLEMENTATION-PLAN.md](STAGE-06-IMPLEMENTATION-PLAN.md).
- Supported profile is Linux x64 with trusted clean local Git. Changed text <=16KiB per side, <=64files/256KiB aggregate and128 revisions. No new directories, renames, binaries, symlinks, executable/mode changes, dirty-source snapshot support, non-Linux/Remote/WSL assurance or automatic retention cleanup.
- UI edits one draft file per revision and preserves other parent changes; no dedicated delete-file command. Native fixtures cover additions/deletions. Line comments use a selection command and readonly native threads, with explicit human resolution.
- Existing minimal sandbox runtime does not automatically mount project toolchains/dependencies. `/bin/true` proves test approval/evidence plumbing in the E2E fixture, not arbitrary project correctness. Mandatory command choice remains human-approved and bounded.
- Independent external processes can race writes/directory changes. No universal filesystem-wide atomicity or protection from malicious same-account processes is claimed (ADR0011). Durable journaling and per-file replacement mitigate/detect failures; physical power-loss, hostile filesystem and exhaustive race stress are not claimed as tested.
- Opt-in cloud/live tests skipped; no API key, account login, external provider spend or cloud fallback used for this phase. Real provider functionality accepted in earlier stages is not re-certified here.
- GUI is development-extension E2E; packaged installation/hash checks were separate. No claim of GUI E2E driven from a marketplace-installed package.

## Diff and rollback / recovery notes

All changes remain uncommitted. Keep both existing workspaces and preserve private source backups/history. Review the complete diff together with the source manifest and the prior Stage04 baseline. Selectively reverse Phase05 paths after saving the candidate; do not reset/clean all dirty files. Do not downgrade a runtime database after migration5 without an explicit compatible backup/restore procedure. Product source rollback uses its separately approved journaled path and refuses drift; never discard unexpected user bytes to force recovery.

## Gate checklist

| Criterion | Result |
|---|---|
| Complete immutable diff and exact revision approval | pass |
| No original changes before approval; manual/Auto/read-only policy | pass |
| Dirty editors/context changes/stale receipt/revision/base rejection | pass |
| Comment retention/remapping/ambiguous and persistence-failure recovery | pass |
| Required revision-bound native verification | pass |
| Malicious paths/binary/symlink/permission drift rejection | pass |
| Interruption/restart/explicit finalize/rollback preserving unknown bytes | pass in declared fixtures |
| Real VS Code review-comment-revise-test-approve-apply and restart/rollback | pass |
| Build/type/lint/native checks and clean-profile package installation | pass |
| Physical power-loss/non-Linux/Remote/WSL/live provider coverage | not run |
| Human security gate and ADR0014 acceptance | pending |

Next stage (do not start without approval): Phase06 PLAN/CODE vertical slice after explicit acceptance of this candidate and ADR0014. Planning is prepared; dependent product code remains gated by AGENTS.md.
