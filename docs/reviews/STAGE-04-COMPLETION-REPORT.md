# Stage 04 completion candidate

Stage / task ID: **04 / MCP host — finish missing paths**

Status: **proposed**, implementation/verification complete for the declared Linux profile; human gate/ADR 0013 review pending. Stages 05–12 remain not started.

Base commit / workspace: `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, branch `stage04-mcp-host`, `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`, including the pre-existing uncommitted Stage 04 continuation. Main remains a separate older working copy. Agent: Codex; no subagents, commits, merges or pushes.

## Summary and requirements covered

The user's instruction was “build what need for finish”. Completed the missing native STDIO launch/relay, explicit SDK OAuth lifecycle and VS Code MCP manager/approval integration on top of the existing HTTP host, policy gateway and direct-model tool loop. Reused the native receipt engine, workspace broker, journal, sandbox, shared egress transport and single SQLite writer. No second registry/policy engine/event pipeline was introduced.

- **Native STDIO:** exact launch digest, always-manual single-use launch receipt, journal append before dispatch, bounded bidirectional relay and SDK JSON-RPC framing; tree cancellation and read-only workspace access. Exact regular-file mounts are opened without symlink traversal and bound read-only under `/tools`. Original source, broker evidence paths, protected pseudo-filesystems and arbitrary directory mounts are refused. Secret environment values are passed through an anonymous Bubblewrap profile descriptor, not process argv or journal bodies.
- **OAuth:** pinned SDK public-client authorization-code/PKCE, random one-time callback state, issuer validation, five-minute expiry, explicit refresh and cancellation; bounded egress and configured authorization hosts with no redirects. Browser handoff uses a VS Code URI callback. Authentication never installs an automatic tool-call replay handler. Access/refresh/client-registration material is scoped to MCP SecretStorage and in-memory worker copies.
- **Extension:** protocol-v4 negotiation with older-version compatibility; native MCP tree showing tools/resources/prompts; add/configure/import/enable/connect/disconnect/remove/classify/credential/sign-in/refresh commands; exact-request live approval with stale-scope checks. Historical replay does not reopen approvals. Endpoint changes cannot inherit stored credentials. Model keys are never a fallback.
- **Integration:** a deterministic local mock model runs through real extension commands, native approval, HTTP MCP dispatch, result continuation, denial and PLAN restrictions. A separate real-broker STDIO test launches the disposable Rust MCP fixture, discovers tools and executes an approved call. Neither path writes original source.

## Candidate identity

- Linux x64 VSIX: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`, 11 packaged entries, approximately 1.96 MB.
- VSIX SHA-256: `18bd5485279363b3535cd075e235f8b3bd599ac0767e7ab5a82d764316eb857b`.
- Native core SHA-256: `0212b19f9f6b0189eae4eddd39b8e2e953fbe2a10376f67f790c0086e252abb6`.
- Native shim SHA-256: `c97db6f8cd72009a739346a010552e2b7276538aed4a069298f5399bb2aad481`.
- [220-file source manifest](STAGE-04-SOURCE-MANIFEST.sha256), SHA-256 `9b8bbd9f19e3c08f4e32880ec29f43a17e32d19aa6374692bb78dab9c05dbcb0`. It covers tracked/untracked product sources, tests, protocol fixtures, scripts and root build/lock/instruction files; ignored generated artifacts and this report are excluded. `sha256sum -c docs/reviews/STAGE-04-SOURCE-MANIFEST.sha256` exited 0.
- Environment: Linux `7.0.0-44-generic`, x86_64; Node `22.22.1`; Cargo `1.100.1`; desktop VS Code `1.147.0` / Electron Node `24.22.1`.

## Tests: exact commands and observed results

Commands are relative to the development root unless another directory is stated. Process/socket/GUI/namespace checks ran outside the managed sandbox only with explicit tool approval. No sandbox restriction was bypassed.

| Command | Observed result |
| --- | --- |
| `../../node_modules/.bin/vitest run` — `packages/contracts` | exit 0, 197 passed |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` — `packages/runtime` | final exit 0, 406 passed / 2 opt-in live tests skipped |
| `../../node_modules/.bin/vitest run --config vitest.config.mts` — `apps/vscode-extension` | exit 0, 164 passed |
| `AGENTSTUDIO_NATIVE_MCP=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts` — `packages/runtime` | exit 0, 10 passed / 1 opt-in real-model HTTP MCP test skipped |
| `AGENTSTUDIO_NATIVE_MCP=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts test/integration/mcp-stdio-native.test.ts` — `packages/runtime` | final exit 0, 1 real native STDIO integration passed after final parser correction |
| `../../node_modules/.bin/vitest run --config vitest.integration.config.mts` — extension | exit 0, 4 bundled-worker process tests passed |
| `cargo test --workspace --locked --offline` | approved host run exit 0, 65 passed / 14 ignored; zero-test binary/doc targets are not evidence |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --include-ignored` | final exit 0, 12 passed, including actual command/MCP broker and journal-corruption tests |
| `cargo test -p agentstudio-native-core --test sandbox_security --locked --offline -- --ignored` | exit 0, 12 passed (11 scenario tests plus 1 child helper); includes new bidirectional/read-only/cancellation regression |
| `cargo build --workspace --examples --bins --locked --offline` | exit 0; builds disposable MCP fixture and native test binaries |
| `cargo fmt --all -- --check` | final exit 0 |
| `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` | final exit 0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json` and `node packages/contracts/scripts/generate-schemas.mjs` | exit 0; generated schemas match contracts |
| `node_modules/.bin/tsc -p packages/runtime/tsconfig.build.json` | final exit 0 |
| `node_modules/.bin/tsc -p packages/runtime/tsconfig.json` | exit 0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json --noEmit` and `node_modules/.bin/tsc -p packages/contracts/test/tsconfig.json` | final exit 0 for each |
| `node_modules/.bin/tsc -p apps/vscode-extension/tsconfig.json`, `... -p apps/vscode-extension/src/webview/client/tsconfig.json`, `... -p apps/vscode-extension/test/tsconfig.json` | final exit 0 for each |
| `node_modules/.bin/eslint .` | final exit 0 |
| `node apps/vscode-extension/scripts/build.mjs --e2e --native` | final exit 0; bundled worker/extension/webview and hashed native artifacts |
| `node out/e2e/run.js > /tmp/agentstudio-stage04-e2e-final.log 2>&1` — extension | final exit 0; five live VS Code launches, 9 + 1 + 7 + 8 + 5 = 30 passed; [actual extracted runner lines](evidence/stage04-e2e-final-2026-12-09.txt) |
| `./node_modules/.bin/vsce package --target linux-x64 --no-dependencies --allow-missing-repository --out agent-studio-vscode-linux-x64.vsix` — extension | final exit 0; 11 entries, final SHA-256 above |
| `node scripts/install-smoke.mjs` — extension | final exit 0; installed into a new disposable profile, extension listing correct, core/shim hashes match installed manifest and permissions are 0700; disposable profile removed |
| `git diff --check` | exit 0 |

The final TypeScript unit total is **767 passed**, with two declared opt-in live skips. Unit OAuth coverage uses the actual pinned SDK with mocked metadata/registration/token responses, including PKCE/resource binding, one-time state, issuer mix-up refusal, explicit refresh, cancellation and egress/redirect refusal. No real OAuth account or cloud key was used.

### Observed failures and corrections

- Initial new protocol/controls/OAuth tests failed because the corresponding implementation did not exist; launch authorization tests initially failed to compile for missing methods. These were implemented without removing their behavioral assertions.
- Managed-sandbox native/socket tests were refused or timed out; the broad runtime attempt used `timeout 45` and exited 124 on a socket-dependent test. Approved host reruns passed. These sandbox attempts are not counted as passes.
- The first anonymous Bubblewrap profile attempt omitted a command outside `--args`, so the real profile probe printed usage and failed. Corrected the argument transport; real profile, cancellation and previous sandbox regressions passed.
- Generated-schema drift tests initially failed after additive native/OAuth contracts. Regenerated from the contracts; the frozen older protocol schemas did not change.
- The initial E2E mock used an OpenAI-compatible listing, which does not establish tool capability; the runtime correctly withheld tools. Replaced only that fixture with a tool-capable Ollama-format mock; no production capability check was weakened.
- Live E2E then reproduced a newly added `active`-only status check that incorrectly hid tools and approval prompts while sessions were `running`. Added failing runtime/UI regressions and corrected scope matching to allow open running sessions while retaining workspace/session/mode/policy bindings and closed-session refusal.
- A broker test's fixed leaked-descriptor target could overwrite its own protocol socket under parallel allocation. It produced a broken pipe. The test now reserves a distinct descriptor before spawn and retains its `/proc` CLOEXEC assertion. The final include-ignored process suite passed 12/12.
- Review reproduced a STDIO parser false rejection when one chunk ended a valid large frame and began another. Added a failing regression; now limits apply per frame with bounded buffering. Targeted tests, full runtime, actual native integration and the final GUI candidate passed after the fix.
- Two setup commands used incorrect relative paths (including an absent contracts build config), and the first VSIX command selected a nonexistent root-level `vsce`. Corrected the working-directory/config/executable paths; no success is inferred from those failed commands. The final commands are listed above.

## Security and permission boundaries checked

- One authoritative Rust receipt/policy engine and one native evidence owner. Launch and tool dispatch require exact matching scope/digest; replay and expired/stale approval are refused. Permission is returned only after durable journal append.
- Model/server text, annotations, schemas and results cannot grant permission. Unknown/mutating tools stay blocked in PLAN/REVIEWER, including Auto. Manual tool calls prompt only from fresh live events.
- Local server runtime uses the existing verified namespaces/seccomp/limits, denies network, removes inherited host environment/descriptors and exposes a read-only snapshot or an empty read-only `/work`. File mounts are exact and fail closed on unsupported paths/permissions/symlinks. Original-source apply remains absent until Stage 05.
- Scoped MCP credentials have a distinct physical SecretStorage namespace and transport binding; provider credentials are not consulted. Credential rotation/disconnect invalidates classification/approval scope. Tokens and protocol payloads do not enter the native journal or ordinary RPC diagnostics.
- Missing responses remain unknown and are not retried. Auth refresh is separate from tool dispatch. Native EOF and explicit close cancel local server trees before lease disposal.
- Changed product paths and the complete diff were reviewed in a separate pass after implementation; no independent-agent security approval is claimed. `git diff --check`, the source manifest and package digests make the uncommitted candidate reviewable.

## Skipped tests / blockers / unresolved risks

- **Human Stage 04 gate and proposed ADR 0013 acceptance are pending.** This report does not self-approve a production security gate or authorize Stage 05.
- Real account OAuth login, browser/callback integration against an external issuer, cloud model providers, non-Linux/Remote/WSL execution and other VS Code distributions were not tested. GUI E2E uses test-only scripted answers through production flows; human modal clicks were not exercised.
- OAuth compatibility is restricted to public clients with supported dynamic registration, Bearer tokens, explicit approved hosts and `vscode`/`vscode-insiders` callbacks. Other mechanisms fail closed. No universal server-compatibility claim is made.
- Local mounts support regular files, not interpreter directories. Five-minute lifetime, 1 MiB total output, 32 KiB native queues, 64 KiB STDIO frames and eight channels are deliberate initial limits. Unsupported runtime dependencies are not auto-exposed.
- Fresh packaged installation/hash verification and development-host activation/E2E were tested separately; the installed VSIX was not independently driven through every GUI scenario.
- Same-account host journal rollback remains outside the accepted ADR 0011 product boundary; this is not a tamper-proof host journal. Aggregate cgroup limits remain host-dependent and disclosed as in Stage 02.
- The earlier live Ollama/repository-data test is retained in the historical continuation report; it was not rerun in this final pass. Its old result is not presented as fresh evidence. Stage 01 proposed durable-retry/legacy-recovery ADRs remain open as recorded.

## Diff and rollback / recovery notes

All product work remains uncommitted in the existing development worktree. Preserve that worktree and the older main checkout. The list below includes the full Stage 04 working-copy patch, including earlier continuation work, not solely this turn. Do not use blanket reset/clean or revert all listed files to discard this turn; that would erase prior work. Review/save the complete current diff and selectively reverse the final continuation if rollback is required. Ignored VSIX/native/dist artifacts are reproducible from the manifest source.

Migration 4 is additive under the existing SQLite owner. Do not run an older binary against an upgraded database; use a prior backup/disposable profile. Do not remove durable evidence to recover from a failure. No production data migration was executed by these tests; their databases/workspaces were disposable.

## Gate checklist

| Criterion | Result |
| --- | --- |
| Pinned SDK and brokered HTTP/STDIO; no unrestricted SDK process spawn | pass |
| Fake-model authorized tool invocation through shared gateway | pass — live extension E2E |
| Local server launch approval, private relay, cancellation and original preservation | pass — real Linux broker/SDK integration and sandbox tests |
| Unknown/mutating tools refused in read-only modes; hints cannot authorize | pass — native/runtime tests and PLAN GUI flow |
| Schema/input validation, schema-drift invalidation, expiry/replay and unknown-outcome handling | pass — declared conformance suites |
| Credential isolation/redaction, explicit OAuth lifecycle and no auth-triggered tool replay | pass — mocked OAuth/transport tests and extension secret/approval tests |
| Import preview does not execute/configure implicitly | pass |
| Build, lint, typechecks, native checks and packaged install | pass |
| Live extension end-to-end flows | pass — 30 tests, final candidate |
| External-account OAuth and unsupported-platform coverage | not run; no support claim |
| Human security gate / ADR 0013 acceptance | not run / pending |

Next stage (do not start without approval): **05 — Patch reviewer and application**, after human acceptance of this exact Stage 04 candidate and ADR 0013.

## Changed paths and key decisions

The following list is the complete modified/untracked file inventory for the current development change set, excluding ignored generated artifacts. Existing historical handoff/evidence files are preserved.

- `apps/vscode-extension/package.json`
- `apps/vscode-extension/src/extension.ts`
- `apps/vscode-extension/src/handshake.ts`
- `apps/vscode-extension/src/mcp-controls.ts`
- `apps/vscode-extension/src/mcp-tree.ts`
- `apps/vscode-extension/src/rpc-client.ts`
- `apps/vscode-extension/src/studio.ts`
- `apps/vscode-extension/test/e2e/run.ts`
- `apps/vscode-extension/test/e2e/suite/index.ts`
- `apps/vscode-extension/test/e2e/suite/phase1.ts`
- `apps/vscode-extension/test/e2e/suite/phase4.ts`
- `apps/vscode-extension/test/e2e/suite/phase5.ts`
- `apps/vscode-extension/test/integration/worker-bundle.test.ts`
- `apps/vscode-extension/test/unit/handshake.test.ts`
- `apps/vscode-extension/test/unit/mcp-controls.test.ts`
- `apps/vscode-extension/test/unit/mcp-rpc.test.ts`
- `crates/native-core/examples/mcp_fixture.rs`
- `crates/native-core/src/authorization.rs`
- `crates/native-core/src/authorization/mcp.rs`
- `crates/native-core/src/authorization/mcp_launch.rs`
- `crates/native-core/src/safety_server.rs`
- `crates/native-core/src/safety_server/mcp.rs`
- `crates/native-core/src/safety_server/mcp_stdio.rs`
- `crates/native-core/src/sandbox.rs`
- `crates/native-core/src/sandbox/mcp.rs`
- `crates/native-core/tests/core_process.rs`
- `crates/native-core/tests/mcp_authorization_security.rs`
- `crates/native-core/tests/mcp_launch_security.rs`
- `crates/native-core/tests/sandbox_security.rs`
- `docs/DEVELOPMENT.md`
- `docs/STATUS.md`
- `docs/adr/0013-mcp-host.md`
- `docs/reviews/CLAUDE-EXECUTION-HANDOFF-2026-12-09.md`
- `docs/reviews/STAGE-04-CODEX-CONTINUATION.md`
- `docs/reviews/STAGE-04-COMPLETION-REPORT.md`
- `docs/reviews/STAGE-04-SOURCE-MANIFEST.sha256`
- `docs/reviews/evidence/stage04-e2e-final-2026-12-09.txt`
- `docs/reviews/evidence/stage04-live-mcp-2026-12-09.json`
- `packages/contracts/scripts/generate-schemas.mjs`
- `packages/contracts/src/mcp.ts`
- `packages/contracts/test/generated-schemas.test.ts`
- `packages/contracts/test/mcp.test.ts`
- `packages/runtime/src/adapters/native-mcp-launch.ts`
- `packages/runtime/src/adapters/native-mcp.ts`
- `packages/runtime/src/adapters/native-safety.ts`
- `packages/runtime/src/application/model-tool-loop.ts`
- `packages/runtime/src/application/runtime-service.ts`
- `packages/runtime/src/mcp/config.ts`
- `packages/runtime/src/mcp/credentials.ts`
- `packages/runtime/src/mcp/host.ts`
- `packages/runtime/src/mcp/http.ts`
- `packages/runtime/src/mcp/oauth.ts`
- `packages/runtime/src/mcp/ports.ts`
- `packages/runtime/src/mcp/schema.ts`
- `packages/runtime/src/mcp/sdk-peer.ts`
- `packages/runtime/src/mcp/stdio.ts`
- `packages/runtime/src/mcp/tool-gateway.ts`
- `packages/runtime/src/models/adapters/anthropic.ts`
- `packages/runtime/src/models/adapters/gemini.ts`
- `packages/runtime/src/models/adapters/ollama.ts`
- `packages/runtime/src/models/adapters/openai-compatible.ts`
- `packages/runtime/src/models/gateway.ts`
- `packages/runtime/src/models/tool-messages.ts`
- `packages/runtime/src/models/types.ts`
- `packages/runtime/src/persistence/mcp.ts`
- `packages/runtime/src/persistence/migrations.ts`
- `packages/runtime/src/persistence/sqlite.ts`
- `packages/runtime/src/ports/index.ts`
- `packages/runtime/src/worker/main.ts`
- `packages/runtime/src/worker/protocol-server.ts`
- `packages/runtime/src/workflow/safety-service.ts`
- `packages/runtime/test/architecture.test.ts`
- `packages/runtime/test/integration/mcp-live.test.ts`
- `packages/runtime/test/integration/mcp-stdio-native.test.ts`
- `packages/runtime/test/live/live-tools.test.ts`
- `packages/runtime/test/mcp-config.test.ts`
- `packages/runtime/test/mcp-credentials.test.ts`
- `packages/runtime/test/mcp-host.test.ts`
- `packages/runtime/test/mcp-http.test.ts`
- `packages/runtime/test/mcp-oauth.test.ts`
- `packages/runtime/test/mcp-peer.test.ts`
- `packages/runtime/test/mcp-persistence.test.ts`
- `packages/runtime/test/mcp-schema.test.ts`
- `packages/runtime/test/mcp-stdio.test.ts`
- `packages/runtime/test/mcp-tool-gateway.test.ts`
- `packages/runtime/test/model-tool-loop.test.ts`
- `packages/runtime/test/models-gateway.test.ts`
- `packages/runtime/test/models-worker.test.ts`
- `packages/runtime/test/models/adapters-tools.test.ts`
- `packages/runtime/test/models/gemini-replay.test.ts`
- `packages/runtime/test/native-mcp.test.ts`
- `packages/runtime/test/safety-service.test.ts`
- `packages/runtime/test/worker.test.ts`
- `protocols/schemas/mcp-native-methods.schema.json`
- `protocols/schemas/mcp-v4-methods.schema.json`
