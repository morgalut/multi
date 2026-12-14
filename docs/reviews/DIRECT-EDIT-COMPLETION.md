# Direct chat editing — completion evidence

Stage / task ID: DIRECT-EDIT-014 / extension0.1.6.

Status: **proposed**. Implementation verified; production security acceptance remains a human/authorized CI decision.

Base commit / workspace: `0328fe61fc306c6efc25f28744686d560380f07a`, existing `agent-studio-completion` review branch. Implementation: `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication: `/tmp/agentstudio-publication-review`. The owner's original checkout and working editors were preserved.

## Result and operation

The CODE composer defaults to **Edit files**. Enter the requested change and select 1–8 files, or **Create a new file…** in an existing directory. The selected real model produces a bounded private proposal, which is automatically staged as an immutable native diff. **View diff**, **Run verification**, **Apply to project files**, **Roll back**, **Cancel edits**, **Refresh status** and **Edit history** reuse the existing owners. Chat remains available for text-only responses.

The initial edit request grants only private model generation and scratch staging. Source Apply still requires successful verification and approval of the exact revision. Missing approval changes no original bytes. PLAN/REVIEWER remain read-only. A lost reply is reconciled without repeating generation; restart/history read persisted state. A current clean Git base and the existing supported local Linux isolation remain necessary. New directories and automatic Git commits are not added.

## Collaboration and changes

The owner explicitly requested cooperation with Claude Code in another terminal. Codex and Claude exchanged five design questions through shared handoff files about the contract, authority, capture, UI and tests. Claude implemented and released the additive backend and chat controller; Codex integrated and reviewed the combined feature, implemented browser/native wiring and ran the combined gates. File ownership was explicit, with a claim preventing concurrent controller edits. No internal GPT subagents were launched for this task.

Protocol14 adds direct-edit prepare/request/read-only get while preserving earlier schemas. The existing workflow service, event pipeline, task/approval storage, model gateway and patch reviewer remain authoritative. There are no new dependencies or database migrations. Exact touched paths and hashes are in the [change manifest](evidence/direct-edit/changed-files.json); [ADR0026](../adr/0026-direct-chat-editing.md) records the boundaries.

Review found and fixed: authored-plan deadline timers left behind without inference; repeated file pickers consuming Verify/Apply input; cancellation leaving the composer busy; history showing the earlier task review state after a patch had been applied. New failing regressions precede those fixes. Claude's initial controller implementation preceded its tests; its report recorded this and mutation checks, and Codex added the later failing integration/state regressions. The trusted generation prompt now distinguishes a complete proposal (`done=true`) from testing, approval and application.

## Verification

| Check | Actual result | Retained proof |
|---|---|---|
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks` | exit0;1,394 TypeScript tests,117 Rust tests,42 helper regressions | [Checks](evidence/direct-edit/checks/index.html) |
| Same environment, `node scripts/ci.mjs --release` | exit0; two identical packages, archive verification | [Release](evidence/direct-edit/release/index.html) |
| Same environment, `node scripts/ci.mjs --desktop` | exit0;22 integrations,84 editor tests/13 launches, install/uninstall | [Desktop](evidence/direct-edit/desktop/index.html) |
| `node apps/vscode-extension/test/live/chat-ui-live.mjs` | exit0;31 real-browser checks | [Browser results](evidence/direct-edit/browser/results.json), [edit card](evidence/direct-edit/browser/edit-ready.png) |
| `node apps/vscode-extension/test/live/direct-edit-live.mjs` | exit0;14 actual keyless Ollama checks | [Model/generated program/native test/apply/restart/rollback](evidence/direct-edit/ollama-live-final.json) |
| Exact-hash owner-profile installer; repeat installer | exit0; installed/verified0.1.6; repeat skipped | [Install](evidence/direct-edit/agentstudio-direct-edit-user-install.log), [repeat](evidence/direct-edit/agentstudio-direct-edit-user-repeat.log) |

Exact frozen public-input fingerprint: `3fc51c833962adc2106ce4329a6e8a2023cf484f3c0aeb53486b332a84de899e`. Checks, release and desktop each recorded matching before/after source identities. This report, final status and immutable evidence were finalized afterward; no executable source changed after the gates. The evidence folders retain commands, statuses, actual counts and unverified gates. Test-only fixtures replace human clicks through VS Code's Test mode; installed production builds cannot reach that interface.

Run the reproducible optional real-model example after the build:

```sh
node apps/vscode-extension/test/live/direct-edit-live.mjs
```

It requires an existing local Ollama server at `127.0.0.1:11434`, installed `qwen3:8b`, the supported Linux desktop and `/usr/share/code/code`. It downloads no weights and imports no API keys. It creates a disposable clean Git project/profile, validates the generated one-line shell program before execution/Apply, runs it through native verification, checks actual Hello World output, applies the exact diff, restarts and explicitly rolls back. It records14 checks and retained evidence under the printed temporary directory. No extra metered provider calls were made; the previous shared API budget ledger was not charged by these local tests.

## Retained failures and limits

The initial sandbox native build failed with EPERM while spawning cargo metadata; the host rerun passed. Early combined attempts caught obsolete exact-argument unit expectations, a test-double tuple signature, and lint failures in the initially copied live harness. Those were corrected; tests and lint were not disabled.

Actual qwen3:4b exhausted its output budget and failed closed. An8b response used `done=false`; prompt clarification resolved that ambiguity without increasing budgets. Other8b attempts escaped a line break incorrectly: one disposable early fixture's zero-exit test was insufficient and its later output assertion failed; another proposal was rejected by the improved pre-execution source check before Apply. These are retained rather than reported as successful. The final one-line example removes that unnecessary escaping requirement and still asserts the generated contents, actual output and exact apply/rollback. Local model quality is variable; a passing command alone never proves that a program meets its requirements. There is no automatic provider fallback or retry of the edit request.

Default suites retain2 runtime-unit skips,19 ignored Rust tests,3 optional runtime integration skips and1 optional extension integration skip. Real native execution/permissions are exercised separately by the desktop tests. Unsupported platforms, dirty-base capture and production subscription/account bridges remain unsupported or unapproved. Optional-test waivers were not authorized in this thread and were not enabled.

## Installation, review and recovery

Version0.1.6 package SHA256: `a58347036285a372de3ba6527cd4a5ec2a7f156a9e1b5a627a95f745de33cdd7`. Two independently built archives matched. The owner-profile updater installed and verified0.1.6 using this exact hash; a repeat skipped it. **Reload Window once to activate it**. Running-window activation was not forced or claimed. See the [README](../../README.md) and [installation instructions](../INSTALL.md).

Security and permission boundaries checked: mode separation; scope/model/session pinning; idempotency; bounded observation and rounds; stale identifiers; unknown outcomes; missing consent; required actual test; exact original Apply; restart and rollback. The public files were scanned against all three private test credentials and for new credential-shaped values; exact values were never printed. Existing two authored key-shaped baseline fixtures remain unchanged.

Diff and rollback / recovery notes: additive protocol and extension/controller/UI changes only; earlier contracts are unchanged. The previous reviewed package and session storage permit a deliberate rollback; an older worker rejects v14 methods. Applied project changes require the existing separately approved rollback/recovery, not a source reset. No merge, force push, original-checkout reset or owner editor restart was performed.

Gate checklist: build/typecheck/lint/contracts/runtime/permissions/state/regressions **pass**; reproducible package/install/uninstall **pass**; live desktop/model example **pass**; hosted CI pending at publication (see the review branch Actions run); human production security acceptance **not run**. Next stage: none started; dependent production gates still require acceptance.
