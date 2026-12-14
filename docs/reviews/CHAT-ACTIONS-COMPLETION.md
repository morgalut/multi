# In-chat session and model actions

Stage / task ID: owner-requested chat toolbar follow-up.

Status: proposed; local technical verification passed, no production gate acceptance.

Base commit / workspace: `cb4e9c33feedd4d9d02e58143ab84b8d8279e0db`, review branch `agent-studio-completion`; authorized implementation copy `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`, publication copy `/tmp/agentstudio-publication-review`. Original checkout preserved.

Summary and requirements covered: chat now directly exposes **New session**, **Change model**, and **⚙ Settings**, with readable labels in a wrapping, keyboard-accessible top toolbar. New session creates a fresh conversation through the existing controller and preserves prior history; active chat blocks it. A fresh session requires selecting a real model. Change model opens the existing selection flow for future messages; active work stays pinned. Settings opens provider/key/local-model configuration. Native prompts are reached from chat without using the command palette.

Changed paths and key decisions:

- `apps/vscode-extension/src/webview/client/main.ts`: visible chat toolbar, initial/runtime-disabled states and active-run guard.
- `apps/vscode-extension/src/webview/messages.ts`: strict `newSession` and `selectModel` intents; no credentials, session IDs, model IDs or approval arguments accepted.
- `apps/vscode-extension/src/webview/provider.ts`: delegates to existing controller/commands, retaining error notification/redaction and server-side guards.
- `apps/vscode-extension/test/unit/chat-actions.test.ts`, `webview-messages.test.ts`: routing, refusal visibility and forged-authority rejection. Targeted regression run failed4/passed25 before implementation; passed29 afterward. The new rejection cases passed before the fix as expected.
- `apps/vscode-extension/test/e2e/suite/phase4.ts`: settings/selection through webview intents and a new real-worker fresh-session/model-selection test. No fake production fallback or permission test removed.
- README, STATUS and this report: user controls, exact verification and limitations. Full changed-path hashes are in [the manifest](evidence/chat-actions/changed-paths.json).

Tests: run serially from implementation root with `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH` under approved host execution. Linux x64, Node22.22.1, pnpm12.26.0, Rust1.100.1; editor VS Code1.147.0 / Electron43.8.9 / Node24.22.1.

| Command | Actual result | Retained evidence |
|---|---|---|
| `../../node_modules/.bin/vitest run --config vitest.config.mts test/unit/chat-actions.test.ts test/unit/webview-messages.test.ts` from extension root | before exit1,4 failed/25 passed; after exit0,29 passed | [before](evidence/chat-actions/before.log), [after](evidence/chat-actions/after.log) |
| `node scripts/ci.mjs --checks` | exit0;245 contract,698 runtime,298 extension tests;112 Rust;30 script regressions; build/types/lint/fmt/clippy pass | [readable results](evidence/chat-actions/checks/index.html) |
| `node scripts/ci.mjs --release` | exit0; two identical packages, license/content checks pass | [results](evidence/chat-actions/release/index.html) |
| `node scripts/ci.mjs --desktop` | exit0;13 runtime/native +5 bundled-worker integrations;65 editor tests across11 launches; fresh-profile installation/byte verification/uninstallation pass | [results](evidence/chat-actions/desktop/index.html) |

All three CI phases retained identical before/after source fingerprint `80461add7616cd1c41bc5a47558c6d6082952c9f74af6b32bfe6330af8d8861d`. Documentation/evidence were added afterward without changing tested executable source. Reproducible VSIX SHA256 `3dc79890d48f9b7f8a1b607a6327aa4b9febec63253584b7902e9f75178553bb`.

Security and permission boundaries checked: strict untrusted intents, native model selection and credential boundaries unchanged, no arbitrary commands/source writes, existing active-session refusal visibly retained, real model required, immutable active-run settings, durable history and existing consent/state/orchestration suites. No paid inference or real model-weight downloads.

Skipped tests / blockers / unresolved risks: retained default skips are2 runtime units,19 ignored native opt-in cases and3 optional runtime integrations. No native browser automation clicks were asserted: editor tests exercise the validated webview intent dispatch and loaded client readiness, while label/disabled-state wiring was reviewed in source. Other platforms remain unverified. Existing upstream editor warnings remain visible in raw results. Human release/security gates remain unaccepted.

Diff and rollback / recovery notes: no DB/protocol migration, new backend service, registry or user-profile mutation. Revert this follow-up commit and reinstall the prior reviewed VSIX to recover. Prior sessions remain in the existing database.

Gate checklist: requested controls pass; strict-intent/routing/error tests pass; editor/integration/install pass; reproducibility pass; other platforms not run; human production acceptance not granted.

Next stage (do not start without approval): human review; external harness/account activation remains disabled.
