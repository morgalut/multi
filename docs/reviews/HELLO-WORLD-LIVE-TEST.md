# Real Hello World editor test and default-budget correction

Stage / task ID: owner-requested real Agent Studio chat/file-generation test.

Status: **proposed**. The real local-model test and supported-profile checks passed; no human production/security gate is self-accepted.

Base commit / workspace: `832ab11f304eb50140493561aa434a146e4d285e`, review branch `agent-studio-completion`. Development: `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication: `/tmp/agentstudio-publication-review`. Original project preserved.

Summary and requirements covered: used the already installed Ollama `qwen3:4b` through Agent Studio in disposable VS Code profiles/projects. Chat returned the correct JavaScript and run command. The initial test parser mistook a closing diff fence for an untagged JavaScript block; the actual response is retained. An anchored JavaScript-fence parser validated the existing reply without sending it again. The generated program passed `node --check` and execution printed exactly `Hello, world!` (exit0).

The subsequent real workflow reproduced a product issue: default UI plans split4096 output tokens over3 coding rounds, giving the first code response1365 tokens. The local model exhausted that cap with finishReason `length`; task failed before edits. Plan approval had succeeded, and no original source was changed. The final fix changes only new UI plans to1 coding round, making the complete existing4096 allowance available to one atomic proposal. Context/time/edit/token limits and the deterministic runtime allocator are unchanged. Existing approved plans retain their pins; multi-round API plans remain supported with their original bounded allocation. Complex tasks can require separately scoped plans.

Changed paths and key decisions: [path/hash manifest](evidence/hello-world-live/changed-paths.json). `apps/vscode-extension/src/workflow/editor.ts` changes the default maxRounds from3 to1; its real UI-command unit regression first failed against3, then passed. Package/studio/runtime build identifiers are0.1.3; README/INSTALL explain the precise chat-versus-workflow path and current version. No schema, protocol, provider adapter, permission engine, runtime allocator, database writer or new dependency changed. An intermediate adaptive runtime-allocation experiment failed the existing multi-round provenance fixture and was discarded; the final runtime allocator/test files are byte-identical to the base. Keeping deterministic request slices avoids treating provider usage metadata as extra request authority.

Tests: local Linux x64, Node22.22.1, pnpm12.26.0, Rust1.100.1, VS Code1.147.0. Pinned pnpm directory prepended to PATH for CI. Heavy runs were serial.

| Command | Actual result | Evidence |
|---|---|---|
| `node packages/runtime/test/live/local-model-inventory.mjs` | exit0; installed local models available; no cloud call | model selection is recorded in live editor evidence |
| `node /tmp/agentstudio-hello-live-run.cjs` | final exit0;15 checks passed: real binding, scoped plan, refused unapproved execution, exact plan/scratch approvals, captured native new-file revision, diff view and unchanged original source | [result](evidence/hello-world-live/workflow-after.json), [log](evidence/hello-world-live/workflow-after.log), [harness](evidence/hello-world-live/editor-harness-source.txt), [launcher](evidence/hello-world-live/editor-launcher-source.txt) |
| `node --check /tmp/agentstudio-hello-world-proposed.js`; `node /tmp/agentstudio-hello-world-proposed.js` | both exit0; output `Hello, world!`; file SHA256 equals the native captured creation revision | [program](evidence/hello-world-live/hello-world.js), [execution](evidence/hello-world-live/execution.json) |
| `node scripts/ci.mjs --checks` | exit0;1277 TypeScript tests (246 contracts,707 runtime,324 extension),112 default Rust tests,41 script regressions, types/lint/schema/fmt/Clippy pass | [results](evidence/hello-world-live/checks/index.html) |
| `node scripts/ci.mjs --release` | exit0; two identical0.1.3 packages; archive/license verification passed | [results](evidence/hello-world-live/release/index.html) |
| `node scripts/ci.mjs --desktop` | exit0;18 integrations,67 editor tests/11 launches; disposable install/version skips/integrity/uninstall passed | [results](evidence/hello-world-live/desktop/index.html) |
| `node apps/vscode-extension/scripts/install.mjs` | exit0 installed/verified0.1.3; repeat exit0 skipped | [upgrade](evidence/hello-world-live/user-upgrade.log), [skip](evidence/hello-world-live/user-skip.log) |

The live test spans multiple isolated editor sessions: the first session's real chat response is explicitly reused, while the failed and corrected workflow tests use new sessions/plans. Five local model inference calls in total; no API credential reads, paid API calls, model downloads or automatic fallback. The final native diff creates only `hello-world.js`, beforeHash null, with the same bytes independently executed by the developer test. Host Node execution is separate from product native-command verification; original apply was not approved or performed. This is one small-program correctness check, not a general model-quality benchmark.

All final CI phases retained before/after source fingerprint `b3ee166f37a943bb6b2cae8370f6c4745d1da2413f6ca36b620f9a211d093899`. Live test used bundles built by those frozen checks. README workflow clarification, STATUS/report/evidence were added after verification; executable source unchanged. Reproducible0.1.3 VSIX SHA256 `383e78fa754ab1c455fb622d4e6748598cd12a06c86ee2b463c429772e174b49` matches the owner-profile installation. The owner window was not restarted; reload once to activate.

Security and permission boundaries checked: real-model binding and local-only egress, no fake inference, refused unapproved plan execution, model-generated edits held until exact scratch approval, native scoped new-file capture and immutable diff, no original apply, finite coding rounds/deadlines/output limits, no secret handling, no automatic retry/fallback. Test windows closed normally when the harness finished; the owner's editor/session was not closed.

Failures / skips / unresolved risks: [initial parser failure and real chat response](evidence/hello-world-live/chat-first-parser-failure.json); [real token-cap failure](evidence/hello-world-live/workflow-before.json); [failing UI regression](evidence/hello-world-live/ui-regression-before.log); discarded allocator evidence is retained separately. Final suites retain2 live unit skips,3 integration skips and19 native opt-in ignored tests. No cloud-provider/model compatibility claim, other-platform claim, original-apply test or owner-window activation claim. Chat returns text; file generation uses Create Implementation Plan and separate approval commands. Production account sign-in remains blocked by its existing gates.

Diff and rollback / recovery notes: review the small UI default/version diff and exact manifest. No DB/credential/session migration. Revert source if needed; deliberate installed-version recovery requires separate action because the updater refuses downgrades. Failed evidence is preserved and was not counted as a passing gate. Public files are scanned before publication.

Gate checklist: pass — real local chat/code, syntax/output/hash proof, consent/state/scratch/diff controls, regression/static/native/integration/editor/release/install verification and README. Not run — live cloud APIs, other platforms, original apply and reloaded owner-window activation. Blocked — existing production account/security approval.

Next stage (do not start without approval): no dependent stage started.
