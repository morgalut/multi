# Verification environment recovery

**Publication and warning update:** the tested branch was subsequently pushed and verified at `764fcc6`. The precise external inventory refusal and independent63/0 reproduction are documented in [the completed warning investigation](EDITOR-WARNINGS-2026-12-13.md). Earlier pending-publication wording below records the state before the owner's follow-up instruction.

Stage / task ID: resolve fresh integration/release and interrupted publication blockers.

Status: **proposed**. Fresh release, integration, editor and installation verification passed. GitHub publication remains pending the owner's requested choice about an external editor warning. No production gate is self-accepted.

Base commit / workspace: reviewed code at local publication commit `585a12f474a39c809006cdb0d653d105f296d932`, branch `agent-studio-completion`, publication checkout `/tmp/agentstudio-publication-review`. Execution used the original authorized development copy `.claude/worktrees/stage01-review-fixes`. Original checkout preserved.

Summary and requirements covered: the blocked runs were reproduced as environment restrictions, not repaired by weakening product boundaries. A bounded worker diagnostic with inherited stderr showed `ERR_INVALID_FD_TYPE: Unsupported fd type: UNKNOWN` when wrapping inherited fd3 inside the command sandbox. The worker exited70 before handshake; the old harness then timed out and logged connection resets. Captured Cargo metadata similarly failed `spawnSync cargo EPERM` in that sandbox. Approved host execution allowed both operations. Its first preflight correctly rejected missing pnpm; adding the already-installed pinned pnpm12.26.0 directory to PATH resolved that prerequisite. No product source changes were needed.

Changed paths and key decisions: this report, superseding notices in `docs/STATUS.md` and `PLAN-SETTINGS-FOLLOWUP.md`, and durable `docs/reviews/evidence/verification-unblock/` logs/HTML/JSON. Earlier failed runs remain unchanged and readable. The only source changes since the prior498-file candidate remain the already-tested model-binding controller and its regression tests.

Tests: all commands used `login:false`, ran serially, and used Node22.22.1/Rust1.100.1. `PATH` below prepends `/home/mor/.cache/node/corepack/pnpm/12.26.0` to the inherited host PATH; this is the pinned local installation, not a portable path requirement.

| Command | Actual exit / evidence |
|---|---|
| `node scripts/ci.mjs --release` (host, default PATH) | exit1 at pnpm preflight. [Preserved failure](evidence/verification-unblock/missing-pnpm-preflight/index.html). |
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --release` (approved host) | exit0; two byte-identical release builds and package verification passed. [HTML](evidence/verification-unblock/release/index.html), [exact commands/exit records](evidence/verification-unblock/release/evidence.json). |
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --desktop` (approved host) | exit0;13 runtime/native integration passes,3 explicit opt-in skips;4 Electron integration passes;61 E2E passes over11 sequential launches; install/uninstall passed. [HTML](evidence/verification-unblock/desktop/index.html), [exact commands/exit records](evidence/verification-unblock/desktop/evidence.json). |

Both successful phases verified identical public input hashes before/after: `cc54a213b27caba70398eee3d4b5769ca2b6382003a5892a97ae9409ae736afe`. Final documentation/evidence was added afterward. Source files were independently compared with the existing freeze; only the two previously documented controller/test changes remain. Prior full checks already passed on those source bytes:1,205 units,112 Rust and30 verification-script tests plus build/types/lint/format/clippy.

New VSIX SHA256: `f253f6476da53c7c2e5046b771b6602d3d5d9ab901a919de026380deef330bfc`. Native core/shim hashes remain `ee21e68145817e46cedf072f55eda4133cb918e2c151f49eca3a196b9f57e7d4` / `b3f03a43678dfac697d1a5c17a4987a723afdbb6613ce9253a0c67752655780a`.

Security and permission boundaries checked: host execution was requested through the normal approval mechanism; sandbox policy was not bypassed or weakened. Product containment, receipts, source approvals and fail-closed behavior remain intact. No credentials, account login or inference calls were used. No original-source apply, automatic merge or marketplace publication.

Skipped tests / blockers / unresolved risks: three opt-in runtime integrations remain skipped, unchanged. The earlier independent local-model quality failure remains valid. Host reruns succeeding do not establish the cause of the external daemon restarts. E2E logs contain an installed-editor warning: `[AgentHostCustomizationMarketplace] Unable to load session-bound SDK installation receipts`. Read-only inspection located it in `/usr/share/code/resources/app/out/vs/workbench/workbench.desktop.main.js` and the sessions bundle. That code catches a failure from `agentHostService.listCustomizationInstallations`, logs it and returns cached/plugin installations. This warning is not an Agent Studio native authorization-receipt failure. Every editor launch exited0. The underlying external service error is only logged as `{ name: 'Error' }`, so its precise upstream cause remains unknown. No vendor files/settings were changed or warnings suppressed. The owner requested a question about handling the remaining message; recording it and completing upload versus investigating it first was presented explicitly.

Diff and rollback / recovery notes: documentation/evidence only for this recovery; preserve older logs. Previous code commit and verified recovery Git bundle remain available. GitHub readback still showed only original `main` at `5b52ba9fa91765f5509fc9f14639d4021c627bf2` before publication. No remote branch or upload is claimed by this report.

Gate checklist: release reproducibility/content **pass**; runtime/native/Electron integration **pass**;61 E2E **pass**; install/uninstall **pass**; secret/account/provider changes **none**; external editor warning root cause **unresolved**; GitHub upload **pending**; human production acceptance **not run**.

Next stage (do not start without approval): honor the owner's requested warning-handling choice, then complete the already-requested GitHub review-branch publication without merging `main`.
