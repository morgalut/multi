# Stage08 completion candidate

Stage / task ID: 08 / bounded multi-model orchestration and owner-requested memory-safety continuation.

Status: **proposed**, ready for human review. No production security gate self-approved.

Base commit / workspace: `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2` plus preserved uncommitted accepted stages, in `.claude/worktrees/stage01-review-fixes`. The owner accepted Stage07/ADR0016 by “yes approve start next stage 8”; accepted source/package hashes were checked before implementation. Main was not synchronized. No commits, merges, pushes or distribution occurred.

## Summary and requirements covered

Protocolv8 adds validated task DAGs, stable priority/ID scheduling, explicit per-role model/configuration pins, global and optional per-provider cumulative reservations, unknown-usage policy, provider/shared-local resource concurrency, bounded retry/escalation, isolated immutable text workspaces, deterministic conflict-aware integration and a distinct advisory judge. The native task dashboard exposes state, routing reasons, models, attempts, reservations/usage, verdict and reviewer status, with pause/cancel/restart inspection. Migration8 reuses the existing SQLite/event owner.

Every model worker has bounded scoped context and no filesystem/process/MCP tools or approval authority. Explicit role bindings do not change the selected session model. Egress/credentials/capabilities use the existing gateway; orchestration disables hidden gateway retries and fallback so each attempt has its own reservation. Local-only cannot escalate to cloud. Unknown usage consumes explicit allowance and stays unknown as actual spend.

Exact human plan approval remains mandatory in Auto. A separate exact merged-batch approval precedes serial native materialization under the existing review-service lock. Uncaptured scratch must be captured or explicitly released first. Patch identity is durable before mutation, so even an orphan capture remains reviewer-gated. Both apply assessment and execution require completed standalone review of the exact whole patch with zero findings, plus existing revision-bound verification, user-comment and manual source receipt gates. The user explicitly switches to REVIEWER; judge acceptance cannot substitute. Uncertain native outcomes are not retried.

Cancellation/timeout stops new dispatch and aborts active calls, then settles usage/task evidence before terminal publication. Persistence failure aborts work and rejects for durable reconciliation. Restart interrupts active work without replay. Earlier specialists implemented contracts/scheduler, service/persistence and editor paths; root integrated and independently reviewed failures. They completed before the sole-agent continuation.

## Memory continuation and process cleanup

The owner requested a memory review, then explicitly requested stopping other agents and continuing alone. The internal team registry showed only root; host cwd/ancestry inspection found independent project Codex/Claude processes. Verified project processes681681/2225702/2225749 and later728662/728667/781321 were terminated with their child commands. The project-spawned Claude launcher3291754 and its agent children were stopped after its spawn metadata confirmed the project origin. Current-session ancestors and unrelated applications were excluded. No new subagents were started.

Incoming uncommitted memory changes were preserved, reviewed and corrected with failing regressions:

- Lazy descending SQLite reads assemble whole completed model-history turns under the existing20-turn/48000character contract. Fixed event/tail cutoffs no longer lose a small streamed answer. A deterministic100000-event/64MiB scan-work ceiling fails explicitly instead of silently losing context.
- Raw editor retention is bounded by512events/1MiB serialized evidence. A separate private display projection coalesces deltas, retains the active answer after raw eviction and removes old completed display turns whole. Display bounds are512events/256000characters, with a200000character per-answer display ceiling and visible history notice. Durable events/user feedback remain intact.
- Disposal clears retained views and rejects late replay application. One persistent notice element replaces per-render DOM accumulation. Unit workers are capped at2, integration workers at1 and package verification runs sequentially.

The [memory review](STAGE-08-MEMORY-REVIEW.md) retains original findings, failed reproductions and resolution. The observed kernel OOM at00:52:41 was BusyBox/Bubblewrap inside the deliberate256MiB sandbox-limit security test; no host-wide application OOM was established. That test was not rerun after the memory complaint, and its assertions/limits were not weakened. The exact original application alert remains unidentified; no universal RSS or production memory-stability claim is made.

## Changed paths and key decisions

All **73** source/config/fixture/protocol paths relative to accepted Stage07 are listed in [the full changed-path list](evidence/STAGE-08-CHANGED-PATHS.txt). The [complete diff](STAGE-08-SOURCE-DIFF.patch) uses verified Stage07 archive bytes, including formerly untracked files; a plain HEAD diff mixes earlier stages. No source files were deleted. All Rust source hashes remain identical to accepted Stage07.

The change includes contracts/generated schemas/events; scheduler/ports/service/repository; migration/SQLite/worker wiring; explicit gateway model binding/retry controls; deterministic fake fixtures; existing patch-service gating/exclusive materialization; editor controls/tree/RPC/handshake/commands; memory-safe context/view/lifecycle handling; regression tests and capped Vitest configs. There is no second registry, database writer, policy engine or event pipeline. [ADR0017](../adr/0017-bounded-orchestration.md) remains proposed.

Documentation/evidence outside the source manifest: STATUS, DEVELOPMENT, ADR0016 human acceptance/index, ADR0017, this report, the memory review, source manifest/diff, and `docs/reviews/evidence/STAGE-08-{CHANGED-PATHS.txt,VERIFICATION.txt,SCHEDULER-METRICS.json,MEMORY-METRICS.json}`. Earlier checkpoint artifacts are historical and superseded.

## Tests: exact commands → observed results

Final environment: Linux7.0.0-44-generic x86_64, Node22.22.1, Rust/Cargo1.100.1 and VSCode1.147.0. Commands/results/failures are recorded in [the verification extract](evidence/STAGE-08-VERIFICATION.txt). Package commands below run in `apps/vscode-extension`; Vitest commands run in the stated package. Capped suites were run sequentially rather than alongside builds/editor launches.

| Command | Actual result |
|---|---|
| `/home/mor/.cache/node/corepack/pnpm/12.26.0/pnpm -r --workspace-concurrency=1 run test` | approved host exit0; contracts223 + runtime560 + extension230 = **1013passed**;2opt-in live skipped |
| cached pnpm `-r --workspace-concurrency=1 run typecheck`, root `node_modules/.bin/eslint .`, cached pnpm `-r --workspace-concurrency=1 run build` | exit0 each |
| runtime: `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` | approved host exit0;11passed/1live skipped |
| extension: `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` | exit0;4passed |
| `node scripts/build.mjs --e2e --native`, then approved host `node out/e2e/run.js` | exit0 each; nine sequential launches9+1+7+8+5+7+6+6+5 = **54passed** |
| `node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` | exit0;13entries,3.76MB |
| approved host `node scripts/install-smoke.mjs` | exit0/PASS; fresh profile install/list/native hashes/0700; profile removed |
| ZIP comparison |9entries match final compiled JS, package.json, native manifest/binaries and TypeScript notices |
| source freeze/hash checks and `git diff --check` | exit0; all384source entries unchanged through final checks/package |

Earlier Stage08 native checks on the same unchanged Rust source: `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` exit0; `cargo test --workspace --locked --offline` approved host exit0,82passed/15default ignored; explicit `core_process --include-ignored`13passed and `sandbox_security --ignored`12passed including child helper/1filtered. Initial sandbox private-socket refusals were rerun with host approval. Final native release hashes match those tested binaries; deliberate OOM/security tests were not repeated after the complaint.

Root reproduced/fixed1500-delta SQLite context loss, missing active display text after raw eviction, oversized retained raw events and disposed-memory refill. Additional tests check whole-turn/character bounds, lazy read termination, failed-run exclusion, explicit scan-budget exhaustion and completed display eviction. Independent review also fixed premature terminal cancellation, swallowed persistence failure and cancellation reentrancy while preserving terminal immutability. Native approval/refusal, orphan gate, exclusive materialization and uncaptured-scratch regressions pass.

The ninth real editor launch proves overlapping distinct offline worker calls, deterministic merged proposals, separate plan/batch approvals even Auto, private scratch capture, mandatory standalone reviewer refusal/attachment, native verification/manual exact apply and restart without replay. All source writes occur in disposable fixtures. Its `/bin/true` step verifies approval plumbing, not arbitrary project correctness. Initial new GUI failures were harness mistakes (revision selection after a mode switch and a nonexistent restart helper); both were corrected before the final54-pass run. No tests were weakened to hide product defects.

## Actual measurements and limitations

[Authored scheduler observations](evidence/STAGE-08-SCHEDULER-METRICS.json): the same two40ms fake writers and one40ms advisory judge took approximately121.6ms sequentially and81.1ms with concurrency2, with equal final edits,3calls each and measured peak callbacks1/2. The single RSS sample is103092224bytes, not peak memory. Fake token reports and fixture delays are not real provider cost/quality/performance evidence.

[Corrected history observations](evidence/STAGE-08-MEMORY-METRICS.json): a96MiB-heap synthetic subprocess visited60events for both200-turn and3000-turn histories, returned40messages/40960characters each, and sampled RSS61276160bytes. Observed heap growth was176056/148408bytes. This demonstrates bounded lazy reads for the authored case; it is not a production peak-RSS benchmark. Browser heap stress and a hard Electron/Node RSS ceiling are not claimed.

## Security/permission boundaries checked

- Explicit scope/model/base/session/policy identities bind capture, dispatch, approvals and integration. Malformed/out-of-scope/stale output fails closed.
- Workers propose text only, with no tools/fallback/source authority. Unknown usage stays nullable; charged allowances are not measured spend.
- Existing SQLite/event/model/native owners are reused. Original apply remains exact, manual and revision-bound. User comments/evidence are never automatically resolved or deleted.
- Durable patch registration and exact standalone reviewer coverage prevent orphan/new-revision gate bypass. No zero-finding override exists.
- Native uncertain mutations and interrupted inference are never blindly replayed. Memory compaction affects only private views/context assembly, not durable event history or approvals.
- No real cloud API/account/subscription credential use, release, marketplace upload, commits, merges or pushes occurred.

## Skipped tests / unresolved risks

Declared profile: trusted clean local Linux x64 Git;8files,12tasks,depth3,3concurrent calls/3attempts; plans32KiB, runs48KiB, merged proposals12KiB. The broker has one native scratch lease; isolated virtual text workers are not independent project test runners. Overlaps serialize and independent conflicts require explicit reconciliation; no automatic conflict resolver or generated DAG planner is added.

Routing uses explicit cold-start order, not benchmark-trained quality scores. Provider limits are cumulative run caps, not live external quota or rolling-rate-window discovery. Remote rate backoff is bounded; scheduler Retry-After knowledge is not claimed. Unknown provider billing may exceed estimates; reported overage stops new dispatch. Interrupted runs require a new plan.

Two unit and one integration live-provider tests were skipped. Real-model quality, non-Linux/Remote/WSL, physical power loss, full license/release audit and marketplace-installed GUI are unverified. Editor development-extension E2E and packaged install/hash checks are separate evidence. General durable UI replay remains linear in history length and RPC replay can transiently materialize bounded pages. The original memory alert was not supplied, so its exact application cause remains unconfirmed despite the logged test-local OOM diagnosis and code fixes.

## Diff, artifact identity and recovery

Final [384-file source manifest](STAGE-08-SOURCE-MANIFEST.sha256) SHA256:
`3250bd6b971675e2f702fe9dec6933be7a40f79234074016d86983652c13062d`.

Final VSIX `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix` SHA256:
`cc24dd923d7463574aa632f53d72025b80e0014a04cbd8c72f8b1dffe1d1ee46`.

Native core/shim SHA256 remain `549177c973f5e38e55ba4fcce205efc6a740fff4ef174753ec886ea4015d97bf` / `98f9cb07abcea1f7b32f7055f17932d6fb72818b88e3e71410e052e0f6fda1b7`; installed permissions0700. The existing TypeScript LICENSE/ThirdPartyNoticeText are packaged; full dependency/license audit remains a later release gate.

Supplemental local archive `/tmp/agentstudio-stage08-candidate-3250bd6b9716.tar.gz` SHA256 `8550aae50ab5c8358c29689ddae1ac9d5ab979f4a8cb41ed2a944fec117a9431`. It contains matching source/manifest/package, not private databases or secret storage, and is temporary rather than a durable release backup. Earlier `8f533…` mixed checkpoints and the older `cb198…` VSIX are superseded and not this candidate.

Preserve the dirty worktree, user data and immutable evidence before rollback. Do not reset/clean all HEAD differences; restore only reviewed Stage08 paths against accepted Stage07 archive bytes. Migration8 is forward-only: restore a matching older package/data backup/profile rather than running an older binary on a migrated database. Existing native rollback/finalize remain explicit and drift-safe. Main remains untouched.

## Gate checklist

| Criterion | Result |
|---|---|
| Valid DAG, stable dependency order, scopes, concurrency/reservations | pass for declared offline profile |
| Simultaneous distinct fixture workers without lost updates; deterministic merge and judge | pass |
| Merged scratch through standalone reviewer and existing native approvals | pass |
| Pause/cancel/settlement/restart, explicit unknown usage, fail-closed uncertainty | pass |
| Reproduced memory/context/display regressions and capped verification | pass for declared deterministic cases |
| Types/lint/unit/integration/editor/package/install/source identity | pass; live skips disclosed |
| Broader platforms, real-model accuracy, production heap/peak-RSS and release audit | not run |
| Human Stage08/ADR0017 acceptance | pending |

Next stage (do not start without approval): **09 — Context optimization**. AGENTS.md requires: “Do not proceed to dependent stage until prior gates are accepted.”

Final process cleanup verification: a further Codex restart PID816455 was stopped with its verified project-only shell launcher PID1824072. Only this session’s Codex ancestor processes45680/2099682 remained. [Process evidence](evidence/STAGE-08-PROCESS-CLEANUP.json).
