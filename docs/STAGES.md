# Implementation stages — ordered build contract


Run one stage per authorized change set. Dependencies refer to accepted gates, not merely generated files. Default starting point is stage 00. For a blank repo the commands below are proposed aliases to create at stage 01, not commands guaranteed to exist yet.


## Standard commands to define


`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `pnpm package:vsix`. Add `pnpm test:security` and `pnpm bench` when their implementations exist. Optional Python: use a pinned virtual environment and `python -m pytest workers/eval`. Do not use a passing command that runs zero tests as evidence. Record exact toolchain and exit status.


## Stage index


| ID | Stage | Dependencies |
|---|---|---|
| 00 | Discovery and feasibility | None |
| 01 | Foundation and contracts | 00 |
| 02 | Native safety broker | 01 |
| 03 | Model gateway | 01, 02 |
| 04 | MCP host | 02, 03 |
| 05 | Patch reviewer and application | 02, 04 |
| 06 | PLAN and CODE vertical slice | 03, 04, 05 |
| 07 | Dedicated REVIEWER mode | 06 |
| 08 | Multi-model orchestrator | 06, 07 |
| 09 | Context and performance optimization | 08 |
| 10 | External harness and account integration | 02, 03, 05, 08 |
| 11 | Evaluation and hardening | 07, 08, 09, 10 |
| 12 | Packaging and release | 11 |



## Stage 00 — Discovery and feasibility

**Dependencies:** None.

**Expected paths:** `docs/adr/, docs/THREAT_MODEL.md, docs/FEASIBILITY.md, minimal disposable prototypes`.

**Implementation:** Inspect repository state and current official documentation. Verify native VS Code diff/comment behavior on both sides; evaluate bundled Node worker and platform VSIX packaging; probe Linux sandbox and child-process isolation, SDK version compatibility, and provider authentication terms. Define supported platform matrix, license, versions and explicit failure behavior. Do not scaffold production code yet.

**Verification:** Document exact commands and findings; demonstrate that an isolated process cannot write the original fixture or reach denied network if feasible; show UI comment prototype or verified fallback; record unknowns and fail-closed release boundaries.

**Exit gate:** Accepted ADRs for language split, SDK versions, IPC, isolation, authentication, storage and license. Any unproven strict execution path remains disabled.

**Agent prompts:** `prompts/claude/00.md` and `prompts/codex/00.md`.


## Stage 01 — Foundation and contracts

**Dependencies:** 00.

**Expected paths:** `apps/vscode-extension/, packages/contracts/, packages/runtime/, crates/native-core/, protocols/, tests/, scripts/`.

**Implementation:** Initialize pnpm/Cargo workspaces, lockfiles, TypeScript strict mode, lint/test scripts, extension manifest and activation. Establish four modes plus independent policy, typed RPC/events, fake model, fake native broker interface, SQLite migrations and transactionally persisted events. Build minimal sidebar/status bar and log stream. No actual shell or source edits.

**Verification:** Unit test schemas, transition guards, mode switching, malformed IPC, incompatible versions, migration/restart and event ordering. Run extension activation smoke test and shared TS/Rust fixtures.

**Exit gate:** Installable dev extension with persisted session, fake streaming and mode controls. No privileged functionality exposed. Document runnable commands.

**Agent prompts:** `prompts/claude/01.md` and `prompts/codex/01.md`.


## Stage 02 — Native safety broker

**Dependencies:** 01.

**Expected paths:** `crates/native-core/, protocols/, packages/runtime/src/workflow/, fixtures/security/`.

**Implementation:** Implement real native core with version negotiation, structured action requests, deterministic policy, user-bound single-use receipts, protected private IPC, safe path resolution, process limits, sandbox adapter, scratch snapshots and cancellation. Initially support clean local Git workspaces and Linux only if verified. Reject unsupported paths and platforms. Add approval UI and per-workspace scope.

**Verification:** Adversarial integration tests: path/symlink escape, malicious test subprocess, denied original write, network denial, credential env scrub, process-tree cancellation, receipt replay/expiry, untrusted workspace and unsupported sandbox. Test actual OS rather than only mocks.

**Exit gate:** No escape in declared test suite; all unsupported environments refuse execution. No original write path except future patch gateway; commands in manual require approval.

**Agent prompts:** `prompts/claude/02.md` and `prompts/codex/02.md`.


## Stage 03 — Model gateway

**Dependencies:** 01, 02.

**Expected paths:** `packages/runtime/src/models/, apps/vscode-extension/src/, fixtures/providers/`.

**Implementation:** Implement direct provider interface, normalized streaming events, credentials reference via SecretStorage, provider registry and capability probes, fake provider, OpenAI-compatible adapter, Ollama adapter, then Anthropic/Gemini/OpenRouter as documented. Implement billing labels, explicit egress policies, bounded timeouts, cancellation, token accounting and explicit fallback. No external harness yet.

**Verification:** Replay fixture streams with fragmented events, malformed tool calls, cancellation, 429 and errors. Assert no unauthorized cloud fallback or secret logging. Mock network in CI; opt-in live tests with explicit credentials and budget.

**Exit gate:** Model switching works and fake/local inference can run offline where supported. Unsupported capabilities clearly disabled; cost unknown is not zero.

**Agent prompts:** `prompts/claude/03.md` and `prompts/codex/03.md`.


## Stage 04 — MCP host

**Dependencies:** 02, 03.

**Expected paths:** `packages/runtime/src/mcp/, fixtures/mcp/, apps/vscode-extension/src/`.

**Implementation:** Use pinned official SDK to register STDIO and Streamable HTTP servers; discover tools/resources/prompts, implement OAuth where supported, connection lifecycle, namespaced tool IDs and input validation, authorized broker dispatch, scoped read cache and events. Support import preview without executing workspace config. Deny unknown server-initiated capabilities.

**Verification:** Fake STDIO/HTTP servers: discovery, timeout, reconnect, invalid schema, changed schema invalidates approval, injection, denied mutation, credential redaction, no unsafe retry, cancellation and isolated local launch.

**Exit gate:** A fake model can invoke an authorized MCP tool via the shared gateway; no direct bypass; read-only modes reject unknown/mutating tools.

**Agent prompts:** `prompts/claude/04.md` and `prompts/codex/04.md`.


## Stage 05 — Patch reviewer and application

**Dependencies:** 02, 04.

**Expected paths:** `crates/native-core/src/, packages/runtime/src/review/, apps/vscode-extension/src/comments/, tests/e2e/`.

**Implementation:** Implement immutable patch revisions, snapshot manifest, full diff and scope validation, virtual preview URIs, native diff and line comments (or tested fallback), comment anchoring/remapping, review status and exact revision approval. Implement broker apply journal, backups, base/hash checks, unsaved/dirty checks, recovery and rollback with drift protection. Reject unsupported changes explicitly.

**Verification:** Fixture tests: no original changes before approval, old approval after new revision, line movement and ambiguous anchors, dirty buffer/base conflict, malicious path/binary/symlink, crash between file operations, safe recovery, repeated receipt. E2E review-comment-revise-approve-apply.

**Exit gate:** Verified review-before-apply path; exact approved bytes only; no silent comment loss or recovery overwrite. Human accepts security gate.

**Agent prompts:** `prompts/claude/05.md` and `prompts/codex/05.md`.


## Stage 06 — PLAN and CODE vertical slice

**Dependencies:** 03, 04, 05.

**Expected paths:** `packages/runtime/src/session/, packages/runtime/src/workflow/, apps/vscode-extension/src/`.

**Implementation:** Implement plan revisions, plan approval, task execution against scratch workspace, bounded tool loop, evidence/context pack, structured edits, test authorization, patch handoff and session resume. Integrate native controls, model selection and event filters. Keep single-model strategy default.

**Verification:** Synthetic repo task from plan through code, command approval, test, inline feedback, revision and apply. Test cancellation, restart, malformed model output, out-of-scope edits, mode switch mid-run, budget and stale plan.

**Exit gate:** Usable single-agent coding extension using fake provider without external API. Original source remains unchanged until gate.

**Agent prompts:** `prompts/claude/06.md` and `prompts/codex/06.md`.


## Stage 07 — Dedicated REVIEWER mode

**Dependencies:** 06.

**Expected paths:** `packages/runtime/src/review/, fixtures/reviews/, apps/vscode-extension/src/diagnostics/`.

**Implementation:** Implement read-only review scopes, deterministic analysis adapters, structured finding/evidence contracts, provenance validation, dedup, verification/lifecycle, severity and uncertainty, selected finding handoff to PLAN/CODE, re-review and memory policy. Build four synthetic correction fixtures from docs/CORRECTIONS.md.

**Verification:** Verify citations and snapshot hashes, false-positive rejection, stale evidence, pre-existing vs introduced bug, read-only in Auto, selection-to-fix, re-review, rejected suggestion and comment resolution. Measure precision/recall on labeled fixtures; report limitations.

**Exit gate:** Standalone reviewer can produce actionable evidence and initiate corrections without writing original code. No unverified claim marked proven.

**Agent prompts:** `prompts/claude/07.md` and `prompts/codex/07.md`.


## Stage 08 — Multi-model orchestrator

**Dependencies:** 06, 07.

**Expected paths:** `packages/runtime/src/workflow/, packages/runtime/src/models/, fixtures/orchestration/`.

**Implementation:** Implement validated DAG, deterministic ready queue, per-role bindings, concurrency/resource semaphores, budget reservation/reconciliation, model routing and adaptive escalation. Separate scratch per writer, handle overlaps, deterministic integration, independent judge and shared evidence. Add task dashboard, pause/cancel, explain routing decisions.

**Verification:** Fake timed models: cycle rejection, dependency order, concurrent disjoint tasks, overlap serialization/conflict, rate limit, budget race, cancellation, failed prerequisite, unknown usage, local-only egress, bounded retries. Run single vs parallel controlled fixture; report timing not assumptions.

**Exit gate:** At least two models/fixtures execute simultaneously without lost updates; max concurrency and budget reservations enforced. Merged scratch goes through reviewer gate.

**Agent prompts:** `prompts/claude/08.md` and `prompts/codex/08.md`.


## Stage 09 — Context and performance optimization

**Dependencies:** 08.

**Expected paths:** `packages/runtime/src/context/, packages/runtime/src/persistence/, workers/eval/ (optional)`.

**Implementation:** Implement FTS5 and symbol retrieval, scoped immutable evidence, token budget, deterministic packing, version invalidation, shared read cache, optional context-engine port. Measure baseline before adding vector retrieval or native index. If justified, implement bounded embedding cache/singleflight and optional local ML without mandatory Python.

**Verification:** Deterministic order, required overflow, stale evidence exclusion, cross-scope isolation, model/version cache keys, simultaneous misses, cache eviction, cancellation and retrieval benchmark with held-out tasks. Compare context length and quality vs baseline.

**Exit gate:** Measured reduction in redundant work without unacceptable quality loss; no new mandatory service. If no gain, retain simpler baseline and document.

**Agent prompts:** `prompts/claude/09.md` and `prompts/codex/09.md`.


## Stage 10 — External harness and account integration

**Dependencies:** 02, 03, 05, 08.

**Expected paths:** `packages/runtime/src/models/harnesses/, docs/PROVIDERS.md, fixtures/harnesses/`.

**Implementation:** Recheck official provider terms. Implement documented Codex App Server/Sign in with ChatGPT integration only where authorized; adapter supports events, approval, cancellation, scope and billing. Claude API or authorized cloud provider; do not offer Claude subscription login without explicit authorization. Evaluate ACP/other harnesses with conformance gate. Keep incompatible adapters disabled.

**Verification:** Protocol fixtures, auth expiry, quota, unavailable model, unsupported permissions, attempted direct original write, unauthorized tool/network use, hidden events and billing fallback. Opt-in real account test only if authorized; no scraping tokens.

**Exit gate:** Compatible harness demonstrably obeys strict review/approval boundaries; otherwise disabled and documented. No universal subscription support claim.

**Agent prompts:** `prompts/claude/10.md` and `prompts/codex/10.md`.


## Stage 11 — Evaluation and hardening

**Dependencies:** 07, 08, 09, 10.

**Expected paths:** `workers/eval/, tests/security/, tests/benchmarks/, docs/EVALUATION.md`.

**Implementation:** Create reproducible held-out benchmark, labeled reviewer findings, adversarial tests and model comparison harness. Run single, sequential, parallel, escalation, shared context and local-only configurations with same budgets. Record actual results, hardware and limitations. Fix verified regressions using fix workflow, not by lowering gates.

**Verification:** Repeat seeded runs where supported; test crash/restart, migrations, log redaction, approval replay, UI event throughput, malformed tool output and all prior gates. Report quality/cost/p95 and coverage; mark skipped live providers.

**Exit gate:** Evidence-based model defaults; release security suite passes on supported platforms; no invented scores or unsupported security claim.

**Agent prompts:** `prompts/claude/11.md` and `prompts/codex/11.md`.


## Stage 12 — Packaging and release

**Dependencies:** 11.

**Expected paths:** `apps/vscode-extension/, scripts/, .github/workflows/, docs/INSTALL.md, docs/RECOVERY.md`.

**Implementation:** Package platform-specific VSIX with required native core and worker, pinned reproducible builds, hashes, license notices, CI, install/uninstall, data retention, migration/recovery and threat model docs. Test Linux first, Windows/macOS only with verified sandbox adapter; publish honest matrix for Remote/WSL. No automatic marketplace release.

**Verification:** Install on clean supported environment; activate, fake/local workflow, reviewer, rollback, restart, uninstall. Verify binary compatibility, VSIX content, dependency/license scan, no bundled secrets, unsupported platform fail-closed.

**Exit gate:** Release candidate artifact, checksums and actual CI evidence; human approves distribution. No claim of broad OS support without matching evidence.

**Agent prompts:** `prompts/claude/12.md` and `prompts/codex/12.md`.
