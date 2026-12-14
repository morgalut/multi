# Bounded autonomous plan execution — 0.1.11

Stage / task ID: stage08 follow-up / per-run autonomous option.

Status: **proposed** for the bounded option; **blocked** for unattended command/repair loops and editable background-agent templates. No production security gate accepted.

Base commit / workspace: `0be103dce4df0d6a91d181afaa9df4b6eb9cd179` on `agent-studio-completion`. Implementation uses the authorized `stage01-review-fixes` development copy. The original user checkout is preserved.

Summary and requirements covered: chat **Tasks → Autonomous: approve and run bounded plan**, also available through the command palette. Default manual behavior stays unchanged. Selecting this option asks for exact immutable plan approval, explicitly includes automatic start, then starts the same pinned run once. Existing task scheduling continues through approved dependencies and bounded attempts. Terminal messages report counts, calls, remaining gates and failure reasons, without claiming successful project execution from a model verdict. Existing retained snapshots contain actual task/model identities, timestamps, routing, usage and outcomes. No new scheduler, registry, persistence writer, policy engine or protocol version.

Changed paths and key decisions: see the explicit changed-file manifest in `evidence/autonomous/changed-files.json`. The editor owns the optional continuation; the runtime/native owners retain all limits and approvals. [ADR0031](../adr/0031-bounded-autonomous-plan-execution.md) specifies the unsupported broader request and proposed minimal broker scope-grant contract.

Security and permission boundaries checked: unanswered/denied/unaccepted/stale consent does not start work. A changed approved state/digest prevents start. An uncertain start is never resent. Only approved finite tasks execute; no new corrective call, tool, command, credential, egress or original-file authority is granted. Live desktop checks preserve separate merged-edit approval, private scratch integration, revision-bound native verification, standalone read-only review, exact original Apply and restart without replay.

Skipped tests / blockers / unresolved risks: orchestration inference in the new live editor scenario uses explicit deterministic fixtures and scripted human responses; the real extension/runtime/native process and disposable filesystem execute. This is not a new real-provider or generated-program-quality result. Its `/bin/true` verification proves the revision/permission flow, not semantic correctness. Opt-in live-provider/tool tests and platform-specific ignored Rust tests remain skipped as reported. No new cloud calls or budget spend. Native command AUTO explicitly lacks scoped rules; do not simulate human approval to implement unrestricted autonomy. Automatic repairs until arbitrary model success, user-editable skill/tool/process agent definitions and asynchronous multi-run management remain unfinished. Only Linux x64 is verified.

Diff and rollback / recovery notes: inspect the explicit source diff. Installation uses a new version and exact package checksum, never a same-version force reinstall. Reverting a reviewed code change needs a subsequent versioned release; do not automatically downgrade, reset user files or replay a process after an uncertain result. Session evidence remains in existing persistence.

Gate checklist:

- pass: opt-in exact approval → same bounded task graph → retained outcome.
- pass: denial/stale/uncertain responses fail closed; no automatic source Apply.
- pass: finite existing retry/call/token/cost/time limits retained.
- not run / blocked: fully unattended command, edit/test/repair loop and its live escape/replay/revocation security gate.
- not run: arbitrary user-project correctness, every model/provider and other operating systems.

Next stage (do not start without approval): review the scoped native run-grant ADR and security tests before enabling unattended commands; implement editable agent definitions as inert templates that never grant authority.

## Tests: commands and observed evidence

All commands ran from the authorized development copy; extension-only commands ran from `apps/vscode-extension`. Final host commands use `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH`. Node22.22.1, pnpm12.26.0, Rust1.100.1, VSCode1.147.0, local Linux x64.

| Command | Actual result | Evidence |
|---|---|---|
| `pnpm exec vitest run --config vitest.config.mts test/unit/orchestration-editor-approval.test.ts` | First3 new tests failed before implementation; final12/12 pass, exit0 | final complete extension suite below |
| `node scripts/ci.mjs --checks` | exit0;269 contracts +812 runtime +630 extension =1,711 TS;117 Rust;42 helpers; typecheck/lint/fmt/clippy pass | [checks](evidence/autonomous/checks-evidence.json), [summary](evidence/autonomous/checks-summary.txt) |
| `node scripts/ci.mjs --release` | exit0; two identical native packages plus integrity checks | [release](evidence/autonomous/release-evidence.json) |
| `AS_E2E_PHASES=1,9 node out/e2e/run.js` | exit0;14 tests/2 real editor launches; includes autonomous consent→scheduler→native gates | [targeted run](evidence/autonomous/targeted-editor.txt) |
| `node scripts/ci.mjs --desktop` | exit0;13 runtime +9 extension integrations;85 editor tests/13 launches; disposable install/uninstall | [desktop](evidence/autonomous/desktop-evidence.json), [editor](evidence/autonomous/desktop-desktop-e2e.txt) |
| `node apps/vscode-extension/scripts/install.mjs --approve-install=<exact SHA256 below>` | exit0; installed0.1.11, verified=true, reloadRequired=true, activationVerified=false | [owner install](evidence/autonomous/owner-install.txt) |
| `node apps/vscode-extension/scripts/install.mjs` | exit0; equal installed version skipped | [repeat](evidence/autonomous/owner-repeat.txt) |

Checks source fingerprint before=after: `1d139c060720f4b4fa424cad6ca835c68c7d60ff6caff7d38f024c4c4e31bc81`. Release/desktop each before=after: `4d77e0b96e6bf377ca379a2ec8676c82722f5b5abd098b277c32c4b70ebaacbb`. Between checks and release, diff review caught an accidentally substituted documentation ledger; its previous entries were restored. Executable/test source did not change. This report/evidence/final status were added after verification. Generated attribution remains the native release version. Owner window was not restarted; reload is still required.

Retained failures: sandbox native build hit `spawnSync cargo EPERM` and passed on the authorized host; first CI preflight could not find pnpm, fixed by explicit pinned PATH; next checks caught a widened string literal in the new negative test, fixed using `as const`. Final checks above pass; no tests were weakened or excluded to hide those failures. Default skips:2 runtime opt-in cases,4 integrations,19 Rust ignored tests. Zero-test binary/doc-test runners are not counted as additional passing tests.

Canonical package SHA256: `b79542771000541958ca74f4b1d5859d5cab76a323849fced3dcaf8f80732c95`. The archive itself and local profiles/credentials/databases are excluded from Git. Evidence logs preserve actual outputs, including unrelated VS Code SDK receipt warnings already documented elsewhere; passing statuses do not erase warnings or unsupported capability boundaries.
