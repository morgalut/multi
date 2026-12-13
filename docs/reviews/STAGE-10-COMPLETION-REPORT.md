# Stage10 — External harness conformance candidate

Stage / task ID: 10 / version-pinned harness conformance and compatibility inspection.

Status: **proposed**. [ADR0019](../adr/0019-external-harness-conformance.md) and the human gate remain pending. **Real external harness execution and account sign-in are disabled.** The stage explicitly permits incompatible integrations to remain disabled; this candidate does not claim a working live Codex/ACP/Claude subscription connection.

Base commit / workspace: `stage04-mcp-host` at `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, plus the owner-accepted Stage09 continuation, in `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`. Owner “start next step and start build” accepted Stage09/ADR0018 after its concrete report. Source410 manifest4b7e59f311b5… / VSIXe429178cbac4… were verified before Stage10 edits. Sole agent `/root`; work resumed after the owner's interruption without new agents or process cleanup. Original root/prior changes preserved. No commit, merge, push or distribution.

## Summary and requirements covered

- Checked official Codex App Server/authentication, ACP security/modes/tool-call and Anthropic authentication/legal documentation. Offline `codex-cli0.175.0` schema generation provided version-specific evidence;8 selected schema hashes are retained in [reference metadata](../../fixtures/harnesses/codex-schema-reference.json). The generator emitted a harmless PATH-alias read-only warning and exited0. No live account login or provider request was made. Documentation and the generated stable schema differ; newer features are not assumed compatible.
- Implemented offline conformance primitives with no launcher: bounded UTF-8 JSONL codec, correlated/single-initialization RPC,8 pending requests, timeout/unknown outcome, no retry/fallback, explicit denial of command/file/permission/token requests, pinning of session/workspace/model/context/policy/thread/turn and exact full context text bytes before turn preparation. Public text/final items are reconciled; unknown/hidden actions, altered final text and unbound events fail. Terminal outcomes remain immutable after duplicate notifications. Reasoning bodies are not retained/emitted.
- Browser-login account-state preparation validates native HTTPS authorization authorities and matching login IDs. URLs remain ephemeral and absent from summaries. No imported API key/external token or automatic account adoption/fallback. Cancellation waits for matching evidence; disconnect stays unknown. A last-request token count is not per-turn usage: without a verified cumulative baseline, usage stays null. Subscription cost is unknown, not zero.
- Added protocol10 `harness.list` / `harness.inspect`, a native **External Harness Compatibility** command and durable activity notice. They return fixed disabled profiles with precise missing checks and the tested reference contract. They expose no enable/launch/login/exec operation. Extra authorization/config fields and server capability claims cannot enable execution. Inspection does not change model, session, scope or billing. Status replays after runtime restart. Older v1–v9 peers receive explicit compatibility summaries with unchanged event ID/sequence; v10 gets full metadata.
- Kept existing direct model providers, context assembler/cache, native approvals/reviewer/source-apply gates, model registry, provider egress/credential owner, SQLite writer and event stream. No new database migration, mandatory service or dependency; SQLite stays schema9. No Claude subscription login. Existing direct Anthropic API support is retained.

Only the read-only compatibility surface is wired into production. Injected-channel protocol and account classes are offline conformance primitives, not a hidden executable provider route. A future native containment/mediation bridge and separately authorized live account tests are required before enabling a harness. See [provider matrix](../PROVIDERS.md) and ADR0019.

## Changed paths and key decisions

[56 source paths](STAGE-10-CHANGED-PATHS.txt):20 new and36 modified against accepted Stage09. [430-file manifest](STAGE-10-SOURCE-MANIFEST.sha256) SHA256 `23bf3ad683d200b821ca38d0584eab10bc2079263942e84e7baf6023ee2d08e3`.

Contracts/harness and new metadata event/schema; runtime models/harnesses codec/account/transcript/RPC/compatibility/service; existing worker composition/versioned dispatch/projection; extension inspection controls, session pin, typed RPC/handshake, activity formatting/projection and timeline; authored fixtures; conformance/regression/process/editor tests. Latest-version assertions move to10 while actual legacy negotiated version tests stay intact. No Rust/config/lockfile change. Documentation outside the source manifest: STATUS, DEVELOPMENT, PROVIDERS, ADR0018 human acceptance/ADR0019/index, this report, changed-path inventory and compact verification/candidate evidence.

## Tests and actual evidence

Linux x64; Node22.22.1, pnpm12.26.0, TypeScript6.0.3, VS Code1.147.0 / Electron Node24.22.1, Rust1.100.1. Sequential checks; command tools use login=false. `P` = `/home/mor/.cache/node/corepack/pnpm/12.26.0/pnpm`. Host loopback/GUI/native access explicitly approved. No live credentials or external provider requests.

| Command | Actual result |
|---|---|
| `P -r --workspace-concurrency=1 run typecheck` |exit0; `/tmp/agentstudio-stage10-typecheck.log`|
| `node_modules/.bin/eslint .` |exit0/no diagnostics; `/tmp/agentstudio-stage10-lint.log`|
| `P -r --workspace-concurrency=1 run build`; `node packages/contracts/scripts/generate-schemas.mjs` |each exit0; build/schema logs under `/tmp/agentstudio-stage10-*`|
| `P -r --workspace-concurrency=1 run test` |exit0:233 contracts +615 runtime +235 extension =1083 passed;2 opt-in live skipped; `/tmp/agentstudio-stage10-unit.log`|
| `node apps/vscode-extension/scripts/build.mjs --e2e --native`, then extension `node out/e2e/run.js` |each exit0:11 sequential launches /61 tests passed; `/tmp/agentstudio-stage10-{build-native,e2e}.log`|
| From runtime: `AGENTSTUDIO_NATIVE_MCP=1 AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` |exit0:13 passed /1 opt-in live skipped; `/tmp/agentstudio-stage10-runtime-integration.log`|
| From extension: `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` |exit0:4 passed; `/tmp/agentstudio-stage10-extension-integration.log`|
| `P --filter agent-studio-vscode run package`; extension `node scripts/install-smoke.mjs`; Python source/ZIP/archive verification |each exit0;11 product files compared, native hashes/modes verified, disposable profile removed; `/tmp/agentstudio-stage10-{package,install}.log`|

Regressions first failed for an initialization write leaving its promise unsettled, duplicate terminal notification changing completed→failed, exact input-byte mismatch not being rejected and the pinned optional notification timestamp. Fixes passed targeted and full suites. Malformed/deep/oversized input, bounded queued nodes/strings before serialization, UTF-8 fragmentation, interleaved/duplicate replies, abort/timeout/disconnect, hidden actions, source/model/cwd/policy changes, account ID/authority/expiry, quota/model/rate errors, no billing fallback and old-protocol event replay were exercised. Real editor inspection/state preservation/restart replay passed. Its initial wording-specific test was corrected to assert the actual missing-capability reason shown to users, rather than changing the product to hide a failure.

## Security and permission boundaries checked

No real harness is launched. ACP explicitly delegates sandboxing to its host; capability/permission callbacks cannot prove containment. The installed Codex reference does not establish the required restricted-read/complete mediation/provider-only egress/credential bridge. Direct execution, broad network access or reusing another client's credentials would conflict with the repository's invariants; that affected path remains stopped under ADR0019. The current product has no parameter/config/server claim that can enable it.

Existing deterministic native sandbox/receipts, scratch-only writers, exact human original-apply approval, stale base verification, required tests/comments and independent reviewer gate remain unchanged and covered by the final original editor/native tests. New harness summaries contain only reference version/reason codes, not URLs, tokens, raw provider messages or private reasoning. Existing full required context and feedback are not pruned or reinterpreted as permissions. Complete UTF-8 input SHA256 is checked before a prepared turn; no silent truncation. One existing registry, policy/event pipeline and SQLite writer remain.

Codec/work bounds:256KiB frame,1MiB received chunk,256 frames/chunk,32 levels,8192 nodes and cumulative outbound strings/keys checked before serialization. RPC8 pending /30s timeout max. Transcript1024 events /2MiB wire,32 items,64KiB public text. These are deterministic payload/work limits, not process RSS guarantees. There is no newly active parser/client pool or external-agent process in production inspection.

## Skipped tests, blockers and risks

The verified native long-lived harness launch, scoped reads, complete tool/file/command mediation, credential isolation and provider-only egress bridge are **not implemented**. Live harness/account tests therefore remain unrun; no live account success or universal subscription support claim. This is a disabled-profile/conformance candidate, not safe executable harness support. Human acceptance/ADR0019 pending. Existing2 live unit tests and1 opt-in live process model test remain skipped. Other platforms, real provider token/cost accuracy, broad interoperability, performance/RSS and hidden behavior of an actual external binary are unverified. Offline fixtures cannot prove those properties.

Official integration sources: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Codex authentication](https://learn.chatgpt.com/docs/auth), [ACP security](https://agentclientprotocol.com/protocol/v1/security), [ACP tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls), [Anthropic conditions](https://code.claude.com/docs/en/legal-and-compliance), [Claude API authentication](https://platform.claude.com/docs/en/manage-claude/authentication). Documentation is reference evidence, not authorization to use credentials or weaken native boundaries.

## Diff and rollback / recovery

Separate sole-agent review pass inspected the full Stage09→10 source delta and new modules; it is not independent human security approval. Source freeze and native equality are checked before packaging. Restore the accepted Stage09 source/VSIX to roll back code. Preserve a closed pre-upgrade DB backup: although there is no migration, an older worker does not understand new harness event kinds. Retain the newer DB/evidence separately; do not delete or rewrite feedback/events to force a downgrade. New-server/old-client wire projection is supported; full old-worker/new-event-store downgrade is not. No original-root synchronization, account migration or credential import occurred.

## Candidate identity and gate checklist

- Source430 manifest SHA256 `23bf3ad683d200b821ca38d0584eab10bc2079263942e84e7baf6023ee2d08e3`.
- VSIX `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix` SHA256 `197ccb0a55745f964a0b47e072169b0ea7fd4bf0f2051d8fba37b7cb7409a9e9`.
- Matching local archive `/tmp/agentstudio-stage10-candidate-23bf3ad683d2.tar.gz` SHA256 `e13470689c1fd5f84fbbcc4647b28c539c060c4b06147925d5d03b5fd3a55da6`. Its430 source members, manifest and matching VSIX were checked; no private DB/profile/credentials are included. This is temporary recovery evidence, not a durable release backup.
- Source freeze has no drift. The38 Rust/config source files and native core/shim hashes match accepted Stage09/08. Rust default/security suites are reused from that accepted candidate, not claimed as fresh; the deliberate OOM security test was not rerun. Actual native broker integration is freshly exercised by process/editor tests.
- [Compact verification evidence](evidence/STAGE-10-VERIFICATION.txt), [candidate record](evidence/STAGE-10-CANDIDATE.json), [full changed-source inventory](STAGE-10-CHANGED-PATHS.txt). Raw command logs remain under `/tmp`.

| Criterion | Observed gate result |
|---|---|
| Accepted dependencies and exact Stage09 identity |pass: owner acceptance and hashes reverified|
| Current official references / pinned protocol evidence |pass: documented sources and offline0.175.0 schema hashes|
| Bounded protocol, pinning, refusal, cancellation, usage/account conformance |pass within authored/tested subset; no live interoperability claim|
| Missing containment never enables execution/account access |pass: fixed disabled profiles, no production route or enable parameter; unsupported start refused by built worker|
| Context/session/user feedback and original approval/reviewer boundaries preserved |pass: existing context/native/editor regressions and exact context-byte pin; no new source/apply path|
| Status clear in native UI, durable log and restart replay |pass: real editor + controller/versioned replay tests|
| Versioned v10 methods with v1–v9 compatibility |pass: method gate and projection/replay matrix|
| Build/package/install/source/native/archive integrity |pass: final checks exit0 and exact hashes/modes|
| Safe real external harness execution and live account sign-in |not run / unavailable: missing native isolation/mediation bridge; production disabled|
| Human Stage10 / ADR0019 gate |not run: pending owner review; no self-approval|

Next stage (do not start without approval): **Stage11 — Evaluation/hardening**, after human acceptance of this concrete disabled-profile/conformance Stage10 candidate and ADR0019. No Stage11 development or live harness enablement has started.
