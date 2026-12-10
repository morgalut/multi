# Implementation ledger

Initial state: specification delivered; no project code implemented, no tests executed. Update after each stage with actual evidence; only human/authorized CI accepts gates.

| Stage | State | Evidence / accepted revision |
|---|---|---|
| 00 Discovery / feasibility | accepted | Accepted by the user (project owner) 2026-12-08; ADRs 0001–0007 accepted; license Apache-2.0 |
| 01 Foundation / contracts | accepted | Owner explicitly authorized proceeding to Stage 02 after the continuation report; accepted development baseline is the 105-file Stage 01 source manifest and VSIX recorded below. Legacy compatibility and versioned retries remain documented limitations, not silently approved features. |
| 02 Native safety broker | blocked | Scoped runtime regressions pass on this Linux x86_64 host. Journal history can still be rolled back by another same-account process; immutable-evidence boundary needs resolution and human review. |
| 03 Model gateway | not_started | — |
| 04 MCP host | not_started | — |
| 05 Patch reviewer | not_started | — |
| 06 PLAN / CODE | not_started | — |
| 07 Standalone REVIEWER | not_started | — |
| 08 Multi-model orchestrator | not_started | — |
| 09 Context optimization | not_started | — |
| 10 External harness / account integration | not_started | — |
| 11 Evaluation / hardening | not_started | — |
| 12 Packaging / release | not_started | — |

## Stage log template

## Rust-analyzer discovery fix — 2026-12-09

- Stage / task ID: editor workspace discovery; status: **proposed**.
- Main workspace `f252627`: explicitly linked the existing root `Cargo.toml` in `.vscode/settings.json`. Initial analyzer failure predates creation of that manifest; current Cargo checks and fresh analyzer discovery pass.
- Commands, actual results, limitations and rollback: [maintenance report](reviews/RUST-ANALYZER-DISCOVERY-2026-12-09.md). Cargo metadata, all-target offline check, installed analyzer discovery and settings validation exit 0. Live editor reload was not available to this session.
- No stage gate accepted, source synchronized, commit, merge or push. Existing development worktree and product changes preserved.

## Completion-status audit — 2026-12-09

- Stage / task ID: all-stage completion check; status: **proposed** (audit only; project incomplete).
- Base commit / workspace: main `f252627`; newer development worktree `.claude/worktrees/stage01-review-fixes`, branch `stage04-mcp-host` at `e8bf370` plus uncommitted changes.
- Summary and requirements covered: inspected both ledgers, stage requirements, development report, source inventory and Git state. The newer development ledger records Stages 00–03 accepted; Stage 04 is partially implemented/proposed; Stages 05–12 are not started. Main's stage table describes an older baseline.
- Changed paths and key decisions: this audit entry only; no product edits or gate acceptance. Source checks confirm unfinished launch/OAuth operations are refused.
- Tests (fresh, main checkout, Linux; Node 22.22.1, Cargo 1.100.1): `../../node_modules/.bin/vitest run` in contracts -> exit 0, 179 passed; `../../node_modules/.bin/vitest run --config vitest.config.ts` in runtime -> exit 0, 76 passed; `../../node_modules/.bin/vitest run --config vitest.config.mts` in extension -> exit 0, 83 passed; `cargo fmt --all -- --check` -> exit 0; `git diff --check` in both workspaces -> exit 0 before this documentation entry. These main-checkout tests do not verify the newer development patch.
- Security and permission boundaries checked: status inspection only; no privileged execution, model calls, merge, push or apply. Development report explicitly leaves native STDIO isolation/relay, OAuth and extension MCP UI incomplete.
- Skipped tests / blockers / unresolved risks: no fresh development test suite, Rust execution, GUI, packaging or live integration rerun. Earlier development results are recorded evidence, not fresh audit passes. Stage 04 final build/integration, E2E, packaged install and acceptance remain pending.
- Diff and rollback / recovery notes: existing product changes and worktrees preserved; rollback of this audit consists only of removing this entry.
- Gate checklist: status inventory pass; Stage 04 completion fail (missing required paths); later-stage completion fail (not started); current development release verification not run.
- Next stage (do not start without approval): finish Stage 04 and its gate before Stage 05.

## Claude execution audit / newer development workspace — 2026-12-09

- Subsequent owner instruction in this conversation confirmed the prior gates and granted continuation: "Have stages 2 and 3 been completed? If so, you have full authorization to proceed until the end." Stage 04 implementation is now in progress in the development worktree below; the historical confirmation blocker is resolved. A later pause was followed by an explicit request to continue. Main product files remain untouched by this continuation.

- This main-checkout ledger describes the older uncommitted baseline. Claude subsequently worked in `.claude/worktrees/stage01-review-fixes`, now branch `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2`. Main was not merged or synchronized.
- That development branch records Stage 02/03 acceptance and contains Stage 04 contracts/ports. All four Stage 04 background agents stopped during source discovery at Claude's usage limit; their referenced worktrees are no longer present. No Stage 04 host implementation was recovered.
- Codex inspected saved command results and independently passed 194 contract tests, 157 extension tests, 31 Rust library tests and 342 runtime tests (1 live test skipped), plus lint and package typechecks. Runtime required an explicitly approved outside-sandbox rerun due to loopback `EPERM`.
- Full evidence and restart plan: [development execution handoff](../.claude/worktrees/stage01-review-fixes/docs/reviews/CLAUDE-EXECUTION-HANDOFF-2026-12-09.md). Confirmation of prior gates was requested before dependent implementation under AGENTS.md. Status: **blocked** pending that confirmation; no new product edits, commits, merges or pushes.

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
