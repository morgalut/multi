# Phase 06 completion candidate

Stage / task ID: 06 — PLAN/CODE single-model vertical slice

Status: **proposed; implemented and verified in the declared profile, human gate review pending**.

Base commit / workspace: branch `stage04-mcp-host`, HEAD `e8bf3707ecebf7451461bb460ebc71da1b82fde2` plus preserved uncommitted work, `.claude/worktrees/stage01-review-fixes`. Main contains an older baseline and was not synchronized. No commit, merge, push or distribution performed.

## Authorization and summary

The owner replied “yes start phase 6” after the concrete Phase 05 report and acceptance request, accepting Phase 05 and ADR 0014. Its source/package identity was rechecked before Phase 06 edits. Three user-authorized agents implemented runtime/contracts, persistence/fake support and editor controls; the lead owned integration, a real native stale-base fix, GUI tests and independent verification. Cross-agent reviews found defects that were reproduced and fixed, rather than accepted as limitations.

Implemented immutable plan revisions and exact manual approval; selected model/configuration and snapshot/scope pins; bounded immutable evidence/context; single-model virtual text-JSON edit rounds through the existing model gateway; separate exact generated-batch approval before native scratch edits; capture/mandatory verification/feedback correction and existing Phase 05 apply handoff; cancellation and durable restart inspection without mutation replay; model and decision evidence correlated with task/plan IDs.

Reuse existing provider registry/egress transport, Rust receipt/scratch/patch gateway, SQLite unit of work and event writer. Models never receive approval, test-decision, comment-resolution or original-apply authority. Workflow batches require human approval even in Auto in this initial profile.

## Reviewable identity

- [330-file source manifest](STAGE-06-SOURCE-MANIFEST.sha256), SHA-256 `2479a59b5f5e06122b2a5b07940685aad6b46c77c6ea714433f633b3868ef532`.
- VSIX `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, SHA-256 `460002cc0fa1569c894d876ca09549cd83b0ece204c3d4bb936f87d4bb03285e`.
- Packaged native core SHA-256 `549177c973f5e38e55ba4fcce205efc6a740fff4ef174753ec886ea4015d97bf`; static shim SHA-256 `98f9cb07abcea1f7b32f7055f17932d6fb72818b88e3e71410e052e0f6fda1b7`.
- Packaged JS/native/manifest entries byte-match final build output. VSIX has 11 entries; clean-profile install/list/binary hashes and mode0700 checks passed and disposable profile was removed.
- Supplemental local source/package backup: `/tmp/agentstudio-stage06-candidate-2479a59b5f5e.tar.gz`, SHA-256 `b478fdbca098219ab5ca2294e7cccdac75876cb5c806d5f830ef55ab98342499`. It contains only manifest-covered source, the manifest and the VSIX, excluding user databases/private native stores/credentials. `/tmp` is temporary, not a durable release archive.

## Changed paths and decisions

[Proposed ADR 0015](../adr/0015-single-model-workflow.md) describes authority and failure behavior; [development instructions](../DEVELOPMENT.md) describe the commands and bounds. Phase 05 acceptance was recorded in its ADR/index and ledger. The source inventory below lists all changed/added Phase 06 paths relative to the Phase 05 manifest, plus review/maintenance documents. No Phase 05 covered source path was removed.

- `apps/vscode-extension/package.json`
- `apps/vscode-extension/src/comments/editor.ts`
- `apps/vscode-extension/src/extension.ts`
- `apps/vscode-extension/src/handshake.ts`
- `apps/vscode-extension/src/rpc-client.ts`
- `apps/vscode-extension/src/studio.ts`
- `apps/vscode-extension/src/workflow/controls.ts`
- `apps/vscode-extension/src/workflow/editor.ts`
- `apps/vscode-extension/test/e2e/run.ts`
- `apps/vscode-extension/test/e2e/suite/index.ts`
- `apps/vscode-extension/test/e2e/suite/phase1.ts`
- `apps/vscode-extension/test/e2e/suite/phase4.ts`
- `apps/vscode-extension/test/e2e/suite/phase5.ts`
- `apps/vscode-extension/test/e2e/suite/phase6.ts`
- `apps/vscode-extension/test/e2e/suite/phase7.ts`
- `apps/vscode-extension/test/integration/worker-bundle.test.ts`
- `apps/vscode-extension/test/unit/handshake.test.ts`
- `apps/vscode-extension/test/unit/mcp-rpc.test.ts`
- `apps/vscode-extension/test/unit/patch-rpc.test.ts`
- `apps/vscode-extension/test/unit/workflow-controls.test.ts`
- `apps/vscode-extension/test/unit/workflow-rpc.test.ts`
- `crates/native-core/src/safety_server/patch.rs`
- `crates/native-core/tests/core_process.rs`
- `docs/DEVELOPMENT.md`
- `docs/STATUS.md`
- `docs/adr/0014-patch-review-gateway.md`
- `docs/adr/0015-single-model-workflow.md`
- `docs/adr/README.md`
- `docs/reviews/STAGE-06-COMPLETION-REPORT.md`
- `docs/reviews/STAGE-06-IMPLEMENTATION-PLAN.md`
- `docs/reviews/STAGE-06-SOURCE-MANIFEST.sha256`
- `docs/reviews/evidence/STAGE-06-VERIFICATION.txt`
- `packages/contracts/scripts/generate-schemas.mjs`
- `packages/contracts/src/events.ts`
- `packages/contracts/src/index.ts`
- `packages/contracts/src/workflow.ts`
- `packages/contracts/test/generated-schemas.test.ts`
- `packages/contracts/test/schemas.test.ts`
- `packages/contracts/test/workflow.test.ts`
- `packages/runtime/src/application/runtime-service.ts`
- `packages/runtime/src/models/adapters/fake.ts`
- `packages/runtime/src/persistence/migrations.ts`
- `packages/runtime/src/persistence/sqlite.ts`
- `packages/runtime/src/persistence/workflow.ts`
- `packages/runtime/src/ports/index.ts`
- `packages/runtime/src/worker/main.ts`
- `packages/runtime/src/worker/protocol-server.ts`
- `packages/runtime/src/workflow/code-service.ts`
- `packages/runtime/src/workflow/ports.ts`
- `packages/runtime/test/code-service.test.ts`
- `packages/runtime/test/worker.test.ts`
- `packages/runtime/test/workflow-fake.test.ts`
- `packages/runtime/test/workflow-persistence.test.ts`
- `protocols/README.md`
- `protocols/schemas/event.schema.json`
- `protocols/schemas/runtime-methods.schema.json`
- `protocols/schemas/workflow-v6-methods.schema.json`

## Tests: exact commands, actual results and evidence

Environment: Linux7.0.0-44-generic x86_64, Rust/Cargo1.100.1, Node22.22.1, installed VS Code1.147.0. SQLite emits its normal experimental warning. Host broker/sandbox/GUI tests used explicit tool approvals; no unsupported isolation fallback or approval bypass. The fake provider performs no network request. No API key/account/cloud spend was used.

[Verification summary and actual excerpts](evidence/STAGE-06-VERIFICATION.txt). Full GUI/native-integration/build/package logs remain under `/tmp/agentstudio-stage06-*.log`; other commands' actual output is recorded in this session and the evidence summary. The table reports commands actually run, not suggested aliases.

| Command (root unless specified) | Actual result |
|---|---|
| `node_modules/.bin/eslint .` | exit0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json` and `-p packages/contracts/test/tsconfig.json` | exit0; contracts built and tests checked |
| `node_modules/.bin/tsc -p packages/runtime/tsconfig.json` and `-p packages/runtime/tsconfig.build.json` | exit0 |
| `node_modules/.bin/tsc -p apps/vscode-extension/tsconfig.json`, `-p apps/vscode-extension/src/webview/client/tsconfig.json`, `-p apps/vscode-extension/test/tsconfig.json` | all exit0 |
| `../../node_modules/.bin/vitest run` — packages/contracts | exit0;209 passed |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` — packages/runtime | final exit0;460 passed,2 opt-in live skipped |
| `../../node_modules/.bin/vitest run --config vitest.config.mts` — extension | exit0;202 passed |
| `../../node_modules/.bin/vitest run --config vitest.config.ts test/code-service.test.ts` — runtime | final exit0;19 workflow conformance tests passed |
| `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` — runtime | final exit0;11 passed,1 live skipped; actual native suites enabled |
| `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` — extension | exit0;4 passed |
| `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` | both exit0 |
| `cargo test --workspace --locked --offline --quiet` | exit0;82 passed,15 host-dependent cases ignored by default |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --include-ignored` | exit0;13 passed, including fresh native workspace verification |
| `cargo test -p agentstudio-native-core --test sandbox_security --locked --offline -- --ignored` | exit0;12 passed including child helper |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline patch_workspace_rechecks_original_before_plan_approval -- --ignored` | reproduced failure exit101 before fix; final exit0,1 passed |
| `node scripts/build.mjs --e2e --native` — extension | final exit0; worker/UI and native release binaries/static shim built |
| `node out/e2e/run.js` — extension | final exit0;7 launches9+1+7+8+5+7+6 =43 passed |
| `node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` — extension | exit0;11 entries |
| `node scripts/install-smoke.mjs` — extension | exit0; install/list/hash/permissions PASS |
| Final ZIP byte comparison, source manifest verification and `git diff --check` | pass/exit0, final ledger records hashes |

Total TypeScript unit coverage: **871 passing** (209+460+202). Explicit host suites overlap the default Rust suite; do not add them as unique-test totals. Native/UI fixtures use disposable Git repositories and never the development repository as an apply target.

### Reproduced defects and corrections

- New GUI conformance tests initially failed TypeScript because the workflow test API did not yet exist. Final source/test checks and GUI passed after implementation.
- Regression-first persistence/fake tests failed before migration/repository/marker implementation. They now cover immutable plan/context/approval identities, monotonic consumption, atomic event rollback, historical migration upgrade, retained task state and normal fake echo preservation.
- Independent review caught non-atomic approved/superseded plan state, explicit plan denial leaving an older unused receipt valid, absent durable generated-edit approval evidence and incorrect recovery enumeration. Decision evidence and task transitions now commit through the existing writer before native dispatch.
- The lead reproduced actual native `patch.workspace` returning cached clean metadata after an external source edit. It now verifies the original snapshot and returns STALE_BASE while preserving those bytes, before plan approval/model execution. Final real broker regression passed.
- A planning race adopted a newly selected model during asynchronous context reads. A failing regression reproduced it; the UI now sends expectedModelDigest and the service pins/checks it before any reads/provider dispatch. Stale queued identity rejects before context collection. Model/config/base changes invalidate approval.
- Reusing a captured plan could create an independent patch group without prior feedback. A failing regression reproduced it; task.start now requires a linked correction plan after capture. Feedback excerpts outside newly declared read scope also reject before inference.
- Two valid-JSON database-corruption regressions reproduced trusted hash mismatches on read. Repository reads now recompute plan/context hashes and fail closed.
- Editor tests reproduced exact request misbinding, mutable approval state in immutable preview bytes and post-dispatch context changes being reported too weakly. Guards now bind complete intent/model/base/policy, immutable previews omit mutable state, and uncertain dispatched actions remain UNKNOWN_OUTCOME with no retry.
- Added explicit conformance for both Manual and Auto generated-batch approval, user cancellation against a delayed provider response, multi-round inference correlation and crash/unknown capture inspection. None permits silent scratch/original write or model self-resolution.

## Security and permission boundaries checked

- PLAN generates/reads plans without scratch writes; execution and approvals require an active writer mode and current exact model/base/session/policy. Context is scoped and byte-budgeted including serialized system messages. Tool output and model JSON remain data, not authority.
- Complete generated batches validate schema, approved paths and before-hashes virtually. Separate human approval binds exact batch bytes/digests; all native scratch changes/capture remain on the existing gateway. No command string execution or external model tool authority added.
- Native verification and original application retain separate exact user approvals. Original hashes remain unchanged in real GUI tests until Phase05 apply. Models cannot approve, resolve comments or mark tests passed.
- Corrections preserve parent diff and user comment ancestry; outdated feedback outside scope cannot leak into provider context or disappear silently. Old plan/receipt/test evidence cannot authorize a new revision.
- Persisted tasks/approvals and metadata events retain exact decision lineage. Model results correlate run/plan/task/model and usage. Cancellation, mode/model changes, worker restart and uncertain capture stop new dispatch without automatic replay; the existing native recovery path handles source transactions.

## Skipped tests / blockers / unresolved risks

- Phase06 human acceptance/ADR0015 review pending. Stage07 is not started or accepted.
- Verified profile remains trusted clean local Linux x64 Git. Non-Linux/Remote/WSL, dirty-source snapshot support, physical power-loss and exhaustive concurrent external-writer stress were not run. Stage05 filesystem/text/path limits still apply; native gateway refuses unsupported content.
- The real fake-provider workflow gate appends deterministic footers, proving orchestration/approvals/persistence rather than real coding quality. No live cloud or local-model workflow run was performed this phase;3 opt-in live cases were skipped across unit/integration. Existing provider adapters are reused but not newly live-certified.
- Initial UI supports up to8 files,32KiB full context,4096 planning output tokens then a separate4096 aggregate code allowance,30seconds per phase,8 edit operations/3 rounds. Contract ceilings are8 scoped files,48KiB context,8192 output tokens per phase,120seconds,16 operations/3 rounds; proposed batch JSON<=24KiB and file sides<=16KiB. Unknown usage consumes round reservation; unknown dollar cost remains unknown. Monetary scheduling/resource routing belongs to later stages.
- All generated batches require human approval even in Auto; this conservative initial behavior is explicit. No general shell, package-manager/toolchain mount or external MCP tool loop is exposed by the workflow. Verification still uses the existing minimal native sandbox; arbitrary project dependencies are not automatically available.
- Correction lineage retains original model/base. To change them, start a fresh lineage; a new session can create an independent task. Reconcile inspects rather than resumes inference/mutations. Unknown scratch outcomes may require a fresh approved task after reviewing retained revisions.
- `WorkflowTask.state=review_pending` is a terminal handoff, not an assertion that tests/source apply succeeded. The separate Phase05 patch state owns testing/apply/rollback/recovery.
- GUI exercised the development extension; packaged install/hash checks were separate. No marketplace publication or installed-package GUI run claimed. External processes and malicious same-account tampering remain outside ADR0011's guarantees.

## Diff and rollback / recovery notes

All current changes remain uncommitted, including prior accepted working-copy stages; Git HEAD is not the last accepted source candidate. Preserve this worktree and the manifest/package/source archive. Review Phase06 changed paths against the Phase05 identity, and selectively reverse changes only after saving the complete candidate. Do not blanket reset/clean user work. The local archive is temporary; retain a copy if needed for durable review. Do not downgrade migration6 SQLite data without an explicitly compatible backup/restore. Product original rollback uses the approved native patch journal and preserves unexpected bytes.

## Gate checklist

| Criterion | Result |
|---|---|
| Accepted dependencies03/04/05 before implementation | pass, human records retained |
| Immutable plan approval/model/base/scope/context/limits | pass |
| Generated edit approval before scratch and existing source gate | pass |
| Scoped structured edit rounds and malformed/out-of-scope/budget refusal | pass |
| Approved verification, inline correction, retained feedback and exact apply | pass in real VSCode/native fixture |
| Cancellation/mode changes/model race and stale queued identity | pass |
| Persisted restart/inspection without replay and immutable metadata | pass |
| Correlated model/decision evidence and task-filtered timeline | pass |
| Build/type/lint/security/GUI/package install | pass in declared profile |
| Live provider workflow quality/other platforms/power-loss coverage | not run |
| Human Phase06 and ADR0015 acceptance | pending |

Next stage (do not start without approval): Stage07 dedicated standalone REVIEWER after human acceptance of this concrete Phase06 candidate. No dependent implementation started.
