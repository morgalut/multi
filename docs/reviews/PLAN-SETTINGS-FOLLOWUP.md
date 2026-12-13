# PLAN/model settings follow-up

**Superseded verification status, 2026-12-13:** approved host release/integration/desktop/install reruns now pass. Earlier failures below are historical evidence. See [verification recovery and current remaining warning](VERIFICATION-UNBLOCK-2026-12-13.md). GitHub upload remains pending the owner's requested warning-handling preference.

Stage / task ID: remaining configuration race, startup README and GitHub publication.

Status: **proposed; fresh integration/release/desktop gates blocked**. The exact outside-app performance setting remains unidentified. This report fixes a reproduced model-binding defect, without claiming an unspecified control is repaired.

Base commit / workspace: implementation remains in `.claude/worktrees/stage01-review-fixes`. Its Git pointer targets missing former worktree metadata. The original checkout was preserved. Publication uses a separate `/tmp/agentstudio-publication-review` checkout based on GitHub `morgalut/multi` commit `5b52ba9fa91765f5509fc9f14639d4021c627bf2`.

Summary and requirements covered: a delayed `session.getModel` response could replace a newer model selection/event, a newer refresh, or state after disposal/restart. Reads now carry a generation plus the existing session/replay scope. Superseded reads fail `STALE_BASE`; invalid lifecycle/scope fails `UNKNOWN_OUTCOME`. They cannot overwrite the current displayed binding or replay a mutation. Active jobs retain their approved settings. No guessed performance setting or native live RAM/CPU update RPC was added.

Changed paths and key decisions:

- `apps/vscode-extension/src/session-controller.ts`: invalidate pending reads on selections/events; check scope and generation before adoption.
- `apps/vscode-extension/test/unit/model-view.test.ts`: five deferred-response regressions for selection, event, newer refresh, disposal and same-session restart.
- `README.md`: concise clone/build/install/start/model/approval/test instructions replace the obsolete design-kit description.
- This report, `docs/STATUS.md`, `PLAN-SETTINGS-SOURCE-MANIFEST.sha256`, `evidence/plan-settings/`: preserve commands and failures. Earlier final reports remain historical.

Tests: all shells used `login:false`; test groups ran sequentially. Commands and actual evidence:

| Command | Actual result |
|---|---|
| `../../node_modules/.bin/vitest run --config vitest.config.mts test/unit/model-view.test.ts` (extension directory, before fix) | exit1;5 new failures/9 passes. [Before](evidence/plan-settings/agentstudio-binding-refresh-before.log). |
| `../../node_modules/.bin/vitest run --config vitest.config.mts test/unit/model-view.test.ts test/unit/model-commands.test.ts test/unit/session-controller.test.ts` | exit0;65 passes. [After](evidence/plan-settings/agentstudio-binding-refresh-after.log). |
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks` (approved host rerun) | exit0;234 contracts +685 runtime +286 extension =1,205 unit passes;2 live skips;112 Rust passes/19 ignored;30 verification-script passes. Build, types, lint, Rust format/clippy pass. [HTML](evidence/plan-settings/checks/index.html), [exact argv/results](evidence/plan-settings/checks/evidence.json). |
| Same checks in restricted command sandbox | exit1; runtime670 passes/15 failures/2 skips,12 uncaught errors including `listen EPERM`. [Failure](evidence/plan-settings/sandbox-checks-failure/index.html). Passing host rerun is separate evidence. |
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --release` | exit1 at captured Cargo metadata: `spawnSync cargo EPERM`. [Failure](evidence/plan-settings/sandbox-release-failure/index.html). Normal sandbox retry failed too. Approved host rerun requests were aborted during daemon restarts; no execution evidence. |
| `../../node_modules/.bin/vitest run --config vitest.integration.config.ts` (runtime directory) | exit1;1 pass/10 failures/5 skips,10 IPC errors including connection resets. [Log](evidence/plan-settings/agentstudio-plan-final-runtime-integration.log). Host rerun request aborted during restart; unresolved in this run. |

Security and permission boundaries checked: mode/approval/resource policies unchanged; no additional model dispatch, credential access, paid experiments or original-source application. Generated notices partially rewritten by a non-native build were restored byte-for-byte from the prior reviewed archive; dependencies and bundled modules are unchanged. No new release artifact is claimed. Publication excludes secrets, databases/profiles, dependency/build directories and VSIX binaries; includes all source and public evidence. User explicitly requested GitHub publication; a review branch preserves `main` and does not accept production gates.

Skipped tests / blockers / unresolved risks: fresh desktop E2E and install/uninstall not run after this fix because host execution requests were interrupted. Prior61 E2E/integration/install results apply to the earlier candidate. Current integration/release failures remain visible. Exact performance setting name/value/UI still needed for that separate symptom. Earlier independent local-model quality failure remains documented; no new inference spending. Publication progress is separate evidence, not established by this report.

Diff and rollback / recovery notes: only the controller and regression-test files differ from the prior498-file source freeze; the new manifest records current hashes. Revert that small delta to restore earlier behavior. No schema/database migration. Original checkout/Git metadata preserved. Planned GitHub branch: `agent-studio-completion`; no force push or automatic merge.

Gate checklist: reproduced regression **pass**; targeted/full unit/static/Rust checks **pass**; fresh integration **fail** in command sandbox; fresh release **fail** in command sandbox; approved host reruns **not run**; fresh desktop/install **not run**; human production security acceptance **not run**.

Next stage (do not start without approval): resolve the host execution blocker and rerun release/integration/desktop gates. No dependent feature stage started.

Publication update — 2026-12-13: the first connected-GitHub tree upload was aborted during another daemon restart, without a returned tree SHA; no remote commit/ref mutation was requested. The prepared local branch remains the recovery copy. Both provided API keys were checked against public snapshot bytes with zero matches. Existing license text, raw logs and historical patch evidence retain their original whitespace; the touched controller/test/README/status/report pass `git diff --cached --check`. Remote upload remains blocked, not completed.
