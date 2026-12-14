# Project editing, processing display and helper integration

Stage / task ID: PROJECT-EDIT-015 / extension 0.1.8.

Status: **proposed** for the integrated change. The independent paths listed below remain **blocked**; this report does not accept a production security gate or declare every project stage complete.

Base commit / workspace: `754fd3dd938ae0bfc4c0551545577d84c69a271d`, review branch `agent-studio-completion`. Implementation: `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication: `/tmp/agentstudio-publication-review`. The original checkout is preserved. Only `/root` was active at final verification; Claude's builders were stopped at handoff.

Summary and requirements covered: CODE/ORCHESTRATOR default to project editing. Type the request and **Send**; optional **Choose files** remains. The selected real model proposes bounded scope from filenames before native source capture. The first immutable diff opens directly. Chat now shows file discovery, generation, diff preparation, approval/verification waits, a spinner and phase elapsed time. These are operational status updates, not private model reasoning. Failed selection leaves a visible diagnostic and preserves an existing task's exact revision controls. Never-sent failures cannot issue runtime mutations. Native verification and exact original-file Apply/rollback approvals remain required.

Changed paths and key decisions: [complete path/hash manifest](evidence/project-edit/changed-files.json), [ADR0027](../adr/0027-automatic-project-edit-scope.md), [handoff gates / ADR0028](../adr/0028-helper-handoff-gates.md). Additive protocol15 adds `workflow.edit.locate`; older maps remain frozen. Discovery uses at most256 filtered filenames,24KiB RPC input,2048 output tokens,32KiB context and30 seconds per attempt. One known metadata rejection may trigger one replan; unknown outcomes are never resent. It grants no command or original-file authority. Narrowing only drops unsolicited documentation when a create request also selects a new code file; the proposed/used/dropped paths are logged. It never invents a new path from language heuristics.

Claude handoff integration: A persistent errors, B documentation narrowing, D typed command routing and F exact replacements were reviewed and integrated with Codex's existing progress/discovery changes. C is integrated as parse-only syntax validation, without an extra inference. E and C1 are not integrated. Claude's isolated results are attribution, not substitutes for the combined commands below. Earlier independent Claude read-only review also identified wrong-target creation heuristics and misleading semantic-verification claims; all path-creation shortcuts were removed, and command receipts are labelled honestly.

Existing-file edits may use ordered exact replacements. Nonempty oldText must match exactly once, including overlapping occurrences; literal slicing preserves `$&`/`$1`. Expansion is checked against the existing full-file/frame bounds and persisted as ordinary full-text proposals before approval. Syntax parsing executes nothing, skips unsupported/JSONC formats honestly, strips engine source excerpts from JSON errors and never spends an unapproved extra round. Parsing is not runtime correctness.

Typed `run ls` conservatively prefills the existing exact-argv approval flow; ambiguous prose keeps its original edit/chat route. Controls are refused. Shell/launcher detection is UX guidance, not a security boundary. The native sandbox currently supplies BusyBox tools rather than host Node/npm/Python. Each approved process remains bounded, network-denied and pinned to session/policy/snapshot metadata.

The local Ollama sampler receives native schema hints for discovery. Union-shaped code output uses documented native JSON mode before dispatch, with thinking disabled and temperature0; strict runtime V2 validation still applies. The failing schema-constrained request and successful JSON-mode replays were retained. This is neither automatic retry nor cloud fallback. See [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) and [thinking controls](https://docs.ollama.com/capabilities/thinking).

Tests: exact commands, observed statuses and persistent evidence:

| Command (from repository root) | Observed result | Evidence |
|---|---|---|
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks` | exit0;263 contracts +803 runtime +595 extension tests;117 Rust tests;42 helper regressions; build/types/lint/fmt/clippy pass | [checks report](evidence/project-edit/checks/index.html) |
| same PATH, `node scripts/ci.mjs --release` | exit0; two identical packages; archive verification pass | [release report](evidence/project-edit/release/index.html) |
| same PATH, `node scripts/ci.mjs --desktop` | exit0;22 integration tests;85 editor tests across13 launches; disposable install/upgrade/skip/uninstall pass | [desktop report](evidence/project-edit/desktop/index.html) |
| `node apps/vscode-extension/test/live/tic-tac-toe-live.mjs` | exit0, three consecutive real DOM/model/native/game runs | [repeatability](evidence/project-edit/live-repeatability.json) |
| `node /tmp/agentstudio-punctuation-live.mjs` (identical final test source, recorded driver) | exit0,23 real-model create/edit/verify/apply/restart/rollback checks | [live result](evidence/project-edit/create-edit-live/result.json) |
| `node apps/vscode-extension/test/live/chat-ui-live.mjs` | exit0,36 real-browser checks | [browser results](evidence/project-edit/browser-result.json) |

Frozen public-input fingerprint for those three serial gates: `ba48710c526468291289c538c59965a38c1279ec73ae0b88e0e98f4527174b16`. Report/status/evidence were added afterward; production source and package bytes were not changed. The final test-only smoke corrections were made before that freeze. CI default skips remain explicit:2 runtime unit,19 Rust ignored,3 runtime integration and1 extension integration. The separate opt-in real-model tests below were actually run. Other operating systems, Remote/WSL, cloud-provider live calls and production subscription/account isolation were not verified by this update.

Live proof:

- **Actual typed prompt:** `Create a tic tac toe game`, submitted through the real VS Code webview DOM with actual local `qwen3:8b`, passed **3/3 consecutive post-fix runs**. Each recorded21 application checks plus9 candidate and9 applied-gameplay assertions. It generated an immutable diff, preserved originals until exact Apply, ran a native verification command, matched approved file hashes and played the applied result in real sandboxed Chromium with network URLs blocked. Gameplay covered nine cells, alternating turns, occupied cells, X/O wins, draw detection and blocking moves after a win. New games use ordinary browser reload: the generated page has no Restart button. [Repeatability](evidence/project-edit/live-repeatability.json), [first run](evidence/project-edit/game-first/result.json), [second](evidence/project-edit/game-second/result.json), [third](evidence/project-edit/game-third/result.json), [applied game screenshot](evidence/project-edit/game-third/applied-game.png).
- Each game run also typed `run ls`, ran a deliberately missing executable (exit69), then typed `run ls` again (exit0). The first Run command button executed a real isolated printf. Later commands settled after the failure; no automatic retry or model execution authorization was added. Approval answers were scripted only through the existing test-mode consent seam; real native processes ran.
- Actual local-model create/edit/restart/rollback canary passed **23 checks**: new shell file and Hello World stdout, missing consent leaving originals absent, native execution, exact Apply, restart recovery, rollback, existing README edit, actual grep verification and byte-exact restoration. [Result](evidence/project-edit/create-edit-live/result.json), [reproduction details](evidence/project-edit/create-edit-live/reproduction.json). Reproduce with `node apps/vscode-extension/test/live/direct-edit-live.mjs` after building; it needs an existing local qwen3:8b and the supported desktop/isolation environment.
- Real Chromium rendering of the shipped chat bundle passed **36 checks**, including discovery with zero paths yet, advancing elapsed time without messages, generation state, duplicate-action blocking and review transition. [Processing screenshot](evidence/project-edit/processing.png), [browser result](evidence/project-edit/browser-result.json). This screenshot uses projected browser fixture state; the separate real-editor game test also asserted a visible busy processing card during actual inference.
- No new metered API requests, credential imports, weight downloads or account logins were used. Native/RPC/memory limits were retained. Tests run serially by gate with one Cargo build job; the progress view adds one timer, cleared on unload. No memory benchmark gain is claimed.

Retained failures and analysis: [live failures](evidence/project-edit/retained-live-failures.json), [create/edit harness failures](evidence/project-edit/retained-create-edit-failures.json), [sandbox failure](evidence/project-edit/sandbox-failure/summary.txt). Early games failed on invalid/overlong model JSON or nonexistent parent directories; no originals were applied. A test initially asserted before asynchronous rendering completed; its bounded DOM wait was corrected. Another required an unrequested Restart button; core gameplay was then tested with standard page reload and the limitation retained. Older create/edit canaries included `/no_think` in user text: direct local probes returned empty scope for that marker and correct filenames for the same instructions without it. The product already sets the API thinking parameter, so the obsolete test marker was removed. A subsequent test expected a line without a period despite its request and actual output including one; assertions now match the exact requested period. The sandbox-only full check failed with EPERM binding required loopback sockets; the host rerun passed. No failed test was relabelled as a pass, and no model-output string was heuristically repaired.

Security and permission boundaries checked: PLAN/REVIEWER refusal, stale model/session/policy/base checks, strict versioned input/output validation, path/symlink/secret checks, private staging, bounded dispatch/loops, exact approval, missing approval, verified native execution, immutable hashes, restart reconciliation, running-verification refusal and byte-exact rollback. Full desktop tests use deterministic providers for their fixtures; real-model scenarios are explicitly separated above. Original files in the owned disposable fixtures changed only after exact approved Apply. Source/evidence secret scan: `0 exact matches for the3 private test keys;0 new key-shaped matches in changed files/evidence (see secret-scan.json)`.

Skipped tests / blockers / unresolved risks:

- Root-guidance automatic transfer remains off; patch E would mutate frozen schemas in place and needs a versioned, scrubbed, pinned opt-in design.
- Extra syntax-repair calls beyond maxRounds remain off pending the owner's explicit choice and a versioned task grant.
- New-folder support C1 remains unmerged: its journal records planned directories, creating a potential ownership ambiguity if competing mkdir races with recovery. This is a code-review finding, not a reproduced exploit. Current creation requires an existing parent directory. ADR0028 records the minimal ownership/recovery design and required tests.
- Optional verification is not enabled through the handoff; current v14 direct requests remain fixed to required verification. A waiver needs explicit owner authorization and a versioned contract/gate.
- Model quality, bounded project-map completeness and parser completeness remain limits. No universal prompt, platform or semantic-verification guarantee. Human production/security acceptance remains unapproved.

Diff and rollback / recovery notes: no database migration or persisted edit-format change. All additions reuse the current workflow/model/context/event/database owners. Review source changes via the manifest; archive SHA256 is `31dac71cbfe2513b5e68f455b820b3d0372f511abaf6bc762e7abcfaea4645ee`. The owner updater installed and verified0.1.8, and a repeat skipped. [Install receipt](evidence/project-edit/owner-install.log), [repeat](evidence/project-edit/owner-repeat.log). The running owner window was not restarted; **Reload Window once** is still required and activation is not claimed. Back up session data before reverting source/package; follow [recovery precautions](../RECOVERY.md). No force reinstall, downgrade, merge, main push or dependent-stage start.

Gate checklist:

| Criterion | Result |
|---|---|
| Exact game prompt through actual chat, candidate and applied gameplay | pass,3 observed consecutive runs |
| Processing display, timer and review transition | pass |
| Repeated typed commands after an execution failure | pass |
| Real-model create/existing edit/approval/restart/rollback | pass,23 checks |
| Contracts, static checks, unit/native/conformance and helper suites | pass; default skips listed |
| Desktop/integration/install/uninstall | pass |
| Reproducible package, exact owner install, repeat skip | pass |
| Secret-free changed files and evidence | pass |
| New-directory recovery / optional verification / extra repair / automatic guidance | blocked / not enabled |
| Human production security acceptance; other platforms; live cloud-provider matrix | not run / not accepted |

Next stage (do not start without approval): resolve the explicit ADR0028 gates and the two pending owner choices. No agent self-accepts them.
