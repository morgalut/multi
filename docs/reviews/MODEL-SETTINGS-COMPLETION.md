# Model settings and stage selection — completion candidate

Stage / task ID: owner-requested model settings / real-provider chat / stage model selection follow-up.

Status: **proposed**. Technical local gates passed; this report does not accept production security or distribution gates.

Base commit / workspace: publication branch `agent-studio-completion` at `29119b8c7680fc1a0f016ab9bef3e4b49502c47f`. Implementation/test copy `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication copy `/tmp/agentstudio-publication-review`. The implementation copy has stale Git worktree metadata; it was not repaired and the original checkout was preserved. Public changes are mirrored with content hashes in [changed paths](evidence/model-settings/changed-paths.json).

Summary and requirements covered:

- The chat toolbar and view title expose **⚙ Model settings**, using native prompts for provider endpoints, password-masked API keys, connection updates and model selection. Existing SecretStorage and private runtime credential handoff are reused. Secrets and file paths never enter webview intents.
- Production chat, workflow and orchestration reject Fake targets and implicit fallback. Unconfigured chat fails before its message transaction commits. Fake adapters remain explicit test fixtures only; the extension requests them exclusively in `ExtensionMode.Test`.
- **Choose model for a stage** compares reported capabilities for chat/planning/coding/review and changes the current session model for the next action. Unknown capacities/costs remain unknown. This is neither a measured quality ranking nor a saved automatic stage scheduler.
- **Assign models to orchestration tasks** chooses an independent real model per reader/writer/judge task before the existing immutable plan review, cost budget and explicit approval. Existing approved/running work keeps its pinned models. ORCHESTRATOR mode must be selected by the human.
- Existing local-only loopback Ollama connections support explicitly approved named-model downloads and single regular non-symlink GGUF imports up to16GiB. Ollama must already run; there is no runtime installer or automatic executable launch. Imports hash/upload with64KiB streaming buffers instead of loading full weights into app memory.

Changed paths and key decisions:

- New contracts/schema: `packages/contracts/src/model-assets.ts`, its export/generator/conformance tests, and `protocols/schemas/model-assets-v11-methods.schema.json`. Negotiation and RPC clients/worker add v11; prior schemas remain frozen.
- New runtime owner: `packages/runtime/src/models/assets.ts`; RuntimeService integration, existing model gateway/HTTP transport extensions and worker test bootstrap. One active operation, exact session/policy/connection/file approval hash,120second TTL,20minute deadline, bounded records/bytes/waits/polls and no mutation retries or redirect replay.
- New UI: `apps/vscode-extension/src/model-settings.ts` and `model-stages.ts`; extension commands, native orchestration editor, toolbar, strict intent and production setup state. Fixture callers explicitly opt into test models rather than weakening production defaults.
- Documentation: README, INSTALL, DEVELOPMENT, STATUS and ADR0022/index. Archived warning-probe `.mjs` renamed to `.mjs.txt` byte-for-byte so evidence is not linted as executable application code; restrictions were not relaxed.

Tests: exact commands, actual results and retained logs:

Run from the implementation root with `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH`. All three commands ran serially with approved host execution on Linux x64, Node22.22.1, pnpm12.26.0, Rust1.100.1; editor VS Code1.147.0 / Electron43.8.9 / Node24.22.1.

| Command | Actual result | Evidence |
|---|---|---|
| `node scripts/ci.mjs --checks` | exit0; contracts245, runtime698, extension292; scripts30; Rust112; build/types/lint/fmt/clippy pass | [readable results](evidence/model-settings/checks/index.html), [JSON](evidence/model-settings/checks/evidence.json) |
| `node scripts/ci.mjs --release` | exit0; two byte-identical packages and package/license validation | [results](evidence/model-settings/release/index.html), [JSON](evidence/model-settings/release/evidence.json) |
| `node scripts/ci.mjs --desktop` | exit0; runtime/native13, Electron/bundled worker5, editor64 across11 launches; fresh install/uninstall and installed bytes/native digest checks pass | [results](evidence/model-settings/desktop/index.html), [JSON](evidence/model-settings/desktop/evidence.json) |

All three phases report unchanged before/after public-input fingerprint `7e1bce5342dd89b25fd0a656a1db273bb130a3619c88e5e2d8656e01ecd63af9`. Review documentation/evidence were added afterward; no tested executable source changed. Reproducible VSIX SHA256: `85e176a107c9fc6306d0ba31fa3438dc169287d50c56835287470fec95bf1dae`.

Failures were retained and analyzed:

- Red tests first showed missing backend/UI modules. Regression failures then reproduced redirect replay for string-body mutations and shutdown waiting behind asset cleanup; both were fixed. A detached terminal-audit rejection was reproduced and fixed so unknown operation state does not crash the worker.
- Editor runs initially expected the old Fake startup label, an unmarked model row and protocol10. Updated assertions reflect real-provider setup, the selected-model checkmark and additive protocol11. The protocol assertion interrupted MCP setup and caused downstream failures; no consent/permission tests were removed. See [startup](evidence/model-settings/failure-startup-label/index.html), [selection](evidence/model-settings/failure-selected-row/index.html), [protocol](evidence/model-settings/failure-protocol-fixture/index.html).
- Code review removed a redundant assignment that re-enabled the unconfigured chat input. Backend enforcement was already covered independently.
- Install verification correctly rejected a package built before the last UI fix. Rebuilt twice, then reran the complete desktop phase successfully. [Stale-package evidence](evidence/model-settings/failure-stale-package/index.html).
- SQLite experimental notices and upstream VS Code AgentHost/Copilot receipt warnings remain visible in raw logs. They are not passing assertions or hidden failures; see the separate [warning investigation](EDITOR-WARNINGS-2026-12-13.md).

Security and permission boundaries checked: unconfigured production refusal with no committed message, no Fake selection/probe/fallback, strict webview intent, v11 method gating before validation, denied/absent consent makes no transfer, stale/wrong/single-use approval rejection, pinned file checks, streaming upload digest, cancellation when a transport ignores abort, terminal audit failure, immediate chat abort during shutdown, immutable orchestration models, ordinary broker consent/state/analytics and cross-layer regressions. Test API keys are authored sentinels; no user credentials were placed in fixtures, logs or artifacts.

Skipped tests / blockers / unresolved risks:2 runtime unit skips,19 ignored native opt-in cases and3 runtime integration skips are retained in raw results. No live cloud inference, real weight download or real Ollama quality/capacity benchmark was run for this feature; Ollama transfer endpoints were exercised through loopback fixtures, including actual worker/streamed file IO. The separately managed Ollama server owns registry egress, disk and inference memory. Cancellation can leave cached blobs and does not prove remote rollback; missing terminal responses/restarts remain unknown and are never replayed. Windows/macOS/ARM/Remote/WSL remain unverified. Human security/distribution acceptance and external harness activation remain unresolved gates.

Diff and rollback / recovery notes: exact changed public paths/hashes are retained in the manifest. No database migration, second registry, event writer, policy engine, user profile modification or original-source application was introduced. Revert the feature commit on the review branch and reinstall the prior reviewed VSIX to recover; model files already written to Ollama require deliberate server-side cleanup. Do not automatically retry an unknown transfer. Source publication is separate from Marketplace publication or production acceptance.

Gate checklist: requirements pass; conformance/permissions/state/analytics pass; integration/editor/install pass; reproducibility pass; public-secret scan recorded at publication; live model quality not run; other platforms not run; human production gate not accepted.

Next stage (do not start without approval): human review of ADR0022 and this candidate; production harness/account activation remains disabled.
