# Stage 07 completion candidate

Stage / task ID: 07 / standalone REVIEWER and correction handoff.

Status: **proposed**, ready for human review; no production security gate self-approved.

Base commit / workspace: `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2` plus preserved uncommitted accepted stages, in `.claude/worktrees/stage01-review-fixes`. The main workspace was not synchronized. Stage06/ADR0015 was accepted by the owner's “yes approve continue” response before implementation. Its 330-file source manifest SHA256 is `2479a59b5f5e06122b2a5b07940685aad6b46c77c6ea714433f633b3868ef532`. Codex root integrated three authorized specialists (runtime/contracts, persistence/fixtures, editor) and independently reviewed cross-boundary failures; all changes remain uncommitted.

## Summary and requirements covered

Standalone REVIEWER captures declared files, whole-line selections or immutable patch sides. The deterministic adapter parses bounded TypeScript text without importing/evaluating projects or executing commands. Optional existing-gateway model analysis receives scoped immutable context and cannot request tools. Expected model, workspace, session, mode and policy are pinned across asynchronous work. Read-only Auto has the same source boundary as Manual.

Protocol v7 exposes strict schemas, bounded pagination and structured severity, uncertainty, rule/root cause, suggestions, acceptance criteria and exact citations. Citation hashes/ranges/excerpts establish provenance only. Static candidates remain supported; model candidates remain unverified even if output claims otherwise. Dedup retains distinct root causes and prefers original deterministic evidence. Patch origin distinguishes exact pre-existing static roots, newly observed roots and uncertain renamed/moved roots; model-only origin stays unknown.

Migration7 uses the existing SQLite/event owner for immutable review/finding identity, explicit human reasons, rejected/reopened ancestry, cancellation and interrupted restart. Re-review retains old evidence without silently resolving it. Explicit resolution requires current completed whole-path descendant coverage and scoped absence. Automatic memory promotion is disabled. Human acceptance never upgrades semantic proof.

The findings tree, immutable previews and native diagnostics expose evidence. Diagnostics only inspect already-open clean buffers whose hashes/excerpts match; they never open source paths. Accepted current supported findings can create a proposed correction under PLAN, with explicit selection-to-whole-file expansion. Durable pending intent precedes asynchronous planning. Existing exact plan, generated-batch, sandbox verification and original-apply approvals remain separate. The existing CodeService now refuses stale parent patch bases before reading retained patch content or dispatching inference.

Four isolated CORRECTIONS fixtures exercise expired signed JWT rejection using JOSE, actual SQLite lost updates/atomic increments, bounded mock embedding reuse/singleflight and equivalent validation extraction with a distinct-contract negative control. JOSE6.3.0 is a pinned test-only dependency already present transitively; no custom production crypto. The default fake emits no model findings; its exact known R004 correction is a disclosed simulation.

## Changed paths and key decisions

The [exact changed-path list](evidence/STAGE-07-CHANGED-PATHS.txt) contains all **72** source/fixture/protocol paths changed or added relative to the accepted Stage06 bytes. The [complete source diff](STAGE-07-SOURCE-DIFF.patch) was generated against the verified Stage06 archive, including formerly untracked files; a plain HEAD diff would mix earlier stages. No source files were deleted, and Rust sources are unchanged from accepted Stage06.

Contracts/schema generation, reviewer service/provenance/static adapter, migration/repository, worker dispatch, fake adapter, existing CodeService stale-base check, editor diagnostics/controls, commands/RPC/handshake and tests form the change. The worker now bundles the existing TypeScript parser; its upstream LICENSE and ThirdPartyNoticeText are included verbatim in the package. This does not claim a complete release license audit. The scoped decision and failure behavior are in [ADR0016](../adr/0016-readonly-reviewer.md), proposed.

Documentation/evidence paths outside the source manifest: `docs/DEVELOPMENT.md`, `docs/STATUS.md`, `docs/adr/0015-single-model-workflow.md` (human acceptance), `docs/adr/0016-readonly-reviewer.md`, `docs/adr/README.md`, this report, `STAGE-07-SOURCE-MANIFEST.sha256`, `STAGE-07-SOURCE-DIFF.patch`, and `docs/reviews/evidence/STAGE-07-{CHANGED-PATHS.txt,VERIFICATION.txt,STATIC-METRICS.json,EMBEDDING-METRICS.json}`. Prior-stage artifacts are retained.

## Tests: command → actual exit status / counts / evidence

Final Linux x86_64 checks used Node22.22.1, Rust/Cargo1.100.1, VSCode1.147.0 and Linux7.0.0-44-generic. [Verification extract](evidence/STAGE-07-VERIFICATION.txt) records commands, results and corrections. Package commands below run in `apps/vscode-extension`; Vitest commands run in the stated package.

| Command | Observed result |
|---|---|
| contracts: `../../node_modules/.bin/vitest run` | exit0; 217 passed |
| runtime: `../../node_modules/.bin/vitest run --config vitest.config.ts` | exit0; 509 passed, 2 opt-in live skipped |
| extension: `../../node_modules/.bin/vitest run --config vitest.config.mts` | exit0; 214 passed |
| runtime: `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` | approved host execution, exit0; 11 passed, 1 live skipped |
| extension: `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` | exit0; 4 passed |
| `node scripts/build.mjs --e2e --native`, then `node out/e2e/run.js` | build exit0; approved real editor execution exit0; eight launches 9+1+7+8+5+7+6+6 =49 passed |
| `cargo test --workspace --locked --offline` | exit0; 82 passed, 15 default ignored |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --include-ignored` | approved host execution, exit0; 13 passed |
| `cargo test -p agentstudio-native-core --test sandbox_security --locked --offline -- --ignored` | approved host execution, exit0; 12 passed including child helper, 1 filtered |
| `./scripts/pnpm.sh typecheck && ./scripts/pnpm.sh lint` | exit0 after approved registry access; initial sandbox DNS failed with EAI_AGAIN |
| `cargo fmt --all -- --check`; `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` | both exit0 |
| `node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` | exit0; 13 entries, 3.73MB |
| `node scripts/install-smoke.mjs` | approved disposable-profile install/list/hash/0700 checks exit0/PASS; profile removed |
| Python ZIP byte comparison | exit0; package.json, all three JS bundles, both native binaries, native manifest and both notices match build bytes |

Total TypeScript unit passes: **940**. The eighth real editor launch reviews two scoped files in Auto without source writes, retains a rejection, accepts another finding, creates a PLAN correction, uses the existing CODE/batch/test/apply gates, confirms only approved source bytes change, re-reviews, explicitly resolves and restarts. The `/bin/true` step proves exact approval plumbing only. Test-only UI scripting does not bypass runtime/native policy. A clean-buffer reload and Git checkpoint explicitly simulate human actions in the disposable fixture; the product never performs them.

Development failures were retained as evidence and corrected: persistence initially rejected durable pending handoff and inherited rejection/reopening; GUI state stayed accepted after successful backend handoff; stale parent patch context reached planning; selected context could retain omitted lines; root-cause dedup could collapse distinct claims; rename origin was overconfident. Targeted regressions and final suites cover the corrected contracts. The first buffer-refresh test timed out: final coverage now explicitly models a human reload/checkpoint and documents that product limitation. Command setup mistakes (wrong build directory, vsce path, contracts config, cached pnpm root invocation) were corrected without modifying tests to mask defects.

## Actual fixture measurements and limits

The separate nine-case authored labels produced **TP4, FP0, FN0, TN5**, precision1.0 and recall1.0 for these four narrow static patterns. This is neither held-out evaluation nor representative bug-detection accuracy. [Static metrics](evidence/STAGE-07-STATIC-METRICS.json) and fixture labels are separate from production analyzer inputs.

[R003 observations](evidence/STAGE-07-EMBEDDING-METRICS.json): eight sequential baseline calls versus one cached call; four concurrent consumers share one call; vectors remain exactly equal. Observed baseline p95 was approximately0.076ms, cache-sequence p95 approximately0.981ms including the first miss, process RSS101543936bytes. No latency/RAM improvement or real retrieval/model-quality gain is claimed. These are deterministic mock vectors in a single fixture process, not production context optimization.

## Security and permission boundaries checked

- REVIEWER source reads are a closed four-method port; no shell, scratch edits, source apply or approval authority. Mode remains separate from Auto/Manual.
- Strict snapshot, citation, scope, model/base and lifecycle validation; whole-line selection retention contains selected bytes only. Oversized/forged/stale output fails closed. No model-supplied claim becomes reproduced.
- Immutable findings/history and explicit reasons persist through restart; uncertain handoff is never automatically retried. No second database writer, model registry, policy engine or event pipeline.
- PLAN handoff retains existing approvals and stale-base checks. Original apply still requires the native exact revision/base/editor receipt path; reviewer metadata cannot authorize it.
- No API credentials, live cloud requests, account integration, subscription tokens, memory promotion, development-repository commit/merge/push or distribution occurred.

## Skipped tests / blockers / unresolved risks

The declared profile is trusted clean local Linux x64 Git; up to eight paths, sixteen immutable sides,16KiB text per side,32KiB serialized retained source and48KiB review record. Dirty live snapshots, broad repository/branch discovery, non-Linux/Remote/WSL and real-model reviewer quality are unverified. The existing native minimal runtime does not mount arbitrary project dependencies.

Static-only review still checks the selected model configuration/probe/credential prerequisites; choose built-in fake for offline review. Diagnostics require an already-open clean exact buffer; other evidence is virtual. After native replacement, explicitly reload clean buffers if needed and make a human Git checkpoint before clean-file re-review. Automatic reload, checkpoint and retention cleanup are not implemented. A cancelled/failed pending handoff needs inspection, not blind retry. The worker is about11.37MB because it bundles the existing parser. Full dependency/license and release/platform audits remain later-stage work.

Two unit and one integration live-provider tests were explicitly skipped; physical power-loss, real provider review quality and marketplace-installed GUI are not tested. Real editor development-extension E2E and packaged installation/hash checks are separate evidence. Human Stage07/ADR0016 acceptance remains the only dependency blocker to Stage08.

## Diff and rollback / recovery notes

Candidate source: **363-file** [manifest](STAGE-07-SOURCE-MANIFEST.sha256), SHA256 `e4d0e9d705478bbebc598a614bf525a333405d5fbdc0bf6481d0bfd0c17f604a`.

VSIX: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, SHA256 `a0be1776bb369197637b33899c515d7364df2d9431882188ca909491f4531174`. Native core SHA256 `549177c973f5e38e55ba4fcce205efc6a740fff4ef174753ec886ea4015d97bf`; shim SHA256 `98f9cb07abcea1f7b32f7055f17932d6fb72818b88e3e71410e052e0f6fda1b7`. Installed permissions0700.

Supplemental source/package archive `/tmp/agentstudio-stage07-candidate-e4d0e9d70547.tar.gz`, SHA256 `c3220e96698c3415ca9054c3829ede1b59c8942e27fdc52c64300fb4f8e7a0cf`; this local temporary archive is not a durable release backup. Accepted Stage06 archive `/tmp/agentstudio-stage06-candidate-2479a59b5f5e.tar.gz` SHA256 `b478fdbca098219ab5ca2294e7cccdac75876cb5c806d5f830ef55ab98342499` was verified before generating the exact diff.

Final verification: all363 manifest entries match; `git diff --check` exits0. Source manifest, VSIX and archive hashes were re-read after report preparation.

Preserve the full dirty development worktree and user data before any rollback; do not reset/clean or reverse all HEAD differences. Restore only reviewed Stage07 paths against the accepted Stage06 bytes. Migration7 is forward-only: do not run an older binary on a migrated database or delete evidence tables; restore a matching pre-upgrade data backup/profile with the matching older package. Existing native apply recovery/rollback requires exact explicit approvals and refuses drift. Source archive contains source/package only, no private session databases or secret storage.

## Gate checklist

| Criterion | Result |
|---|---|
| Scoped standalone evidence, citation/hash integrity and conservative origin | pass for declared profile |
| Read-only even Auto; no unverified finding marked proven | pass |
| Rejection, selected-finding PLAN/CODE correction, explicit re-review/resolution/restart | pass |
| Four actual correction fixtures and honest precision/recall measurements | pass for authored fixtures only |
| Unit/integration/native/editor/package checks | pass; live skips disclosed |
| Broader platforms, real-model accuracy and release audit | not run |
| Human Stage07 security gate / ADR0016 acceptance | pending |

Next stage (do not start without approval): **08 — Multi-model orchestrator**. AGENTS.md requires: “Do not proceed to dependent stage until prior gates are accepted.”
