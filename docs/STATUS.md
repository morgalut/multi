# Implementation ledger

## Installation checkout clarification — 2026-12-14

Status: **proposed / documentation verified**. Owner ran the release instructions from `/home/mor/Desktop/multi`, which is the original `main` checkout at `5b52ba9` and contains only the early extension build script. `install.mjs` and `release-artifacts.mjs` exist on the reviewed `agent-studio-completion` branch and in the authorized development copy. README/INSTALL now put the branch and fresh unused-directory checkout before commands, distinguish building from installing, explain `MODULE_NOT_FOUND`, and stop the detailed build block on its first failure. Existing local media changes were preserved. Documentation-only change; no rebuild or reinstall. Previous owner-profile installer evidence confirms0.1.4 is already installed and same-version reruns skip; the running window still requires a reload. Validation: both referenced scripts exist in the reviewed checkout; shell snippets pass `bash -n`; publication diff whitespace check passes. No application behavior or security gate changed.

## Familiar chat experience, bounded memory and installation consent — 0.1.4

Status: **proposed / verified and installed**. The chat now has a compact New session/History/Settings header, model and policy controls above a fixed composer, draft suggestions, safe fenced code with copy buttons, preserved scroll position and a Latest message action. Activity opens for new errors, warnings and approval requests. Saved conversations reuse existing workspace-scoped runtime replay; stale/foreign/closed selections fail closed. Pending memory limits, exact installation consent, keyless custom-endpoint handling, Gemini key redaction and the owner's dragon media are included in the verified0.1.4 package.

Final serial checks/release/desktop all exited0 against unchanged source fingerprint `dd51bb24900d16ff6a94c5eb03d6a6aa14bd7e6eb224e05ef235508bad98a5d8`:1289 TypeScript tests,112 default Rust tests,42 helper regressions,22 integrations and67 editor tests passed. An additional16 real-browser checks and8 fresh local-Qwen editor checks passed; its reviewed generated program ran with stdout `Hello, world!`. VSIX SHA256 `33cc3f5f061f8fc3fbf3c3d14dfb48bcf57acf9fbbf3c15fcab1972e3b1c961c`; two builds are identical. Owner-profile installer installed/verified0.1.4 and skipped repetition. **One window reload is still required**; it was not performed automatically. Documentation/evidence added after executable-source verification. [Report, previews, failures and proof](reviews/CHAT-EXPERIENCE-COMPLETION.md). No new paid inference or account activation; Linux x64 only verified. Human gates remain proposed/blocked as documented; no dependent stage started.

## Real Hello World test and default coding budget — 0.1.3

Status: **proposed / verified and installed**. Owner requested running the example in Agent Studio. Real local Ollama `qwen3:4b` returned correct JavaScript; Node syntax/execution passed with `Hello, world!`. The real workflow exposed first-round truncation:4096 tokens split over3 rounds gave1365. New UI plans now use1 complete coding round within the same4096 total; deterministic runtime allocation and saved approved budgets are unchanged. Final live editor test passed15 checks through exact plan/scratch approvals, native new-file capture and diff review; no original apply. No paid API calls or model downloads.

Final serial checks/release/desktop each exited0 with unchanged source fingerprint `b3ee166f37a943bb6b2cae8370f6c4745d1da2413f6ca36b620f9a211d093899`:1277 TypeScript tests,112 default Rust tests,41 helper regressions,18 integrations and67 editor tests passed. Reproducible VSIX SHA256 `383e78fa754ab1c455fb622d4e6748598cd12a06c86ee2b463c429772e174b49`. Owner-profile updater installed/verified0.1.3 and skipped repeat installation; no automatic restart. README clarifies chat proposals versus file-generation workflow. Documentation/evidence added after executable-source verification. [Results, program and retained failures](reviews/HELLO-WORLD-LIVE-TEST.md). Human production/account gates remain unchanged; no dependent stage started.

## API chat, catalog framing and diagnostic repair — 0.1.2

Status: **proposed / verified and installed on the owner host**. Fixed oversized model lists with additive bounded protocol-v12 pages, corrected Gemini streaming discovery, preserved/revalidated real-model selection on New session and made unbound chat actionable. Redacted diagnostic titles show errors; account settings give concise API guidance while production sign-in remains disabled. Extension and worker both report0.1.2; the misleading unconditional fake-broker startup diagnostic is removed.

Final pinned-host `node scripts/ci.mjs --checks`, `--release`, `--desktop` each exited0 with unchanged source fingerprint `874b85cbf1702503d9e544109c6b973f7c59ad9a1b1192d3b93f7776d17b87c6`:1276 TypeScript tests,112 default Rust tests,41 script regressions,18 integrations,67 editor tests/11 launches, reproducible package and disposable installation checks passed. Owner-profile updater installed/verified0.1.2, then skipped repeat installation with14 file hashes/timestamps unchanged. No automatic editor restart or live paid inference. VSIX SHA256 `e4743d7021ad4c2d74eb500ec8171f83e5241aef825d33d43bb9ed17ecdd6ff9`. Documentation/evidence added after verification; source unchanged. [Report, failures and evidence](reviews/CHAT-CATALOG-COMPLETION.md). Human account/security gates remain unaccepted; no dependent stage started.

## Version-aware installation and README correction — 0.1.1

Status: **proposed / verified and installed on the owner's host**. Diagnosis found an older installed0.1.0 bundle without Settings despite newer0.1.0 packages; the unchanged SVG was not an update indicator. Bumped the extension and handshake build to0.1.1, corrected the stale Fake description, and changed README/INSTALL to a version-aware command. It installs only absent/newer stable versions, skips equal/older candidates, rechecks before mutation, snapshots the verified archive and verifies installed version/product bytes. The existing trusted developer VS Code CLI adapter is shared; process-spawn restrictions were not relaxed. No forced reinstallation, downgrade, retry or automatic editor restart.

Final `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks`, `--release`, `--desktop` each exited0 against unchanged fingerprint `57ac54d67a88889d8b4c20c4f14468e4c7d4cacf6859c0e7f5bc4da9ee5dd340`:1,264 TypeScript tests,112 Rust tests,40 script regressions,18 integration tests,67 editor E2E tests, reproducible release and fresh-profile install/skip/downgrade-prevention/uninstall pass. VSIX SHA256 `f5b6521faaafaeb18824a5ae938009a50f505e4a872980f71c20c16965e6d174`. The real-profile updater then installed0.1.1 (exit0, verified), and a second run skipped (exit0), with all14 installed-directory file hashes/timestamps unchanged. The running editor was not restarted; activation remains unverified until the owner reloads. [Report and retained evidence](reviews/VERSION-INSTALLER-COMPLETION.md). Documentation/evidence were added after verification. Other platform and account-login/security gates remain unchanged.

## Readable activity, local-model picker and provider access — follow-up

Status: **proposed / local technical verification passed; account sign-in blocked**. Added an in-chat, read-only Activity view with expandable details, issue/approval/context filters, metadata search, recorded-model progress, event references and persistent-in-view failures. The derived cache is bounded to120 committed-event metadata rows plus20 redacted app diagnostics; token floods do not evict failures, and interrupted approvals/tool responses become explicitly unconfirmed. Added installed-model discovery and four named download suggestions/custom tags in Settings, including setup after adding a working local-only Ollama server. Download confirmation uses the runtime-pinned endpoint. Remote Ollama keeps ordinary model selection. Server installation/startup/preload are outside this implemented slice; an existing server is assumed as explained to the owner.

Production-service message workflows for OpenAI/Gemini/Claude now have shared cross-layer conformance coverage for real adapters, credential transport, streaming outcomes, authentication failure and replay. **Accounts & sign-in** exposes current blocked capability and explicit API-key setup; it starts no login or process. Codex/Gemini require verified account bridges and isolation; Claude additionally requires Anthropic approval to offer Claude.ai login. [ADR0023](adr/0023-activity-provider-access.md) records the capability conflict and minimal proposal; owner requested both paths, but no unsupported account path was silently enabled.

Commands `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks`, `--release`, `--desktop` each exited0 against unchanged fingerprint `f2f3f988207d6e8d484919a917f2cc0924a903235d8b42f6ff7e5bc79307e61f`:1,264 TypeScript tests,112 Rust tests,30 script regressions,18 integration tests,67 editor E2E tests, two identical packages, installed byte verification and uninstall passed. Final VSIX SHA256 `2368143e428422aca287ddb18264c644367cc2239e4b4b67d603f70e5050f07d`. [Completion report, exact changes and retained failures/results](reviews/ACTIVITY-PROVIDERS-COMPLETION.md). Documentation/evidence were added after frozen-source verification; optional skips and production gates remain explicit. No paid requests, user-key imports, real weight downloads or account sign-ins during this follow-up.

## In-chat session and model buttons — follow-up

Status: **proposed / local verification passed**. Added a visible top chat toolbar with **New session**, **Change model**, and **⚙ Settings**. Strict intent-only messages reuse the existing session lifecycle and native model commands. Active responses block new sessions; history stays durable and model changes affect future work. No new provider registry, runtime method, credential channel or authority. Six new unit/conformance assertions first failed for missing intents/routing and now pass. Existing fixture model routing remains restricted to tests.

Commands `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks`, `--release`, `--desktop` each exited0 against fingerprint `80461add7616cd1c41bc5a47558c6d6082952c9f74af6b32bfe6330af8d8861d`:1,241 TypeScript tests,112 Rust tests,30 script regressions,18 integration tests,65 editor E2E tests, reproducible package and install/uninstall passed. Optional skips remain documented. VSIX SHA256 `3dc79890d48f9b7f8a1b607a6327aa4b9febec63253584b7902e9f75178553bb`. [Report, exact paths and retained evidence](reviews/CHAT-ACTIONS-COMPLETION.md). Documentation/evidence were added after frozen-source verification. Production gates remain proposed.

## Model settings gear and local assets — implementation follow-up

Status: **proposed / local verification passed**. Implemented native gear settings for API keys, real chat model selection, bounded single-GGUF import and approved Ollama downloads. Production refuses Fake/unconfigured inference. Added capability comparison for the next planning/coding/review action and independent real-model assignments per orchestration task; approved work remains pinned. Existing SecretStorage, connection registry, egress transport and runtime event owner are reused; additive protocol v11, no database migration. No paid inference, real key imports or weight downloads during this follow-up.

Final host commands `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks`, `--release`, `--desktop` all exited0 on the same frozen public-input fingerprint `7e1bce5342dd89b25fd0a656a1db273bb130a3619c88e5e2d8656e01ecd63af9`. Results:1,235 TypeScript tests,112 Rust tests,30 script regressions,18 integration tests,64 editor E2E tests, reproducible release and fresh-profile install/uninstall passed. Default suites retain2 runtime unit skips,19 Rust ignored tests and3 optional runtime integration skips. Final VSIX SHA256 `85e176a107c9fc6306d0ba31fa3438dc169287d50c56835287470fec95bf1dae`. See [completion report and retained failures/results](reviews/MODEL-SETTINGS-COMPLETION.md) and [ADR0022](adr/0022-model-settings-assets.md). Documentation/evidence were added after this frozen-source verification. Human security/distribution gates remain proposed. Earlier Fake-default labels and pending test notes below are historical and superseded by this entry.

## Published working version and warning diagnosis — 2026-12-13

Status: **proposed**. Pushed `agent-studio-completion` at `764fcc6c539d102ad569478cff47ab692c0ba474` before warning investigation, per owner instruction; remote readback confirms original `main` unchanged. Both hosted checks/release runs completed successfully. The [deep warning investigation](reviews/EDITOR-WARNINGS-2026-12-13.md) reproduces the installed VS Code Copilot inventory refusal without Agent Studio:63 missing-policy-context errors; a second disposable profile with built-in AI disabled logs0. No user settings/vendor code/auth gates changed. Chromium atom-cache messages are separately explained. README now states verified Linux x64 installation and all other environment limitations, and fetches Rust dependencies before offline builds. Documentation/evidence follow-up; production gates remain unaccepted.

## Verification recovery — 2026-12-13

Status: **proposed**. The fresh integration/release blockers below are now resolved through approved host execution with pinned pnpm on PATH; no product policy/source weakening. Two reproducible release builds/package checks passed. Runtime/native integration13 passed/3 opt-in skipped; Electron integration4 passed; E2E61 passed over11 launches; install/uninstall passed. Durable [recovery report/results](reviews/VERIFICATION-UNBLOCK-2026-12-13.md) supersede earlier blocked verification notes. The installed VS Code SDK-receipt warning is external and did not fail tests; owner was asked whether to record it and finish GitHub upload or investigate it first. Upload remains pending that preference; no remote change claimed.

## Latest follow-up: PLAN/model settings and publication — 2026-12-12

Publication update 2026-12-13: connected GitHub tree upload was interrupted by another daemon restart without a returned result; no commit/ref mutation requested. Code, README and exact passing/failing evidence are prepared in the separate local `agent-studio-completion` branch. **Push remains blocked/unconfirmed**, not complete.

Status: **proposed; fresh integration/release/desktop gates blocked**. Fixed a reproduced delayed model-binding refresh overwriting newer selection/event/read/lifecycle state; five regressions failed before the fix and pass afterward. Added concise root README run instructions. Approved host checks passed:1,205 units,112 Rust,30 script regressions, build/types/lint/format/clippy. Fresh sandbox integration and release failed; requests for host reruns were interrupted by daemon restarts. No new artifact or desktop pass is claimed. Exact outside-app performance setting remains unspecified. Publication targets `morgalut/multi` review branch `agent-studio-completion`, preserving the original checkout and `main`. [Detailed report and durable evidence](reviews/PLAN-SETTINGS-FOLLOWUP.md). Earlier final candidate reports remain historical.

Initial state: specification delivered; no project code implemented, no tests executed. Update after each stage with actual evidence; only human/authorized CI accepts gates.

| Stage | State | Evidence / accepted revision |
|---|---|---|
| 00 Discovery / feasibility | accepted | Accepted by the user (project owner) 2026-12-08; ADRs 0001–0007 accepted; license Apache-2.0 |
| 01 Foundation / contracts | accepted | Owner explicitly authorized proceeding to Stage 02 after the continuation report; accepted development baseline is the 105-file Stage 01 source manifest and VSIX recorded below. Legacy compatibility and versioned retries remain documented limitations, not silently approved features. |
| 02 Native safety broker | accepted | Accepted by the user (project owner) 2026-12-09 on branch `stage02-continue` @ `16445e1`, together with ADR 0011 (journal trust boundary). Seccomp, aggregate limits, live VS Code E2E and install smoke included; ADR 0010 is the implemented design record. |
| 03 Model gateway | accepted | Accepted by the user (project owner) 2026-12-09 on branch `stage03-model-gateway` @ `b995b1c`, together with ADR 0012. |
| 04 MCP host | accepted | Owner accepted the reported candidate and ADR 0013 by directing the next stage to start after the explicit acceptance question. Source manifest SHA-256 `9b8bbd9f19e3c08f4e32880ec29f43a17e32d19aa6374692bb78dab9c05dbcb0`; VSIX SHA-256 `18bd5485279363b3535cd075e235f8b3bd599ac0767e7ab5a82d764316eb857b`. |
| 05 Patch reviewer | accepted | Owner response "yes start phase 6" accepts the concrete reported candidate and ADR 0014. Source manifest SHA-256 `5057a5b6a9c55a67567eff87f00640ecc927311366bddfc89e6f452bb65de640`; VSIX SHA-256 `75d20c698432dc98b324f451294bf6dac01987922c843fd67705d6752d9fd265`. |
| 06 PLAN / CODE | accepted | Owner response "yes approve continue" accepts the concrete Phase06 candidate/ADR0015. Source manifest SHA-256 `2479a59b5f5e06122b2a5b07940685aad6b46c77c6ea714433f633b3868ef532`; VSIX SHA-256 `460002cc0fa1569c894d876ca09549cd83b0ece204c3d4bb936f87d4bb03285e`. |
| 07 Standalone REVIEWER | accepted | Owner “yes approve start next stage 8” accepts candidate/ADR0016. 363-file source manifest SHA256 `e4d0e9d705478bbebc598a614bf525a333405d5fbdc0bf6481d0bfd0c17f604a`; VSIX SHA256 `a0be1776bb369197637b33899c515d7364df2d9431882188ca909491f4531174`. See Stage07 report. |
| 08 Multi-model orchestrator | accepted | Owner “yes approve this step and after this start next” accepts the presented Stage08/ADR0017 candidate. Verified source3250bd6b9716… / VSIXcc24dd923d74…; full identities below. |
| 09 Context optimization | accepted | Completed candidate:410-file source4b7e59f311b5… / VSIXe429178cbac4…;1053 unit tests,12 runtime +4 Electron integrations,58 editor tests, package/install/hash checks passed. [Report](reviews/STAGE-09-COMPLETION-REPORT.md), ADR0018 accepted by owner “start next step and start build”; exact candidate identities below. |
| 10 External harness / account integration | proposed | Experimental native bridge, private inference relay and complete-journal coordinator implemented; actual reference conformance tested. Production activation and subscription login remain disabled pending human security review. [Current completion report](reviews/FINAL-STAGES-COMPLETION.md); ADR0019–0021 proposed. |
| 11 Evaluation / hardening | proposed | Five cloud strategies and installed local-only real-code evaluation each scored8/8; unchanged baseline5/8. Actual Node execution separately verifies corrections. Full frozen-source/security checks and limitations recorded in [current report](reviews/FINAL-STAGES-COMPLETION.md); no general model ranking. |
| 12 Packaging / release | proposed | Serial CI runner, reproducible Linux VSIX, license/content checks, editor tests and install/uninstall implemented and tested. Hosted repository destination and human distribution approval remain external gates. [Current completion report](reviews/FINAL-STAGES-COMPLETION.md). |

## Stage log template

## Owner-authorized parallel remaining work — 2026-12-10

- Authority: owner requested “Perform all these tasks in parallel. Once everything is complete, analyze the results”, offered API credentials with a combined$3 cap, and confirmed “ready”. This replaces the earlier sole-agent preference for this bounded preparation. It does not self-accept Stage10/11 security gates. Native, evaluation and release preparation ran in separate owned paths; heavy verification ran sequentially, with no process termination.
- Status **proposed** for Stage10 scoped containment follow-up, Stage11 authored evaluation/hardening and Stage12 Linux candidate preparation. External harness launch remains **blocked** on complete tool/startup mediation and isolated credential/provider relay; no unsafe enablement, subscription login, production gate acceptance or publication.
- A live OpenAI HTTP400 reproduced `max_tokens` incompatibility; regression failed before the official-host-only `max_completion_tokens` correction. Both providers then passed one canary and two small smoke cases each. Ten retained reservations hold$2.50 under the$3 ceiling; known-success configured-price cost72microUSD is not an invoice, and earlier unknown usage remains unknown. No more paid requests planned. Credentials remain private/ignored and excluded from artifacts.
- Final observed checks:1091 units (2live skipped),87 default Rust tests (15ignored),13 runtime/native integrations (1live skipped),4 Electron integrations,61 editor tests across11 sequential launches; types/lint/fmt/Clippy/build,5 release-tool regressions,2 budget regressions, repeat-identical packaging and actual disposable-profile install/uninstall passed. Managed trust/EPERM limitations were reproduced and essential commands rerun under explicit approved host execution; no invariant weakened. The installer adds validated `__metadata`; every original manifest field and all other product bytes are checked.
- Candidate:459-source manifest `6457875f9c5cf8d6d7870002324fb5c2ec9b26648753d3f8a461c868efc46187`,35-path delta from Stage10; VSIX `f1d7687fd92c59a365f129bbece222570207e1b1887dc95efcaef53ed510bf78`. Recovery archive `/tmp/agentstudio-followup-candidate-6457875f9c5c.tar.gz`. [Full report](reviews/REMAINING-WORK-REPORT.md) records exact commands, files, evidence, limits, blockers and recovery. Hosted CI, full real-model strategy matrix, other-platform certification and human production/distribution/license gates remain not run. No commit/merge/push or original-workspace synchronization.

## Analysis-client diagnostic correction — 2026-12-10

- Owner reported repeated analysis-client closures. Prior process cleanup may have terminated an interactive Codex client, rather than only independent tasks; directory-based cleanup was too broad and has been stopped. No further project-process termination is planned.
- Safe paired command reproduction: login=false pwd exits0 cleanly; login=true pwd exits0 with three stream-fd permission warnings. Future commands use login=false; no personal shell files changed. Node/Cargo/Git work normally; inspected recent journals showed no matching OOM/segfault. [Diagnosis](reviews/STAGE-09-COMMAND-RUNNER-DIAGNOSIS.md).
- Sanitized startup tracing identified `/usr/bin/systemd-cat` as the warning-producing login hook; this is not proof of a client crash. Sequential login=false verification: runtime `vitest run --config vitest.config.ts test/context-persistence.test.ts` exit0 / 1 passed; `vitest run --config vitest.config.ts test/context-cache.test.ts test/context-engine.test.ts` exit0 / 7 passed. No process termination or shell configuration edits were performed during these follow-up checks. Diagnostic mitigation remains proposed; Stage09 is not complete.
- Stage09 remains the active authorized scope. Proceed alone with sequential bounded verification, preserving the accepted Stage08 source/package identities.

## Owner acceptance of Stage08 and start of Stage09 — 2026-12-10

- Direct owner response “yes approve this step and after this start next” accepts the concrete Stage08 candidate/ADR0017 presented in the prior acceptance request. Source manifest SHA256 `3250bd6b971675e2f702fe9dec6933be7a40f79234074016d86983652c13062d` (384entries) and VSIX `cc24dd923d7463574aa632f53d72025b80e0014a04cbd8c72f8b1dffe1d1ee46` reverified before Stage09 code. Matching local archive is recorded in Stage08 report. An intervening ledger-only alternate-hash acceptance entry did not match the presented/current bytes; this explicit human acceptance records the verified identities instead.
- Continue as sole implementation agent. A restarted project Codex CLI and its project-only launcher were stopped under the owner's persistent cleanup instruction; no new subagents. Bounded Stage09 plan: measure current repeated scoped reads/context size first; reuse runtime-owned SQLite for scoped FTS5/symbol evidence, deterministic required/optional packing and conservative token budgeting; immutable snapshot/path/content/model/policy identities, explicit invalidation and bounded shared-read singleflight/cache. No embedding/vector service without an ablation demonstrating need, no new provider/DB/event/policy owner, no Stage10 expansion.
- Tests before implementation: deterministic ranking/packing, mandatory overflow, stale hashes/version exclusion, cross-scope/model isolation, simultaneous misses/eviction/cancellation and held-out authored retrieval tasks. Compare measured calls/context bytes/retrieval labels against unchanged baseline; report limitations, not invented model-quality gains. Stage09 remains proposed until verified and human accepted.

## Stage08 final stable candidate — 2026-12-10

- Status **proposed**, ready for human review. Earlier memory/source hold is resolved by owner-authorized sole-agent cleanup, preserved-source review and failing-regression-first corrections. Seven competing project-agent processes were stopped across successive sweeps; their project-spawned Claude launcher and project-only terminal shell launcher were stopped to prevent restart. Current-session ancestors/unrelated applications excluded; no new subagents. [Full report](reviews/STAGE-08-COMPLETION-REPORT.md), [memory review/resolution](reviews/STAGE-08-MEMORY-REVIEW.md), [ADR0017](adr/0017-bounded-orchestration.md).
- Final sequential capped unit suites:223contracts+560runtime(2live skipped)+230extension=1013passed. Runtime integration11(1live skipped), extension integration4;54real editor checks across9sequential launches. Types/lint/build/native release/package/install/hash/0700/ZIP equality pass. Same unchanged Rust source earlier passed82default/13explicitcore/12sandbox and fmt/Clippy; deliberateOOM test not repeated after the complaint. [Verification extract](reviews/evidence/STAGE-08-VERIFICATION.txt).
- Stable384-file source manifest SHA256 `3250bd6b971675e2f702fe9dec6933be7a40f79234074016d86983652c13062d`; finalVSIX `cc24dd923d7463574aa632f53d72025b80e0014a04cbd8c72f8b1dffe1d1ee46`. Source verified unchanged through final checks/package. Exact73-path diff against accepted Stage07. Local temporary matching source/package archive `/tmp/agentstudio-stage08-candidate-3250bd6b9716.tar.gz`, SHA256 `8550aae50ab5c8358c29689ddae1ac9d5ab979f4a8cb41ed2a944fec117a9431`; no private data/credentials. Previous mixed checkpoints are superseded.
- Bounded whole-turn history and coalesced display retain active answers and durable evidence, with visible windowing and explicit scan-budget failure. Synthetic corrected helper visits60events for both200/3000turns with equal40960character contexts; no peak-RSS/generalized performance claim. Exact application alert remains unidentified; observedOOM was test-local. Profile remains trusted clean localLinux x64, scoped text-only workers, explicit ordered routing and zero-finding reviewer policy. Livequality/platform/release audits remain unverified.
- Human Stage08/ADR0017 gate pending; no commit/merge/push/main synchronization/distribution. Stage09 not_started under AGENTS.md. Earlier blocked entries below are historical.

## Sole-agent continuation and memory fixes — 2026-12-10

- Owner: “you only agent check if have ander agent and if have kill this agent and continue to build”. Internal collaboration registry showed only root. Host process cwd/ancestry inspection identified competing Codex PID681681 and Claude PIDs2225702/2225749 attached to this project/worktree, outside this session. Verified identities/start times before SIGTERM; stopped their one child command too; none remained. This session/ancestors and unrelated applications/daemon services were excluded. No new subagents were started.
- Incoming source changes were preserved, reviewed and corrected. Real SQLite1500-delta regression first failed (empty context), then passed with lazy complete-turn reverse reads. Editor regressions first failed for lost active answer after raw eviction and unbounded raw bytes, then passed with bounded/coalesced display projection. Also reproduced/fixed late replay refilling disposed state and per-render history-notice DOM accumulation (code review). Original durable events/user feedback were not deleted or rewritten.
- Stage08 moves back to proposed implementation/verification in progress; stable source, final commands/results and coherent artifact identities will replace earlier mixed checkpoints. No Stage09 work or production-gate self-approval.

## Owner acceptance of Stage08 and authorization for Stage09 — 2026-12-10

- In response to the explicit request to accept the concrete Stage08 candidate and ADR0017 before continuing, owner replied “continue”. This is recorded as human acceptance of the above source manifest/VSIX and ADR0017, and authorization to begin Stage09. It does not certify whole-process memory stability or authorize commit, merge, push or distribution.

## Stage08 implementation and memory-review continuation — 2026-12-10

- Status **accepted** by the owner response recorded above. Stage08 implementation and evidence are in the [completion report](reviews/STAGE-08-COMPLETION-REPORT.md); [ADR0017](adr/0017-bounded-orchestration.md) is human accepted by that response. Whole-process memory stability remains unverified.
- The bounded context reader now streams SQLite events backward to a 96KiB serialized-payload budget and returns chronological events. A completed 300-delta answer is retained in both port and actual SQLite regressions. The extension caps retained event objects at512, tracks active runs independently from that display window and signals when older saved events are omitted.
- Fresh checks after the memory fixes and final transcript projection: typecheck and ESLint exit0; runtime557 passed/2 opt-in live skipped; extension226 passed; focused model-service19 passed; focused session-controller13 passed; diff check exit0. Native extension E2E build and all launches exit0, including Stage08 orchestration. Fresh disposable VS Code1.147 install smoke PASS; package includes13 entries and installed native hashes/mode700 match the manifest. Final E2E ran on the host after the sandbox launch restriction.
- Current accepted candidate: 383-file source manifest SHA256 `0714f2e9bf5f6b5447e8237bee40a85d8c7cf5da0c0bd5e213e03b2790159bc9`; VSIX SHA256 `40665ee2317858d88afdd4dec2ab8adaa7533ea066e654e9974c89fca214e0fe`; native hashes remain in the Stage08 completion report. Manifest check passed. No main synchronization, commit, merge, push or distribution. The reported application alert's cause and whole-process memory stability remain unverified.

## Stage09 baseline and bounded plan — 2026-12-10

- Stage08/ADR0017 accepted per owner response above. Stage09 implementation remains **proposed**.
- Baseline observation: workflow planning reads only the user-declared exact edit scope (up to eight files) through the existing trusted native review gateway, stores full immutable `contextFiles` in the plan revision, and sends the bounded packet to the pinned model. No FTS/symbol index, context cache, or retrieval benchmark exists. SQLite already requires FTS5 at startup; database schema is at migration8 and has a single runtime owner.
- Bounded plan: build a reusable context engine over explicitly supplied, hash-verified snapshot files; deterministic FTS5 lexical retrieval and symbol extraction; scope-keyed/versioned immutable evidence; deterministic token/byte packer that fails required overflow; bounded shared read cache and singleflight with cancellation; integrate only through the existing workflow planner and current event/database owner. No arbitrary filesystem reads, vector index, embedding/provider calls, additional database writer, or new mandatory service.
- Acceptance tests: cross-workspace/scope exclusion, exact snapshot/version invalidation, deterministic query/symbol ranking and packing, required overflow fail closed, concurrent miss sharing/cancel, bounded eviction, and real-repository held-out retrieval tasks compared with current explicit-scope baseline. No model key/API request is necessary unless later quality testing explicitly opts into one.
- Stage09 completion report and current commands/evidence will follow after implementation. Stage10 remains out of scope until Stage09 human acceptance.

## Owner acceptance of Stage07 and start of Stage08 — 2026-12-10

- Direct owner response “yes approve start next stage 8” accepts the completed Stage07 candidate and ADR0016 presented in the prior acceptance question. Source manifest `e4d0e9d705478bbebc598a614bf525a333405d5fbdc0bf6481d0bfd0c17f604a` and VSIX `a0be1776bb369197637b33899c515d7364df2d9431882188ca909491f4531174` verified before Stage08 changes. Local source/package archive remains recorded in the Stage07 report. Future gates are not self-approved.
- Bounded Stage08 plan: validated <=12-task DAG with stable scheduling, explicitly pinned per-role models, atomic reservations and unknown-usage policy, bounded concurrency/provider/local resource controls, isolated per-task immutable virtual text workspaces, deterministic conflict-aware integration, independent judge, retained reviewer gate, native dashboard and pause/cancel/restart inspection. Reuse existing model gateway, SQLite/event owner and exact native patch/apply controls; no shell/tool authority for model workers. The existing broker owns one scratch lease, so concurrent agents only produce isolated bounded text proposals; native materialization occurs serially after human exact-batch approval. Document this profile in proposed ADR0017 rather than weakening isolation.
- Tests first: invalid/cyclic/deep DAGs, dependency failures, disjoint overlap/merge conflicts, reservations/retries/unknown cost, model/data-policy changes, local-only routing, resource limits, pause/cancel/restart; timed offline fixture comparison and actual editor integration. No API key/cloud spend or Stage09 expansion required. Three previously authorized specialist roles continue; lead owns gateway integration, independent review, native/editor integration and evidence.

## Stage 07 completion candidate — 2026-12-10

- Stage / task ID: 07 / standalone REVIEWER; status **proposed**, ready for human review. Dependency Stage06/ADR0015 accepted before implementation. Existing development worktree `stage04-mcp-host` at `e8bf370` plus preserved uncommitted work; main unchanged, no commit/merge/push/distribution. Three authorized specialists and lead integration/independent checks completed runtime/contracts, persistence/fixtures and editor paths.
- Implemented scoped immutable read-only files/whole-line selections/patches, deterministic candidates and optional existing-gateway model analysis, exact citations/provenance, conservative patch origin, root-cause dedup, human finding dispositions/history, explicit re-review/resolution, disabled memory promotion and selected-finding correction through existing PLAN/CODE/apply gates. Protocol v7 and migration7 reuse existing owners. Selection retains selected lines only; source diagnostics inspect already-open clean exact buffers only. Full report: [Stage07 completion report](reviews/STAGE-07-COMPLETION-REPORT.md); [proposed ADR0016](adr/0016-readonly-reviewer.md).
- Final observed checks: contracts217 + runtime509 (2 live skipped) + extension214 =940 TypeScript unit passes; native runtime integration11 (1 live skipped), extension integration4. Rust workspace82 passed/15 default ignored; explicit core process13 and sandbox12 passed. Eight real VSCode launches49 passed. TS typechecks, lint, Rust fmt/Clippy, final native/extension builds, 13-entry VSIX, fresh-profile install/list/native-hash/0700 checks and nine-entry ZIP byte comparison pass. [Verification extract](reviews/evidence/STAGE-07-VERIFICATION.txt).
- Four executable synthetic correction fixtures pass. Nine authored static cases: TP4/FP0/FN0/TN5, precision1.0/recall1.0 only for this narrow set. Mock embedding counts8→1 and four concurrent consumers→1call with equal vectors; measured cache-sequence latency was slower and no speed/RAM/production-quality gain is claimed. Exact measurements and limits are linked from the report.
- Candidate: [363-file source manifest](reviews/STAGE-07-SOURCE-MANIFEST.sha256), SHA256 `e4d0e9d705478bbebc598a614bf525a333405d5fbdc0bf6481d0bfd0c17f604a`; VSIX SHA256 `a0be1776bb369197637b33899c515d7364df2d9431882188ca909491f4531174`. [Exact 72-path source diff from accepted Stage06](reviews/STAGE-07-SOURCE-DIFF.patch). Supplemental local source/package archive `/tmp/agentstudio-stage07-candidate-e4d0e9d70547.tar.gz`, SHA256 `c3220e96698c3415ca9054c3829ede1b59c8942e27fdc52c64300fb4f8e7a0cf`; temporary, not a durable release archive.
- Scope/risks: trusted clean local Linux x64 Git, bounded scopes/text/records; static evidence is supported, never reproduction proof. No live provider accuracy, broad repo/branch analysis, non-Linux/Remote/WSL or physical power-loss claims. Select built-in fake for offline review. Human reload/checkpoint may be needed before clean-file re-review after apply; product never reverts or commits. Full parser notices included; complete release/license audit remains later work. Migration7 has no automatic downgrade; preserve matching profile/data backups.
- Gate checklist: declared implementation/tests pass; human Stage07/ADR0016 gate pending. Stage08 remains not_started: AGENTS.md says “Do not proceed to dependent stage until prior gates are accepted.” No acknowledgement of displaying an approval question is treated as human acceptance.

## Owner acceptance of Phase06 and start of Stage07 — 2026-12-09

- Direct response "yes approve continue" to the concrete Phase06/ADR0015 acceptance request authorizes Stage07. Source manifest/package hashes were rechecked before Stage07 source edits. Accepted identities are the Phase06 completion report, source manifest `2479a59b5f5e06122b2a5b07940685aad6b46c77c6ea714433f633b3868ef532`, VSIX `460002cc0fa1569c894d876ca09549cd83b0ece204c3d4bb936f87d4bb03285e`, and ADR0015. Supplemental source/package archive remains recorded above/below; no future gate self-approved.
- Bounded Stage07 plan: immutable read-only review scopes and citation/snapshot validation; deterministic analysis adapters and optional existing model-gateway candidates; structured severity/uncertainty/provenance, dedup and persistent human disposition/re-review; explicit selected-finding PLAN/CODE handoff through the accepted workflow and patch gate. Build four isolated synthetic correction fixtures from CORRECTIONS.md; report actual precision/recall and limitations, never claim heuristics are proven runtime defects. No model self-acceptance/resolution, original writes, automatic project-memory promotion or new runtime DB/event/provider owners.
- Tests: read-only even Auto, stale/forged citations, false positives, introduced/pre-existing distinctions, malformed output, cancellation/model pin, correction/re-review and retention. Engineering fixture tests may execute only authorized commands in disposable fixtures; production REVIEWER gets read-only ports and no arbitrary execution. Three authorized specialist roles continue with disjoint scopes and independent review; lead owns integration/security and real VSCode E2E. Stage08 remains out of scope.

## Phase 06 completion candidate — 2026-12-09

- Stage / task ID: 06 / PLAN-CODE vertical slice; status: **proposed**, ready for human review. Owner acceptance of Phase05/ADR0014 preceded implementation. Existing development worktree `stage04-mcp-host` at `e8bf370` plus uncommitted work; main preserved, no commit/merge/push/distribution.
- Three authorized agents implemented runtime/contracts, persistence/fake and editor paths; lead integrated and checked findings, added actual native stale-snapshot verification and Manual/Auto/cancellation conformance, drove seven real editor launches and package install. Full paths, exact commands/results, reproduced failures, independent-review corrections, risks and rollback: [Phase06 completion report](reviews/STAGE-06-COMPLETION-REPORT.md). [Proposed ADR0015](adr/0015-single-model-workflow.md).
- Implemented immutable plans and exact approval; expected model/config/base/scope/context pins; bounded virtual structured edit rounds; separate exact human batch approval before scratch edits; existing patch/comment/verification/apply handoff; persisted decisions/model correlation and inspection/restart without replay. All generated batches remain manual even in Auto. Corrections retain feedback; a captured plan cannot start an unrelated new patch group.
- Final observed checks: contracts209 + runtime460 (2 live skipped) + extension202 =871 TS unit passes; runtime integration11 (1 live skipped), extension integration4. Rust workspace82 passed/15 host tests ignored by default; explicit core process13 and sandbox12 passed. VSCode launches9+1+7+8+5+7+6 =43 passed. Lint, all TS checks/builds, Rust fmt/Clippy, native release/static-shim build, VSIX package, disposable install/list/hash/0700 checks and final ZIP byte comparison pass. [Verification evidence](reviews/evidence/STAGE-06-VERIFICATION.txt).
- Candidate: [330-file source manifest](reviews/STAGE-06-SOURCE-MANIFEST.sha256), SHA-256 `2479a59b5f5e06122b2a5b07940685aad6b46c77c6ea714433f633b3868ef532`; VSIX SHA-256 `460002cc0fa1569c894d876ca09549cd83b0ece204c3d4bb936f87d4bb03285e`. Supplemental local source/package archive `/tmp/agentstudio-stage06-candidate-2479a59b5f5e.tar.gz`, SHA-256 `b478fdbca098219ab5ca2294e7cccdac75876cb5c806d5f830ef55ab98342499`; temporary, not a durable release archive.
- Final `sha256sum -c docs/reviews/STAGE-06-SOURCE-MANIFEST.sha256` -> exit0/all330 files match; `git diff --check` -> exit0. Source/package hashes were re-read after report preparation. The owner has been asked to accept this concrete candidate/ADR0015 before Stage07; tool acknowledgement of showing the question is not treated as acceptance.
- Scope/limits: trusted clean local Linux x64 Git; mandatory offline fake-provider vertical slice. No live provider workflow quality, non-Linux/Remote/WSL or power-loss claims. Eight scoped files; UI32KiB context,4096 output tokens per planning/code stage,30seconds,8 edit operations/3rounds; ceiling48KiB/8192/120seconds/16operations. Batch JSON24KiB/file side16KiB. Existing minimal native verification runtime remains; arbitrary project dependencies are not mounted. `review_pending` is workflow handoff, with Phase05 owning later apply/rollback status. Unknown usage/cost stays unknown/reserved; no later-stage dollar scheduler implemented.
- Gate checklist: implemented/declared tests pass; human Phase06/ADR0015 acceptance pending. Next Stage07 remains not_started under AGENTS.md: "Do not proceed to dependent stage until prior gates are accepted."

## Owner acceptance of Phase 05 and start of Phase 06 — 2026-12-09

- Direct response to the concrete Phase05 candidate/ADR0014 acceptance request: "yes start phase 6". This is human acceptance of that reported source/package identity and authorization to implement Phase06. Source manifest and package hashes were rechecked before Phase06 product changes. No future gate, original apply, commit, merge, push or distribution is implicitly accepted.
- Accepted identity: Phase05 source manifest SHA-256 `5057a5b6a9c55a67567eff87f00640ecc927311366bddfc89e6f452bb65de640`; VSIX SHA-256 `75d20c698432dc98b324f451294bf6dac01987922c843fd67705d6752d9fd265`; completion report and ADR0014. Historical proposed entries below describe the earlier review state.
- Bounded Phase06 plan: implement immutable plan revisions/approval, single-model bounded execution, scoped immutable evidence/context, structured scratch edits, reserved verification and existing patch-review handoff; reuse native gateway, model registry, unit of work and event pipeline. Tests first for stale plan/base/model/scope, malformed output, cancellation/restart, budget and mode changes. Fake provider is the mandatory deterministic gate; no API key/account/cloud spend is required. Three agents retain disjoint responsibilities with independent review; lead owns integration, real GUI workflow, evidence and proposed acceptance report. Stage07 is out of scope.

## Phase 05 completion candidate — 2026-12-09

- Stage / task ID: 05 / patch reviewer and application; status: **proposed**, ready for human security review. Branch `stage04-mcp-host` at `e8bf370` plus preserved uncommitted work in `.claude/worktrees/stage01-review-fixes`; main not synchronized. Three user-authorized agents completed editor, native and runtime/contracts paths; the lead integrated, independently checked findings, ran real editor/native/package tests and prepared evidence. Temporary account usage-limit failures were followed by owner-authorized continuation and successful agent resumption.
- Implemented: untitled scratch drafts; complete immutable revisions; native virtual diff and line-comment threads; persistent feedback/remapping/resolution; exact-revision approved native verification; manual exact-byte apply with dirty/version/context guards; journaled replacement/backups, explicit restart/finalize/rollback and drift preservation. Reuse existing policy/receipts/journal, SQLite writer and event owner. [Full report, exact commands, changed paths, failure evidence, boundaries and rollback](reviews/STAGE-05-COMPLETION-REPORT.md); [proposed ADR 0014](adr/0014-patch-review-gateway.md).
- Final observed results: contracts202, runtime425 (2 opt-in live skipped), extension182 =809 TS unit tests passed. Runtime integration11 (1 live skipped), extension integration4. Rust workspace82 passed/14 default ignored; explicitly selected sandbox suite12 and core process suite12 passed. Real VS Code launches9+1+7+8+5+7 =37 passed. Lint, all TypeScript checks/builds, Rust fmt/Clippy, native/example build, extension build and package exit0; disposable-profile install/list/native-hash/0700-permission checks PASS. Final JS/native entries byte-match the packaged VSIX. [Verification extract](reviews/evidence/STAGE-05-VERIFICATION.txt).
- Candidate identity: [316-file source manifest](reviews/STAGE-05-SOURCE-MANIFEST.sha256) SHA-256 `5057a5b6a9c55a67567eff87f00640ecc927311366bddfc89e6f452bb65de640`; VSIX `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, SHA-256 `75d20c698432dc98b324f451294bf6dac01987922c843fd67705d6752d9fd265`.
- Final identity checks: `sha256sum -c docs/reviews/STAGE-05-SOURCE-MANIFEST.sha256` -> exit0, all316 files match; `git diff --check` -> exit0. The source/package hashes above were re-read after candidate preparation. The owner has been asked to accept this concrete Phase05 candidate and ADR0014; no response has been inferred from the input tool acknowledging display of the question.
- Declared limits: trusted clean local Linux x64 Git; <=16KiB changed text per side,64 files/256KiB and128 revisions; one UI draft file at a time retaining parent diff; no delete-file UI/new directories/renames/binaries/symlinks/mode changes. Minimal sandbox does not automatically mount arbitrary project toolchains/dependencies. Physical power-loss, non-Linux/Remote/WSL and live cloud coverage not run. Concurrent external writers remain outside the guarantee; unknown bytes/backups are preserved. No commit, merge, push, distribution or self-acceptance.
- Gate checklist: implemented criteria and declared Linux tests pass; human security acceptance pending. Phase 06 preparation is [complete as a plan](reviews/STAGE-06-IMPLEMENTATION-PLAN.md); dependent code waits for acceptance under AGENTS.md: "Do not proceed to dependent stage until prior gates are accepted."

## Phase 05 parallel completion work — 2026-12-09

- Status: **proposed / in progress**. Direct owner instruction authorizes a few agents to finish Phase 05 and begin Phase 06, focusing on quality and speed. Three agents are assigned disjoint editor, native and runtime/contracts paths; the lead owns integration, real VS Code E2E, documentation and independent review. Existing user changes stay in this development worktree; no commit/merge/push is authorized.
- Bounded work: finish untitled drafts/native diff/comments, exact revision approval with unsaved/version/context guards, revision-bound verification, fail-closed apply/recovery and durable comment lifecycle; regenerate v5 schemas and run security/integration/editor gates. Tests cover no original changes before approval, stale revision/receipt, path/mode/symlink/binary rejection, interruption/drift, explicit rollback and comment retention.
- Contracts/risks: reuse the existing Rust receipt/journal, runtime SQLite/event owner and model gateway. Never weaken unknown-outcome or external-race handling. Proposed supported profile and design: [ADR 0014](adr/0014-patch-review-gateway.md).
- Phase 06 preparation: [bounded implementation and acceptance-test plan](reviews/STAGE-06-IMPLEMENTATION-PLAN.md). Dependent implementation waits for human acceptance of the completed Phase 05 candidate, as required by AGENTS.md and the stage prompts; no agent self-approval.
- Fresh initial typecheck attempt failed at pnpm registry DNS inside the sandbox. Approved rerun reached TypeScript and failed on the newly added GUI test's not-yet-implemented patch test API. This is recorded as a failing conformance check, not a pass; final results will supersede it below.

## Owner confirmation and continuation authorization — 2026-12-09

- Later steering: "Work with real data, and if you need a key, ask the user for one." Real local Ollama testing was available, so no API key was needed, created or used. A complete model/native-approval/HTTP-MCP read of real repository data passed; see the Stage 04 report. The owner's pause was followed by an explicit request to continue.

- Direct current-conversation instruction: "Have stages 2 and 3 been completed? If so, you have full authorization to proceed until the end."
- Following the execution audit and passing independent baseline checks, this confirms the recorded Stage 02 (`16445e1`, ADR 0011) and Stage 03 (`b995b1c`, ADR 0012) gates and authorizes implementation/verification of the remaining stages in this existing development worktree. The previous confirmation blocker is resolved.
- Work continues in order, preserving deterministic security, exact-revision apply approvals, sandbox/tool approval settings and the prohibition on auto-commit/merge/push. Future production security gates are not self-approved; unverified features remain disabled. No external distribution is authorized by this continuation instruction alone.
- Current bounded change set: Stage 04 broker-authoritative MCP tool schema/classification state, existing receipt-engine reuse, journaled single-use dispatch, conformance tests; then SDK host/transport and UI integration. Threats: untrusted annotations, stale schema/classification, forged scope, replay, approval expiry, transport loss and secret disclosure. Failures deny dispatch or report unknown outcome without retry.

## Codex execution audit / restart point — 2026-12-09

- Task: inspect Claude's executed work and resume; status **blocked** for dependent implementation pending current-owner confirmation of Stage 02 at `16445e1` with ADR 0011 and Stage 03 at `b995b1c` with ADR 0012. Existing historical acceptance records are preserved.
- Development workspace: `stage04-mcp-host` at `e8bf370`, `.claude/worktrees/stage01-review-fixes`; main has an older working-copy baseline and was not synchronized.
- [Execution review, exact commands, results, changed paths, security boundaries, risks and restart plan](reviews/CLAUDE-EXECUTION-HANDOFF-2026-12-09.md).
- Fresh checks: 194 contracts, 157 extension, 31 Rust library and 342 runtime tests pass; one opt-in live test skipped. Runtime needed an explicitly approved rerun because the sandbox denies loopback sockets (`EPERM`); sandbox attempt interrupted, not counted as passed. Lint and all three package typechecks exit 0.
- No Stage 04 product implementation found beyond contracts/ports; no end-to-end MCP gate claimed. No new delegation, product edits, commit, merge or push by Codex.

### Template fields

- Stage ID / date / agent / model:
- Base revision / proposed revision:
- Scope and changed files:
- Commands and actual exit status:
- Gate evidence (pass/fail/not run):
- Known gaps and follow-up:
- Human or authorized CI acceptance (identity, revision, date): pending

## Stage 01 independent review — 2026-12-08

- Stage / task ID: 01 / Codex independent review; status: **blocked / REQUEST_CHANGES** (advisory; no human acceptance).
- Reviewed revision: `f2526278a6d63606c33d111e54e72ad7d1b9f420`, base `7e89bc8`. Stage 01 commits arrived during review; subsequent uncommitted Rust edits were not validated by the earlier passing Rust run.
- Findings and fix acceptance criteria: [Claude feedback](reviews/STAGE-01-CLAUDE-FEEDBACK.md). Four reproduced issues: stale-lock ownership race, replay starvation on a valid large event, completed RPC mutation replay, and newest-session exclusion under listing limits.
- Evidence: [reproduction source](reviews/stage-01-repro.mjs), commands/results in the feedback. Existing TS tests 270 passed, integration 9 passed, typecheck/lint exit 0 after approved reruns; Rust 27 passed on the earlier snapshot after approved rerun. Initial npm DNS and Rust socket sandbox failures are recorded separately. GUI E2E and packaging were not independently rerun.
- Changed paths: this ledger, the feedback report, and the reproduction source only. No product fixes, commits, merges, or pushes by the reviewer. Preserve concurrent product edits.
- Gate: existing tested suites pass; four counterexamples fail required behavior; final revision stability and independent GUI/packaging checks remain unresolved. Fix Stage 01 and obtain human acceptance before Stage 02.
- Handoff: saved for Claude in the repository. No active tmux session or Claude messaging tool was available; direct delivery is not confirmed.
- Continuation: local Claude Code CLI was discovered; active session discovery returned `[]`. A scoped file-tools-only fix prompt was attempted in restricted/manual mode. The sandboxed attempt was unresponsive and interrupted (130); the approved outside-sandbox retry timed out after 120 seconds (124), with no response or product edits. Delivery/acknowledgement remains unconfirmed; see the feedback report's continuation section.
- Continuation verification: HEAD still `f2526278a6d63606c33d111e54e72ad7d1b9f420`, transient Rust edits gone. Rust format/Clippy exit 0; approved Rust suite exit 0 (27 tests). All four counterexamples reproduced again; no fixes appeared. Status remains blocked; no stage acceptance.

## Stage 00 log

- Stage ID / date / agent / model: 00 / 2026-12-08 / Claude Code (lead + 3 parallel subagents: isolation, VS Code, dependencies) / claude-opus-5-5
- Base revision / proposed revision: no Git repository (not initialized; AGENTS.md: initialize only if asked) / working-copy files listed below
- Scope and changed files: docs/THREAT_MODEL.md, docs/FEASIBILITY.md, docs/feasibility/{isolation,vscode,dependencies}.md, docs/adr/README.md, docs/adr/0001–0007, prototypes/isolation/, prototypes/vscode-comments/, prototypes/sdk-probe/, this file
- Commands and actual exit status:
  - `bash prototypes/isolation/run-probes.sh` -> exit 0, 24 PASS / 0 FAIL / 0 BLOCKED (agent run; lead re-run exit 0, no FAIL lines)
  - `cd prototypes/vscode-comments && timeout 240 npm test` -> exit 0, 12 passing (ran on live display :0, no xvfb)
  - `npx vsce package --target linux-x64 ...` -> exit 0; darwin-arm64 VSIX also installed on linux (exit 0, not rejected)
  - `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code prototypes/sdk-probe/sqlite-probe.mjs` -> exit 0 (WAL, FTS5, FK, rollback) (agent + lead re-run)
  - `node prototypes/sdk-probe/sqlite-probe.mjs` (node 22.22.1) -> exit 0 with experimental warning
- Gate evidence: language split pass (proposed ADR); SDK versions pass (proposed); IPC pass (prototype); isolation pass on this host only; authentication pass (doc review); storage pass; license pending human choice; both-side diff comments API-level pass, visual not run
- Known gaps and follow-up: see docs/FEASIBILITY.md "Unknowns"; pnpm not installed; single-host isolation evidence; no seccomp filter; Git repo not initialized
- Human or authorized CI acceptance (identity, revision, date): the user (project owner), pre-git working copy, 2026-12-08 — accepted; license Apache-2.0

## Stage 01 log

- Stage ID / date / agent / model: 01 / 2026-12-08 / Claude Code lead (contracts, codec, fixtures, integration) + 4 worktree subagents (contracts tests, Rust core, runtime, extension) / claude-opus-5-5
- Base revision / proposed revision: 7e89bc8 (baseline) / main HEAD after "Stage 01: record status" commit
- Scope and changed files: packages/contracts (zod contracts, frame codec, validators, tests, schema generator), protocols/ (spec, fixtures, generated schemas), packages/runtime (domain, ports, fake model/broker, node:sqlite persistence, fd-3 worker), crates/native-core (frame codec, protocol types, fake broker binary), apps/vscode-extension (manifest, launcher, RPC client, session controller, webview, status bar, commands, output channel, E2E), root workspace config, eslint.config.mjs, pnpm-workspace.yaml (allowBuilds deny), docs/DEVELOPMENT.md
- Commands and actual exit status (lead re-run on merged main, Linux x64, node 22.22.1, VS Code 1.147.0 / Node 24.22.1, cargo 1.100.1):
  - `./scripts/pnpm.sh install --frozen-lockfile` -> 0
  - `./scripts/pnpm.sh build` -> 0; `typecheck` -> 0; `lint` -> 0
  - `./scripts/pnpm.sh test` -> 0 (contracts 158, runtime 54, extension 58)
  - `./scripts/pnpm.sh test:integration` -> 0 (runtime 6, extension 3; worker bundle run under VS Code's Electron Node)
  - `./scripts/pnpm.sh test:e2e` -> 0 (launch 1: 9 passing; launch 2 relaunch persistence: 1 passing; live display :0)
  - `cargo fmt --all -- --check` -> 0; `cargo clippy --workspace --all-targets -- -D warnings` -> 0; `cargo test --workspace` -> 0 (16 unit, 3 conformance, 8 process)
  - `pnpm --filter agent-studio-vscode run package` -> 0, agent-studio-vscode-linux-x64.vsix, 8 files, sha256 8c3fccd8f091daddc132fdd1b6eba1e300be8966187abb08f8aade0203b62118
- Gate evidence: installable dev extension pass; persisted session (worker restart + VS Code relaunch) pass; fake streaming pass; mode controls + policyVersion pass; no privileged functionality pass (fake broker strictExecution=false, no shell/file edits); runnable commands documented (docs/DEVELOPMENT.md) pass; shared TS/Rust fixtures pass
- Known gaps and follow-up: untrusted-workspace, Remote/WSL, macOS, Windows not run; webview visual rendering not machine-checked; Rust/TS differ on lone-surrogate and >128-depth JSON (both fail closed; add shared fixtures); hello_ack lacks native build hash (ADR 0003, stage 02); session.list truncation has no cursor; socket writes ignore backpressure; workspace DB lock pid-reuse edge case; multi-root uses first folder
- Human or authorized CI acceptance (identity, revision, date): pending

## Stage 01 Codex continuation — final development build

- Stage / task ID: 01 / resume Claude work and finish review fixes; status: **blocked for acceptance**, development build available.
- Base/workspace: main `f2526278a6d63606c33d111e54e72ad7d1b9f420`; reused Claude's isolated fix commit `4fe90ba3574a8d05bbdcb38f8b0243ceb106bc8c` as a working-copy patch. No merge, commit or push.
- Agent/model: Codex lead plus three explicitly authorized `gpt-6.2-sol` agents, medium reasoning; focused disjoint implementation and independent reviews. No fabricated efficiency/accuracy benchmark.
- Findings: SQLite lifetime ownership; safe new-event replay; bounded same-connection request deduplication preserving v1 out-of-order IDs; UNKNOWN_OUTCOME guidance; newest-open resume. Supplemental regressions fix oversized provider diagnostics and unsent-ID gaps, and avoid a newer test-only Node API.
- Exact commands/results, full changed paths, source identity, risks and rollback: [continuation report](reviews/STAGE-01-CODEX-CONTINUATION.md).
- Final checks: `./scripts/pnpm.sh build`, `typecheck`, `lint`, `test`, `test:integration`, `test:e2e`, `--filter agent-studio-vscode run package` all exit 0 after final source correction. Counts: 295 TS unit, 11 integration, 9+1 E2E. Rust fmt/Clippy exit 0; `cargo test --workspace --locked --offline` exit 0, 27 tests.
- Artifact: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, 365757 bytes, SHA-256 `16d90c08c2d4fb82985de57005649f7236768f7bdae5c3b8e4b220b75b1c8d30`. Eight entries; packaged JS matched built output; installation and extension listing in a disposable `/tmp` VS Code profile both exit 0.
- Final source manifest: [105 files](reviews/STAGE-01-SOURCE-MANIFEST.sha256), SHA-256 `a4ba1a67d35ad4eccce536cf10232cb1ff356de746759a2ce21db07192c6a343`; manifest verification and `git diff --check` exit 0.
- Gate evidence: new-workflow checks and packaging pass. Oversized legacy-event replay remains explicitly blocked with rows preserved (probe request 65398 bytes, INTERNAL size error, 2 stored events). Durable cross-connection retry identity is not implemented and automatic mutation retries stay disabled.
- Decisions pending: proposed ADR 0006 ownership amendment, [ADR 0008](adr/0008-durable-mutation-identity.md) and [ADR 0009](adr/0009-legacy-event-recovery.md), plus human Stage 01 acceptance. No original-apply or privileged execution path enabled.
- Skipped: other platforms, network filesystem locking, minimum-version installations and pixel-level GUI verification. Development-extension activation tested; fresh packaged installation tested separately.
- Next stage: Stage 02 remains not_started; follow prompts/codex after the prior gate is accepted.

## Owner authorization to proceed to Stage 02

- Authority: direct user message in this conversation: "You have authorization to proceed to the second stage or to conduct experiments." This follows the Stage 01 continuation report and the explanation that Stage 02 was awaiting the prior gate. The owner has authorized advancement of that concrete development baseline; this is human authorization, not agent self-approval.
- Accepted baseline for advancement: main HEAD `f2526278a6d63606c33d111e54e72ad7d1b9f420` plus the uncommitted Stage 01 working-copy source captured in `docs/reviews/STAGE-01-SOURCE-MANIFEST.sha256` (manifest SHA-256 `a4ba1a67d35ad4eccce536cf10232cb1ff356de746759a2ce21db07192c6a343`); tested VSIX SHA-256 `16d90c08c2d4fb82985de57005649f7236768f7bdae5c3b8e4b220b75b1c8d30`. No Git commit or merge was implied or performed.
- Scope: Stage 02 and supporting experiments only. Existing legacy oversized-event recovery and durable cross-connection retry proposals remain open. This authorization does not enable an unsupported isolation path, accept a future production security gate, or authorize subsequent stages.
- Initial experiment: the exact minimal ADR 0004 bubblewrap profile failed under the Codex sandbox (namespace creation denied), then succeeded outside it with explicit tool approval (exit 0). Host capability and agent-tool sandbox capability are recorded separately. No fallback is authorized.

## Stage 02 Codex continuation — blocked on journal trust boundary

- Stage / task ID: 02 / Native safety broker; status: **blocked**, pending a durable journal trust boundary and human security-gate review. Stage 02 was authorized by the owner for implementation and experiments; this is not gate acceptance.
- Base/workspace: `main` at `f2526278a6d63606c33d111e54e72ad7d1b9f420` plus the authorized Stage 01 working-copy baseline; all changes remain uncommitted.
- Summary: additive v2 broker, manual approval UI, scoped BusyBox runtime, and journal head checkpoint are implemented. The sandbox mounts only exact runtime files plus private scratch; host `/usr` directories are hidden. Journal checkpoint detects sandbox-command deletion/truncation, but another same-account process can delete or roll back both journal and checkpoint. This remains open under the immutable-evidence invariant. Review and design: [Claude feedback](reviews/STAGE-02-CLAUDE-FEEDBACK.md), [ADR 0010](adr/0010-scoped-execution-runtime.md).
- Full changed-path list, toolchain, test commands/counts, hashes, boundary evidence, risks and recovery notes: [Stage 02 continuation report](reviews/STAGE-02-CODEX-CONTINUATION.md).
- Latest Rust checks: format, Clippy and full workspace tests pass outside the sandbox. Actual Bubblewrap sandbox suite passed 5/5, including host-sentinel isolation, and actual v2 broker integration passed 1/1 with explicit approval, single-use receipt, original preservation and journal corruption/suffix-deletion refusal. Sandbox-local process test attempt failed with `Operation not permitted` and was not counted as a pass.
- TypeScript suites: contracts 179, runtime 76, extension 83; runtime process integration 7 and extension process integration 4 passed. Lint/typechecks/build passed. Linux x64 VSIX SHA-256 `d362b5b06ed2b7552924e739bfd687b2860f00e1ddd6d2fd792d8cf70ed6d99c`; bundled shim is static and manifest hashes match.
- Gate evidence: scoped runtime and sandbox-command journal regressions pass on this Linux x86_64 host. Journal rollback by a separate same-account process remains unresolved under immutable-evidence requirements. `seccomp` and aggregate cgroup caps remain unavailable and disclosed. Live GUI E2E, fresh-profile install and non-Linux/Remote host tests were not run. No claim is made for those environments.
- Risks / decisions pending: establish a journal checkpoint outside the shared rollback boundary or narrow that requirement through an authorized design decision; human security-gate review, Stage 01 proposed ADR 0008/0009 review, and platform support review. No subsequent stage started.
- Human or authorized CI acceptance (identity, revision, date): pending.

## Stage 02 Claude verification — 2026-12-09

- Stage / task ID: 02 / verify the Codex continuation and resolve the remaining blocker. Status: **blocked** until the owner decides ADR 0011. Agent/model: Claude Code, Opus 5.5.
- Base/workspace: branch `stage02-continue` = `f252627` + `6ec4f24` (Codex working copy imported unchanged, 69 files) + this verification commit. Worktree `.claude/worktrees/stage01-review-fixes`. The main checkout was not modified.
- Re-run on Linux x86_64 (Node 22.22.1, Rust 1.100.1, VS Code 1.147.0):
  - install, build (native included), typecheck, lint: exit 0;
  - unit tests: 179 contracts, 76 runtime, 83 extension;
  - integration tests: 7 + 4;
  - Rust: fmt and clippy pass, 40 workspace tests (6 ignored);
  - real Bubblewrap tests: `sandbox_security --ignored` 5/5 and `core_process --ignored` v2 broker test 1/1;
  - VSIX packaged, 11 entries, SHA-256 `988450a996adce67eddb6801fe3c34aa934cc40d74ccf225a2abad27153b897c`.
- E2E: the first run failed 1 of 9 (`every contributed command is registered` expected 9 commands; Stage 02 adds `agentStudio.runIsolatedCommand`, so there are 10). I updated the test to expect 10 and to require the new command; the re-run passed 9 + 1. Codex had not run E2E for Stage 02.
- Hardening: the receipt-token check in `authorization.rs` now uses a constant-time comparison, with a unit test. Rust re-run is green.
- Blocker proposal: [ADR 0011](adr/0011-journal-trust-boundary.md) (proposed) scopes the journal guarantee to product-controlled actors and accidental loss. Same-account host rollback is out of scope per DESIGN §4.1 and THREAT_MODEL §4 (new row T17). Stage 02 stays blocked until the owner accepts or rejects it, and needs human security-gate acceptance.
- Still open: ADRs 0006 (amendment), 0008, 0009 and 0010 are proposed; seccomp and aggregate cgroup limits are not implemented; no fresh-profile install or live approval GUI test; non-Linux platforms are unsupported.

## Stage 02 open-item development — 2026-12-09

- Stage / task ID: 02 / close the remaining open items. Status: **blocked**: proposed work awaiting the owner's decision on ADR 0011 and human security-gate review. Agent/model: Claude Code (Opus 5.5) lead plus three worktree subagents (seccomp, aggregate limits, VS Code E2E/install), authorized by the owner ("use agent to split task").
- Branch `stage02-continue` adds these on top of `d226523`:
  - `fa9c04f`: aggregate cgroup limits;
  - merge `c992e3c`: E2E and install;
  - merge of `af56c5d`: seccomp;
  - lead fixes, in the merge commit.
- Added:
  - **seccomp:** a hand-assembled cBPF deny-list filter via `bwrap --seccomp`. The probe requires `Seccomp: 2`, EPERM from `unshare`, and no inherited descriptors, otherwise it fails closed.
  - **Aggregate limits:** a verified transient `systemd-run --user --scope` with MemoryMax 256 MiB, no swap, OOM kills the whole tree, TasksMax 32, CPUQuota 100%, and `cgroup.kill` on cancel. Without it, the disclosed degraded mode (per-process limits only) applies.
  - **Testing:**
    - a live VS Code E2E (launch 3) through the real runtime, broker and Bubblewrap, covering approve, deny, dismiss, dirty-workspace refusal and original-unchanged checks; scripted approval only under `ExtensionMode.Test`;
    - `test:install`, which installs the package into a fresh profile and checks binary hashes against the manifest.
- Product bugs found and fixed:
  - (1) `globalStorageUri` uses the `vscode-userdata:` scheme in VS Code 1.147, so isolated commands never ran in a real host.
  - (2) VS Code extension-host descriptors leaked into sandboxed commands. The core now seals inherited descriptors at startup; regression test added; see ADR 0010.
  - (3) The probe hung because a `Command` builder held pipe ends.
  - The shim's error now names the failed check.
- Commands, all exit 0 on Linux x86_64 with the systemd 259 user manager:
  - Rust: `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace` (55 passed, 12 ignored), `sandbox_security --ignored` 11/11, `core_process --include-ignored` 11/11;
  - TypeScript: `./scripts/pnpm.sh build`, `typecheck`, `lint`, `test` (179 + 76 + 87), `test:integration` (7 + 4), `test:e2e` (9 + 1 + 7, all launches passed), `test:install` PASS.
- Still open:
  - ADRs 0006 (amendment), 0008, 0009, 0010 and 0011 are proposed;
  - the seccomp filter is a deny list, not an allow list;
  - the spawn lock is a convention;
  - the real modal click is not exercised (scripted answers only);
  - macOS, Windows and Remote are not tested;
  - hosts without a systemd user manager run in degraded mode;
  - `docs/reviews/STAGE-02-CODEX-CONTINUATION.md` is historical and still says seccomp and aggregate limits are unavailable.

## Owner acceptance of Stage 02 — 2026-12-09

- Authority: direct user message in this conversation: "yes approve start next step" in answer to the explicit question "Do you accept ADR 0011 … and Stage 02 on branch stage02-continue, so Stage 03 can start?". Human acceptance, not agent self-approval.
- Accepted revision: `stage02-continue` @ `16445e1`. ADR 0011 accepted. ADRs 0006 amendment, 0008 and 0009 (Stage 01 proposals) remain proposed.
- The owner asked work to continue through the remaining stages. Per AGENTS.md each later stage is delivered as `proposed` and its gate still needs human acceptance.

## Stage 03 log — 2026-12-09

- Stage / task ID: 03 / Model gateway. Status: **proposed**, awaiting human acceptance. Agent/model: Claude Code (Opus 5.5) lead plus three worktree subagents (gateway core, provider adapters, extension), authorized by the owner.
- Base: `stage02-continue` @ `3e99acd` (Stage 02 accepted). Branch `stage03-model-gateway`:
  - contracts and ports `222ada5`;
  - adapters `11d3181`;
  - extension `8bbd0e0`;
  - core `b4ede66`;
  - lead integration commit.
- Built:
  - contracts for runtime protocol v3: model methods, 6 event kinds and 4 error codes (additive; v1/v2 frozen);
  - an egress-enforcing transport;
  - an in-memory credential vault with redaction;
  - the registry, gateway, and probes with capability versions;
  - fake, OpenAI-compatible, Ollama, Anthropic, Gemini and OpenRouter adapters, with bounded SSE/NDJSON parsers and 69 replay fixtures;
  - storage: model_connections (credential reference only), model_info, session_models, model_usage;
  - billing labels, with null (unknown) cost never shown as 0;
  - explicit-only fallback that never widens egress, and bounded retries before any output;
  - extension: SecretStorage keys, Add/Select/Remove/Refresh model commands, a status bar model item, and sidebar usage, cost and tool-request display (tools are never executed).
  - Design record: [ADR 0012](adr/0012-model-gateway.md), proposed.
- Commands, all exit 0 on Linux x86_64:
  - `./scripts/pnpm.sh build`, `typecheck`, `lint`;
  - `test`: contracts 186, runtime 342 + 1 skipped (opt-in live), extension 157;
  - `test:integration`: runtime 9, extension 4;
  - `test:e2e`: launches 9 + 1 + 7 + 8, all passed. Launch 4 covers model switching against a loopback mock OpenAI-compatible server, streamed text and usage, switching back to fake, no secret in logs, and refusal of a plain-http remote URL;
  - `test:install` PASS;
  - `cargo test --workspace` 55 passed.
- Live opt-in: local Ollama `qwen3:4b`, offline. The test passed with caps of 32 and 600 tokens (evidence in ADR 0012).
- Not done / risks:
  - no live test against a cloud provider (no credentials used);
  - no request-side tool definitions are sent;
  - some wire-format details (OpenAI-compatible, parts of Gemini and OpenRouter) are from memory and pinned by fixtures; see the adapter file headers;
  - `max_tokens` may be rejected by OpenAI reasoning models;
  - redaction of model text can miss a secret split across two deltas;
  - context is rebuilt by replaying the session's whole event log;
  - a v1/v2 client can receive Stage 03 event kinds for a session a v3 client has bound.

## Owner acceptance of Stage 03 — 2026-12-09

- Authority: direct user message "yes" in answer to the explicit question "Do you accept Stage 03 (Model gateway) on branch stage03-model-gateway at b995b1c, and ADR 0012, so I can start Stage 04 (MCP host)?". Human acceptance, not agent self-approval.


## Stage 04 completion candidate — 2026-12-09

- Stage / task ID: 04 / finish missing MCP paths; status **proposed**, awaiting human gate review.
- Base/workspace: `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2` plus the existing uncommitted continuation; `.claude/worktrees/stage01-review-fixes`. User instruction: “build what need for finish”. Existing product work was preserved; main was not synchronized.
- Implemented the remaining local-server launch/relay, explicit OAuth sign-in/callback/refresh, isolated MCP SecretStorage, protocol-v4 extension commands/tree and live approval UI. Full report includes exact changed paths, security boundaries, test failures and corrections, final candidate identity, supported profile and rollback constraints: [Stage 04 completion report](reviews/STAGE-04-COMPLETION-REPORT.md).
- Fresh verification: 197 contract tests, 406 runtime tests (2 opt-in live tests skipped), 164 extension unit tests; runtime integration 10 passed / 1 live skipped including real native STDIO, extension process integration 4 passed; Rust workspace 65 passed / 14 ignored, explicitly selected sandbox tests 12 passed (including one child helper), broker process tests including ignored cases 12 passed. TypeScript builds/typechecks, lint, Rust fmt/Clippy and diff checks pass. Final VS Code E2E and packaged-install evidence are recorded in the completion report.
- Stage 04 security gate and ADR 0013 acceptance remain pending. No commit, merge, push, release, original-source apply or Stage 05 work was performed. The next dependent stage is Stage 05, after acceptance under AGENTS.md.


## Owner acceptance of Stage 04 and continuation — 2026-12-09

- Direct response to the explicit question accepting the tested Stage 04 candidate/ADR 0013: “Start the next stage after finishing it. Start the following stage. Begin developing all the stages.” This accepts advancement from the concrete candidate reported immediately above and authorizes remaining implementation in dependency order. It does not authorize distribution, automatic original-source application, commits/merges/pushes or agent self-approval of a future security gate.
- Accepted identity: Stage 04 completion report, 220-file source manifest SHA-256 `9b8bbd9f19e3c08f4e32880ec29f43a17e32d19aa6374692bb78dab9c05dbcb0`, VSIX SHA-256 `18bd5485279363b3535cd075e235f8b3bd599ac0767e7ab5a82d764316eb857b`; manifest verified before product edits for Stage 05.
- Bounded next change: Stage 05 contracts/native patch gateway, immutable blob/revision capture, runtime review/comment persistence, native diff/comment UI, exact revision/manual approval, journaled apply/recovery/rollback. Reuse native receipts/journal and the runtime SQLite writer. Threats/tests: unsafe paths, symlinks/binary/case collisions, stale base/revision, unsaved buffers, receipt replay, comment remapping/loss, interruption between replacements and drift-protected recovery. Status remains proposed until evidence and human security review.

Final process cleanup: stopped the additional Codex restart816455 and project-only launcher1824072. Only current-session ancestor processes remained; see reviews/evidence/STAGE-08-PROCESS-CLEANUP.json.

## Stage09 integration and context visibility — 2026-12-10

- Sole agent `/root`, authorized development copy only; no additional agents, process cleanup, commit, merge, push or distribution. Owner steering: “Context management should be the most critical aspect of the system’s integration … its presentation within the user’s log is also important.”
- Implemented scoped immutable SQLite FTS5/symbol evidence under the existing writer; version9 contracts/migration9; byte/model-reserved deterministic packing; shared immutable source cache after fresh native checks; explicit local source-retention consent and read-only preview. Full required writer source/plan/feedback remains whole.
- Actual plan/code/orchestrator/model-review requests preflight the complete serialized messages; metadata records exact message/source fingerprints, required components, model/configuration, capacity/output reserve and matching inference trace. Activity notices distinguish local previews, ready/blocked requests and model outcomes; no source/query/feedback bodies in the new summary events.
- Review found/fixed cross-scope ranking influence, immutable-evidence resave ambiguity, parser-version reuse, cache counter misattribution, late model changes during native freshness checks, transcript projection filtering, pre-v9 unknown-event compatibility and a native nullable-workspace result previously producing TypeError/INTERNAL on source drift. Regressions cover deterministic scoped ranking, immutable exact excerpts, mandatory overflow, stale/mode/policy/model/base exclusion, singleflight/eviction/cancellation/pending quota, replay and live log visibility.
- Tests-first evidence includes optimized read fixture failure32≠8 before cache integration, immutable evidence resave accepting a changed subset before fix, transcript projection returning no context notice before fix and legacy peers receiving unsupported context kinds before wire projection. A sandboxed full suite timed out in a loopback HTTP test and was stopped through its own command session; host loopback reruns were authorized. Full final commands/results and candidate identities follow in the completion report.
- ADR0018 proposed. Stage10 remains not_started pending the human gate.

## Stage09 final candidate — 2026-12-10

- Status proposed; completed implementation and verification, human acceptance/ADR0018 still pending. Full requirements,73 changed source paths, decisions, measured limits, exact commands, security boundaries and rollback: [completion report](reviews/STAGE-09-COMPLETION-REPORT.md).
- Final commands exit0: typecheck, lint, build, generated-schema drift,231 contracts +589 runtime +233 extension units (1053 passed;2 opt-in live skipped),12 runtime/native integrations (1 opt-in live skipped),4 Electron bundled-worker integrations,10 sequential VS Code launches (58 passed), package and disposable install/uninstall. Eleven VSIX product files match current compiled/source/native/license bytes;0700 native modes and unchanged accepted08 core/shim hashes checked. Existing38 Rust source/config files unchanged; accepted08 Rust suites reused, deliberate OOM security test not rerun.
- Paired authored source-read fixture32→8 calls with4 fresh native checks and identical captured-file digest. Held-out4-task authored relevance fixture keeps recall/precision1.0 with48695→6739 payload bytes; no model-answer quality, actual billed tokens, RSS or production speed claim. Existing required writer source/plan/feedback retained whole.
- Exact source manifest SHA256 `4b7e59f311b5366f570fea79ce7583a68a385206f667f702dd0bfe04cc4d136d`; matching VSIX `e429178cbac4b68d309f32094dc94d354c9dc0d4aae429b0767701a15976335c`. Verified local archive `/tmp/agentstudio-stage09-candidate-4b7e59f311b5.tar.gz` SHA256 `0fa0c6c2076ba7082b4fc3aa94a1bcd68780f0fa57a218b1dd1059e982b395e5`; source freeze unchanged. Archive excludes private DBs/profiles/credentials. [Candidate evidence](reviews/evidence/STAGE-09-CANDIDATE.json).
- The actual source-drift failure was a null native workspace dereference, reproduced as TypeError before fix; now cache invalidation plus durable STALE_BASE refusal and a clear visible warning. Final real-editor tests prove no inference/original mutation on that failure. Review also verified the existing exact original-apply and independent reviewer gates.
- Stage10 not_started. Only human/authorized CI acceptance can advance this candidate. No commit, merge, push, distribution, original-root synchronization or unrelated process termination.

## Owner acceptance of Stage09 and Stage10 start — 2026-12-10

- Direct owner response “start next step and start build” follows the completed Stage09 candidate report and explicit Stage09/ADR0018 gate. This is human acceptance of source410 / manifest `4b7e59f311b5366f570fea79ce7583a68a385206f667f702dd0bfe04cc4d136d` and VSIX `e429178cbac4b68d309f32094dc94d354c9dc0d4aae429b0767701a15976335c`, reverified before Stage10 edits. ADR0018 accepted. No acceptance of future production/security gates, provider terms, account access or distribution is inferred.
- Stage10 bounded plan: inspect documented Codex App Server and ACP contracts and official authentication/terms; version-pinned bounded JSON-RPC codecs and fixture-backed conformance; exact session/model/context pinning, requests/events/cancellation/account state/error/billing normalization through existing owners; deny unmediated execution, tools, network, original writes and unsupported capabilities. Keep real harnesses disabled unless native isolation/egress/mediation is demonstrably sufficient. Retain existing direct Claude API support; do not add Claude subscription login.
- Tests before implementation: malformed/oversize/interleaved frames, unexpected requests/hidden/unknown events, stale thread/turn/model/scope, auth expiry/quota/unavailable model, cancellation/unknown outcomes, denied command/file/network/permission escalation and billing no-fallback. No existing client credentials or live account use; any live account test is opt-in. Sole agent, sequential bounded checks, login=false, no unrelated process termination. Source candidate/archive and older original working directory preserved.

## Stage10 completed conformance candidate — 2026-12-10

- Status proposed; human Stage10/ADR0019 gate pending. Source of authorization: direct owner “start next step and start build” accepted Stage09/ADR0018; “continue from where you stop continue” resumed this Stage10 task after interruption. Sole `/root`, no delegation, unrelated process termination, account/token access, commit/merge/push or distribution.
- Reviewed official Codex/ACP/Anthropic documentation and generated the installed Codex0.175.0 schema offline. This build lacks a verified native harness launch/scoped-read/complete tool and provider-only egress/credential bridge. Actual Codex/ACP/Claude Code execution remains disabled; protocol/capability labels cannot enable it. Existing direct API providers and exact original-apply/reviewer gates are retained. [ADR0019](adr/0019-external-harness-conformance.md), [provider matrix](PROVIDERS.md).
- Implemented bounded offline JSONL/RPC/account/transcript conformance, exact full context text SHA256 pin, terminal evidence/immutability, unknown outcome/no retry/fallback, denied command/file/permission/token requests and honest usage/billing. Only read-only v10 compatibility inspection is wired to production; its native command and durable activity notice survive restart. Live account integration is not claimed.
- Final commands exit0: typecheck, lint, build, generated-schema drift,233 contracts +615 runtime +235 extension units (1083 passed,2 opt-in live skipped),13 runtime/native integrations (1 opt-in live skipped),4 bundled Electron integrations,11 sequential editor launches (61 passed), package and disposable install/remove. ZIP11 product entries compared; native hashes/0700 modes and source/archive matching verified. Rust38 source/config files unchanged; accepted Rust suites reused, deliberate OOM test not rerun.
- Concrete candidate:430-source manifest SHA256 `23bf3ad683d200b821ca38d0584eab10bc2079263942e84e7baf6023ee2d08e3`; VSIX `197ccb0a55745f964a0b47e072169b0ea7fd4bf0f2051d8fba37b7cb7409a9e9`; verified archive `/tmp/agentstudio-stage10-candidate-23bf3ad683d2.tar.gz` SHA256 `e13470689c1fd5f84fbbcc4647b28c539c060c4b06147925d5d03b5fd3a55da6`. Source freeze unchanged; archive contains no private runtime DB/profile/credentials. [Completion report](reviews/STAGE-10-COMPLETION-REPORT.md) contains56 changed source paths, exact commands/results, limits, source references, rollback and gate checklist.
- Separate review regressions first failed for unsettled initialization writes, terminal duplicate revocation, unbound changed context bytes and optional pinned notification timestamps, then passed after fixes. Real UI status, preserved model/session, refused execution, legacy method gating and new-event compatibility/replay were verified.
- Stage11 remains not_started. Human acceptance is required before advancing; accepting this candidate does not enable unsupported real harnesses, import credentials or authorize live account tests.

## Authorized completion and additional experiments — 2026-12-10

- Status: **proposed / final verification in progress**. The owner authorized development of every remaining stage and an additional$3 of experiments, giving a combined$6 ceiling. Existing immutable candidate reports remain historical; their missing native bridge/live matrix findings are superseded only by the new evidence below. No production security, distribution or hosted CI gate is self-accepted.
- Implemented the private native v2 harness receipt/profile, exact scoped projection, synthetic-token inference relay, bounded typed lifecycle, prepared-turn coordinator and complete-journal reconciliation. The public provider route remains disabled; subscription account integration and general binary/tool support are not claimed. ADR0020/0021 are proposed decisions.
- Fixed aggregate-limit discovery for the real broker path, which deliberately clears its inherited environment. Native discovery now verifies the user runtime directory directly when its environment variable is absent. The stock-reference test confirms actual aggregate enforcement. This is not proof of the historical crash cause. Physical limit remains256MiB with swap0/pids32; the approved reference profile separately binds a1GiB virtual address envelope and refuses degraded isolation.
- Real-code evaluation now shares the production orchestration prompt. Five cloud strategies each reached exact scratch approval with8/8 checks; a real installed local-only strategy also reached8/8 without cloud fallback. Actual Node behavior tests reject the baseline and pass all six proposed corrections. Initial failures are retained, and no original source was applied.
- Added fixed-argv serial CI verification with sanitized environment, toolchain pin checks, private evidence, source-drift refusal, reproducible packaging and desktop install/uninstall coverage. Hosted CI remains external: no Git remote is configured and the repository destination question is pending. No repository creation, publication, commit, merge or push was performed.
- Paid experiments retain immutable reservations and completed-usage settlements at100x verified configured rates; unknown outcomes retain full holds. This ledger is a conservative authorization control, not a provider invoice. Final counts, commands and artifact identity will be recorded in the new completion report after the frozen-source run.

## Permission, state, analytics and process-liveness follow-up — 2026-12-10

- Status: **proposed / final verification pending**. The owner explicitly expanded testing beyond E2E to failed/missing consent and responses, permissions, state changes and analytics, then requested bounded processes, documented approval bases and removal of duplicated lifecycle code. The implementation remains in the authorized development copy; no production gate is self-accepted.
- Reproduced and fixed UI false-approved messaging, duplicate decisions after a lost patch response and stale negative-response adoption into a switched scope. Permission/state/analytics tests exercise actual runtime transactions and persisted usage: unanswered/denied/expired/restart-lost consent produces zero model dispatch/usage, while a committed but undelivered approval remains approved once without executing. The forensic reader first releases the intentional sole-writer lock; an initial test fixture lock error was not a product regression.
- Missing provider replies and non-cooperative iterator cleanup no longer hold local tasks forever. Gateway and scheduler share finite `BoundedWait` work/settlement guards, discard late outputs and retain unknown allowance once. No new dispatch follows cancellation. Stream/listing deadlines and event/entry caps are explicit, only lowerable; unfinished/locally truncated work never reports complete zero cost from partial statistics. Missing terminal evidence cannot trigger retry/fallback.
- Native process termination distinguishes cancelled/failed/unknown from Exited0 success. MCP and harness reuse one terminal/cleanup owner; cleanup errors/panics/missing completion cannot return confirmed success. Recoverable sandbox-worker panic produces fixed unknown evidence through existing owners. An authored silent CPU loop is stopped by the existing native deadline without allocation or fork stress.
- Frontend native verification/command polling and retained comment/finding pagination now share bounded helpers. Event replay yields between finite batches, preserves its cursor on exhaustion and blocks action authority until confirmed catch-up; the explicit Resume Session History command preserves a healthy paused controller/cursor and restores readiness only after confirmed catch-up. These guards do not rewrite or drop persisted user events/comments.
- Process/authorization inventory, bounds, tests, duplication decisions and honest synchronous/kernel limitations: [process lifecycle audit](reviews/PROCESS-LIFECYCLE-AUDIT.md), [native lifecycle inventory](reviews/NATIVE-PROCESS-LIFECYCLE.md). Final central commands/counts and candidate hashes will supersede intermediate checkpoints in [the completion report](reviews/FINAL-STAGES-COMPLETION.md).

## PLAN/configuration race review — 2026-12-10

- Status: **proposed**. Owner requested PLAN switching/error review and investigation of configuration/performance changes not applying. Fixed demonstrated frontend cross-session intent/retry and false-success races for mode, policy and model/fallback controls;61 targeted tests plus frontend type/lint passed after reproduced failures.
- Fixed a backend asynchronous model-probe race: an old connection result could repopulate capabilities after configuration changed. Captured/current configuration now compare in the cache-write transaction. Four deferred/configuration-response regressions pass; no inference/network or credential use.
- Running jobs and approved plan budgets retain their original pins by design. PLAN permits model/configuration selection but forbids new execution/source writes. Native resource caps have no live configuration-update RPC. Exact failing performance setting/UI is still unspecified; the async clarification remains pending. [Detailed lifecycle/configuration findings](reviews/PROCESS-LIFECYCLE-AUDIT.md). Aggregate verification and final source/artifact identity follow in the final report.

## Final frozen candidate — 2026-12-10

- Status:**proposed**. Remaining supported-profile implementation and verification work is recorded in [the completion report](reviews/FINAL-STAGES-COMPLETION.md);human production/distribution gates remain unaccepted.
- Same frozen CI public-input hash `c2a21d7a5e07232bb4b98b5c89b616dc927d1100c360d22b4c87dd178a513800` passed checks,release and desktop without in-run drift:1200 unit +30 helper regressions,112 Rust defaults,17 explicit native security cases,13 runtime +4 Electron integrations,61 editor tests/11 launches,2 separate stock-reference integrations,repeated identical VSIX/install/uninstall. Explicit skips and platform/account limits remain recorded.
- Final real-code cloud cohort:five strategies8/8 with actual Node proof. Local independent quality:failed7/8,retained;feedback-assisted candidate8/8/Node pass but judge-rejected and not promoted/applied. Model judge acceptance is not correctness or source approval. [Persistent report](reviews/evidence/FINAL-TEST-RESULTS.html).
- Source498 files,manifest `ad0d00e725eb3ff82cc5a952b54f1080a91a87dd68be8d70ae66cefadc389240`;VSIX `1934bb346fa9006d5671d9928751772bf074063b6ea4b8bc3471c7bed7b76d03`. Private experiment ledger conservative charged-plus-held$2.10889/$6,not an invoice. No further paid requests. Prior archives preserved,no commit/merge/push/publication/original synchronization.
