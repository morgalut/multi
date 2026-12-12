# Stage09 — Context and performance candidate

Stage / task ID: 09 / scoped context, shared immutable reads and visible context decisions.

Status: **proposed**. Human acceptance of Stage09 and [ADR0018](../adr/0018-scoped-context.md) is pending. Stage10 has not started.

Base commit / workspace: `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, with the accepted uncommitted Stage08 continuation, in `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`. Accepted Stage08 source manifest3250bd6b9716… and VSIXcc24dd923d74… were verified before Stage09. The older original working directory and existing work were preserved. Sole implementation/review agent `/root`; no subagents or client-process cleanup. No commit, merge, push or distribution.

## Summary and requirements covered

- Real SQLite FTS5 and syntactic TypeScript/JavaScript symbol retrieval over explicitly selected local files. Immutable evidence binds exact source bytes/ranges, session/workspace/scope, mode/permission policy/version, selected model configuration/capabilities and native base identity. Query syntax is normalized/quoted and bound; deterministic ranking does not use global cross-scope statistics. Parser6.0.3 is a pinned direct runtime dependency, with a versioned engine identity and existing packaged license notices. No new mandatory service or account.
- Deterministic whole-item packing: declared required instructions/plan/feedback/test items and required whole files fit intact or fail. Optional evidence has stable ranking and explicit duplicate/overlap/budget omission reasons. UTF-8 byte accounting is a conservative token estimate, with explicit system/output reserves and advertised model context checks. It is not actual provider token usage.
- One bounded shared read cache in the existing runtime composition root: verified immutable source values, session/workspace/model/policy/base/scope keys, LRU, singleflight, follower cancellation, generation invalidation and an in-flight quota retained until producers settle. Fresh native workspace checks remain mandatory. Code/orchestration consume it; parent patch bytes and reviewer selection capture keep their original behavior. No source editing or provider action comes from the context engine.
- Explicit local-retention consent and a read-only **Preview Context** document show snapshots, exact excerpts and every decision. **Clear Context Read Cache** only clears that session's memory cache. Capture history is16 snapshots/session; explicit scoped source is durable in existing project storage. Preview documents are bounded to two provider entries.
- User-facing activity notices and the workflow timeline distinguish capture/reuse, optional retrieval previews, required overflow/stale refusals, actual request preflight and model outcomes. Per-consumer cache counts avoid attributing other work to a capture. Actual PLAN/CODE/orchestrator/model-review calls record complete-message fingerprints, retained components, exact file citations, model capacity/output reserve and the same inference trace as usage/results. New summary events omit source/query/feedback bodies. Native-null source drift now produces a clear stale-context refusal instead of TypeError/INTERNAL.
- Protocol9 and migration9 are additive. Old methods remain gated as before. Context-only events are projected to explicit compatibility `log` summaries for negotiated v1–v8 in live notification and replay; ID/trace/sequence are preserved and durable evidence stays unchanged. V9 receives complete metadata. No replay gap or silent event deletion.

## Changed paths and key decisions

The complete source delta is [73 paths](STAGE-09-CHANGED-PATHS.txt), including26 new files, against the verified Stage08 manifest. The [410-file source manifest](STAGE-09-SOURCE-MANIFEST.sha256) SHA256 is `4b7e59f311b5366f570fea79ce7583a68a385206f667f702dd0bfe04cc4d136d`.

Changes span contracts/context schemas/events; runtime context engine/cache/service/dispatch, existing SQLite ports/migration, worker routing, existing code/orchestrator/application composition; extension context preview/metadata formatting, transcript projection, native activity presentation and timeline; authored fixtures; regression/conformance/process/editor tests; direct parser dependency/lockfile. No Rust source change. Documentation outside the source manifest: STATUS, DEVELOPMENT, ADR index/0018, this report, command-runner diagnosis, changed-path inventory and compact retained evidence.

The cache optimizes redundant reads while preserving required writer prompt composition. Retrieval packing is available through the scoped API/local preview; it does **not** automatically prune production edit/feedback packets. The authored relevance benchmark does not justify such a quality-sensitive change, dense retrieval, Python or a new service. This retains the simpler full-required-context baseline for actual edits.

## Measurement

Identical application fixture with8 files, one writer/distinct judge, capture plus3 assessments, no inference:

| Measure | Baseline | Cached |
|---|---:|---:|
| Native source reads |32|8|
| Fresh workspace validations |4|4|
| Captured source bytes per capture |8425|8425|
| Captured file digest |2a0603670b82…|2a0603670b82…|

Redundant source calls decrease75%; this is a call-count/byte-identity measurement with a native mock, not an invented native speed/RSS gain.

Actual SQLite retrieval, same fixed budgets and mandatory instruction; expected labels remain outside retrieval input:

| Split | Tasks | Expected-path recall | Selected-path precision | Whole-file baseline bytes | Packed payload bytes |
|---|---:|---:|---:|---:|---:|
| Calibration |3|1.0|1.0|36527|5067|
| Held-out authored |4|1.0|1.0|48695|6739|

Held-out serialized payload reduction is86.16%. This measures authored path relevance, not model-answer quality, real task completion, provider token/cost savings, representative language coverage or production latency/RSS. Single-run elapsed observations are retained without percentile/speed claims. Evidence: [baseline](evidence/STAGE-09-BASELINE.json), [cached](evidence/STAGE-09-CACHED.json), [retrieval](evidence/STAGE-09-RETRIEVAL.json); fixture limitations in [README](../../fixtures/context/README.md).

## Tests: actual commands and evidence

Commands run sequentially on Linux x64, Node22.22.1, pnpm12.26.0, TypeScript6.0.3, installed VS Code1.147.0 / Electron Node24.22.1, Rust1.100.1. Command-tool login initialization disabled. `P` below is `/home/mor/.cache/node/corepack/pnpm/12.26.0/pnpm`. Host loopback/GUI/native access was explicitly approved where required; no sandbox bypass or live cloud credentials.

| Command | Observed result / evidence |
|---|---|
| `P -r --workspace-concurrency=1 run typecheck` |exit0; `/tmp/agentstudio-stage09-typecheck.log`|
| `node_modules/.bin/eslint .` |exit0, no diagnostics; `/tmp/agentstudio-stage09-lint.log`|
| `P -r --workspace-concurrency=1 run build` |exit0; `/tmp/agentstudio-stage09-build-all.log`|
| `node packages/contracts/scripts/generate-schemas.mjs` |exit0; generated schema drift covered by contracts suite|
| `P -r --workspace-concurrency=1 run test` (host loopback) |exit0:231 contracts +589 runtime +233 extension =1053 passed;2 opt-in live skipped; `/tmp/agentstudio-stage09-unit-host.log`|
| From `packages/runtime`: `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` |exit0:12 passed /1 opt-in live skipped; `/tmp/agentstudio-stage09-runtime-integration.log`|
| From `apps/vscode-extension`: `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` |exit0:4 passed; `/tmp/agentstudio-stage09-extension-integration.log`|
| `node apps/vscode-extension/scripts/build.mjs --e2e --native`, then from the extension `node out/e2e/run.js` |both exit0:10 sequential launches /58 tests passed, including4 context tests; `/tmp/agentstudio-stage09-{build,e2e}.log`|
| `P --filter agent-studio-vscode run package`; from extension `node scripts/install-smoke.mjs`; Python ZIP/source/archive verification |each exit0:13 ZIP entries /11 product files compared; native hashes and0700 modes verified; disposable install profile removed; `/tmp/agentstudio-stage09-{package,install}.log`|

Tests first exposed32 source reads instead of8; altered immutable-evidence resave being accepted; context notices lost by display projection; unknown v9 events reaching older peers; and null native workspace becoming TypeError/INTERNAL. Each received a targeted regression. Real editor testing also exposed stale latest-version/command-count fixtures; these were updated while preserving older negotiated protocol tests. The original sandboxed full unit attempt stalled in a loopback redaction test and was stopped through its own command session (exit130); approved host reruns passed. An incompatible-version fixture was corrected from newly supported9 to999. No tests were weakened to permit unapproved source writes or hidden context loss.

## Security and permission boundaries checked

Same native sandbox/receipts/apply journal, SQLite writer, model registry/gateway/egress owner, event stream and approval policy. PLAN/REVIEWER stay read-only; CODE/ORCHESTRATOR propose scratch only; original application still requires exact human approval, verified base, required tests/comments and the standalone reviewer gate. Context strings/ranks/required labels never grant permissions. No model tools or inference from preview; no automatic source cleanup, original edits, subscription auth, cloud fallback or credentials in context evidence. Cross-session/scope queries and stale model/policy/base items fail closed. Full source/citation hashes are checked before reuse. Native lease and pending reads settle before shutdown. Read payload/entry/pending/history/transport quotas are explicit; no hard RSS claim.

## Skips, blockers and unresolved risks

Human gate and ADR0018 acceptance pending. Two unit/live model tests and the opt-in live process model test are deliberately skipped; no cloud/credential/account integration was requested for this stage. Only the supported Linux x64 native profile is verified. Broader held-out projects, semantic retrieval, live model quality, embedding/vector ablations, actual billed-token savings, latency percentiles and RSS gains remain unmeasured. Required context is never dropped to manufacture gains. Per-snapshot deletion is deferred: cache clear does not erase durable source; the capture dialog/guide describe local retention and existing project-data deletion. Source/context work remains bounded; static parser/process overhead is outside the payload quota.

## Diff and rollback / recovery

Separate sole-agent review pass checked the complete Stage08→09 source delta and new modules against stage contracts/threats; this is not independent human security approval. Existing source and uncommitted prior stages were preserved. Before installing/migrating real user data, back up the closed runtime database; older workers must not open schema9. Roll back with the accepted Stage08 source/VSIX archive and matching pre-upgrade closed DB, preserving feedback/evidence. Do not downgrade live tables or synchronize the original root through unsafe tools. Clearing cache requires no DB rollback. Candidate identities and final gate checklist follow after packaging verification.

Preview retention distinction: complete pack/query/required draft bodies are held by the read-only preview, not added to the durable comment/plan repositories. Source snapshots and decision fingerprints/metadata persist. A caller-supplied `feedback` label is not a saved user review comment; use the existing comment/plan flow for durable feedback. Existing production writer feedback remains persisted and required. No historical full-preview reconstruction claim is made from fingerprints alone.

## Candidate identity and gate checklist

- Source:410 files; SHA256 `4b7e59f311b5366f570fea79ce7583a68a385206f667f702dd0bfe04cc4d136d`.
- VSIX: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`; SHA256 `e429178cbac4b68d309f32094dc94d354c9dc0d4aae429b0767701a15976335c`.
- Matching local archive: `/tmp/agentstudio-stage09-candidate-4b7e59f311b5.tar.gz`; SHA256 `0fa0c6c2076ba7082b4fc3aa94a1bcd68780f0fa57a218b1dd1059e982b395e5`. Its410 source members, manifest and VSIX were checked against the frozen candidate. It contains no private runtime DB, credentials or VS Code profile. This temporary archive is not a durable release backup.
- The source freeze remained unchanged through tests/build/package/install. Native core `549177c973f5e38e55ba4fcce205efc6a740fff4ef174753ec886ea4015d97bf`, shim `98f9cb07abcea1f7b32f7055f17932d6fb72818b88e3e71410e052e0f6fda1b7`;38 Rust source/config paths match accepted Stage08. Existing Rust default/security results are reused from that accepted candidate, not reported as fresh runs. The intentional sandbox OOM test was not rerun.
- Compact [verification evidence](evidence/STAGE-09-VERIFICATION.txt) and [candidate record](evidence/STAGE-09-CANDIDATE.json) retain exact counts/identities. Raw final command logs remain under `/tmp`.

| Criterion | Automated observation |
|---|---|
| Accepted Stage08 dependency |pass: direct human acceptance recorded in STATUS|
| Reduction in redundant work while retaining original required bytes/checks |pass:32→8 reads,4 unchanged native freshness checks, identical file digest|
| Scoped immutable retrieval, deterministic packing, mandatory overflow and stale exclusion |pass: unit/real SQLite/process/editor conformance|
| Cross-scope/model/policy/version isolation, concurrent misses, eviction and cancellation |pass: targeted regressions and final suites|
| Context decisions visible live/replayed; prepared distinct from completed; no silent required loss |pass: controller regression, dispatch trace tests and real editor flow|
| Existing exact source-apply/reviewer/manual boundaries |pass: preserved architecture and final native/editor regressions|
| No new mandatory service |pass: existing SQLite and pinned TypeScript parser only|
| Candidate package/install/source/archive integrity |pass: final commands exit0,11 product file comparisons, matching hashes/modes|
| Representative model quality, live providers, billed-token/RSS/speed gains |not run; deliberately unclaimed; production writer prompts retain full required context|
| Human production-security gate / ADR0018 acceptance |not run: pending owner review; no self-approval|

Next stage (do not start without approval): **Stage10 — External harness/account integration**, only after human acceptance of this concrete Stage09 candidate/ADR0018 under AGENTS.md. No provider/account integration or distribution has started.
