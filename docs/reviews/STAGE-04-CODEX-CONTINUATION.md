# Stage 04 development continuation

Historical snapshot. Superseded by [the completion candidate report](STAGE-04-COMPLETION-REPORT.md); the remaining-work list below describes the earlier snapshot, not the current candidate.

Stage / task ID: 04 / MCP host continuation from Claude
Status: proposed; implementation in progress, stage gate not yet complete
Base commit / workspace: `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, `stage04-mcp-host`, `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`.
Agent: Codex; exact serving-model identifier is not exposed by this session. No subagents, new commits, merges or pushes.

## Authority and scope

The current owner confirmed Stages 02/03 and authorized continuing through the remaining work. The owner subsequently requested real-data testing and to ask if a key is needed. Local Ollama is available and supports tools, so no provider API key was created, read, supplied or used for these live tests. The temporary pause was followed by explicit instructions to continue. No new production security gate has been self-approved and no later stage has started.

## Implemented so far

- Added MCP policy/schema state to the existing Rust `Authorization` engine, reusing its receipt records for commands and tools. An untrusted read-only hint cannot set policy; read-only modes reject unknown/mutating tools; stale scope, expiry, replay and A→B→A schema changes fail closed. Automatic reads also consume unique action identities.
- Added private MCP broker endpoints. Dispatch permission leaves the broker only after the existing evidence journal durably records it. Only one outcome can be recorded for the exact dispatched request. Outcomes remain recordable after disconnect/expiry; tokens/argument/result bodies never enter native journal rows.
- Added the trusted TS dispatch adapter and additive native schemas, with a shared TS/Rust canonical-request digest test. The native adapter never grants policy itself or retries uncertain mutations.
- Integrated the pinned official SDK client with bounded transports/discovery. Server-initiated requests are refused before handlers. SDK interactive fulfilment, schema-mismatch replay, auth replay, scope escalation and reconnection are disabled. HTTP reuses the shared egress implementation and refuses all redirects in the initial profile.
- Added bounded JSON Schema validation before the SDK's bundled AJV compiler. Unsupported refs/regexes/formats/composition/unknown constraints disable a tool instead of disappearing. See proposed ADR 0013 for the exact compatibility profile.
- Added the single runtime tool gateway: exact approval, whole-request binding, cancellation, schema invalidation, bounded redacted results, unknown outcomes and permission-scoped read cache. A connection retains its broker lease until active calls finish recording outcomes.
- Added configuration/import validation and an MCP-only credential namespace. Imports are disabled previews with inline credentials/interpolation/loader settings omitted; they never connect or launch. Credentials are not shared across server identities, and provider credentials are never a fallback.
- Added migration 4 and MCP repositories under the existing SQLite transaction owner. Policy inputs are bound to schema/config/auth/snapshot scope; stale hashes do not revive old classifications. Classification persistence failure closes the live connection.
- Added the MCP host, shared broker leases and worker protocol v4 gating. Legacy v1–v3 requests cannot reach MCP. MCP cleanup precedes native disposal and DB shutdown. Snapshot-changing commands are currently serialized against MCP leases.
- Added request-side tools/history/results for OpenAI-compatible/OpenRouter, Ollama, Anthropic and Gemini formats. Gemini opaque function-call signatures are scoped to the exact connection/model and kept out of displayed/persisted events; unsupported signed non-tool replay parts fail closed.
- Added the bounded direct-model loop through a dispatch-only port: eight tool rounds, four calls per round, 48 KiB context, 16,384 output-token allowance and 200,000 output characters. Unknown usage consumes the reservation; unknown tool outcomes stop model continuation/retry. Actual usage is summed, with unknown cost kept null.

## Observed verification

Linux x86_64, Node `22.22.1`, Cargo `1.100.1`. Commands involving loopback/process sockets or actual Bubblewrap probes ran with explicit tool approval outside the managed sandbox. No sandbox restriction was bypassed.

| Command / working directory | Actual result |
| --- | --- |
| `cargo test -p agentstudio-native-core --test mcp_authorization_security --test authorization_security --locked --offline` / root | exit 0, 8 MCP + 6 existing command authorization tests |
| `cargo test --workspace --locked --offline` / root, approved host | exit 0, 63 passed / 13 ignored; no zero-test target counted as evidence |
| `cargo test -p agentstudio-native-core --test core_process --locked --offline -- --ignored mcp_dispatch_is_journaled_before_permission_and_rejects_replay_and_schema_drift` / root, approved host | exit 0, 1 actual broker regression; verifies durable dispatch before permission, token exclusion, replay refusal and schema invalidation |
| `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked --offline -- -D warnings` / root | exit 0 after native implementation |
| `../../node_modules/.bin/vitest run` / contracts | exit 0, 197 tests |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` / runtime, approved host | latest exit 0, 394 passed / 2 opt-in live tests skipped |
| `../../node_modules/.bin/vitest run --config vitest.config.ts test/models/adapters-tools.test.ts test/models/adapters-requests.test.ts test/models/adapters-fixtures.test.ts` / runtime | exit 0, 177 tests on the adapter serialization snapshot |
| `AGENTSTUDIO_LIVE_TOOLS=1 AGENTSTUDIO_LIVE_MODEL=qwen3:4b AGENTSTUDIO_LIVE_MAX_TOKENS=4096 ../../node_modules/.bin/vitest run --config vitest.config.ts test/live/live-tools.test.ts` / runtime, approved host | exit 0, 1 real local-model round trip using actual repository data |
| `AGENTSTUDIO_LIVE_MCP=1 AGENTSTUDIO_LIVE_MODEL=qwen3:4b ../../node_modules/.bin/vitest run --config vitest.integration.config.ts test/integration/mcp-live.test.ts` / runtime, approved host | exit 0, 1 complete real-model/native-approval/HTTP-MCP/data/evidence path; 18.21 s reported test-run duration |
| `../../node_modules/.bin/tsc -p tsconfig.json --noEmit` / runtime | exit 0 on the integrated loop snapshot |
| `../../node_modules/.bin/tsc -p tsconfig.build.json` / runtime and `node apps/vscode-extension/scripts/build.mjs` / root | exit 0 before the subsequent model-loop additions; final build/integration rerun remains required |

All new features had failing contract/regression tests before their main implementation. Relevant failures retained in this account: initial missing implementation failures; one full-runtime failure from an assertion that listed only pre-v4 supported versions, corrected while retaining v1–v3 compatibility tests; native socket tests denied inside the sandbox; a sandboxed model-service socket test timed out with `EPERM` and was interrupted (130), then passed in its approved host rerun (51 targeted tests); lint identified two `prefer-const` issues in circular callback setup, subsequently corrected. Final lint/typecheck results after those corrections are being collected; no final stage-wide pass is implied by the earlier snapshots.

### Real-data evidence

[Saved result](evidence/stage04-live-mcp-2026-12-09.json), copied exactly from `/tmp/agentstudio-stage04-live-4e404b7b-e6e9-45fe-9de5-baed34ea7c3b.json` after inspection. Ollama `qwen3:4b` made one authorized read of the actual repository `DESIGN.md` language table in a private clean test workspace. The answer after the tool result was `TypeScript, Rust`; reported usage summed to 932 input / 3341 output tokens, billing local, unknown cost null, fallback false. The real native profile reported strict execution available; native dispatch and outcome records were observed. Source and private test-workspace copies retained the original file hash. The evidence stores a source hash and native-journal hash; fixture cleanup removed the temporary raw journal, so the saved booleans/hash are observations, not a retained full journal dump.

The earlier 1,024-token provider-wire attempt failed at finish reason `length` before a tool call. It is not counted as passing; the 4,096-token rerun kept the same behavioral assertions and passed. No efficiency/accuracy benchmark or cloud-provider live coverage is claimed.

## Changed paths and review boundaries

Native: `crates/native-core/src/authorization.rs`, new `src/authorization/mcp.rs`, `src/safety_server.rs`, new `src/safety_server/mcp.rs`, `tests/core_process.rs`, new `tests/mcp_authorization_security.rs`.

Contracts: `packages/contracts/src/mcp.ts`, `scripts/generate-schemas.mjs`, `test/generated-schemas.test.ts`, new `test/mcp.test.ts`, new `protocols/schemas/mcp-native-methods.schema.json`.

Runtime: `src/adapters/native-safety.ts`, new `src/adapters/native-mcp.ts`; `src/application/runtime-service.ts`, new `src/application/model-tool-loop.ts`; `src/mcp/ports.ts` and new `config.ts`, `credentials.ts`, `host.ts`, `http.ts`, `schema.ts`, `sdk-peer.ts`, `tool-gateway.ts`; `src/persistence/migrations.ts`, `sqlite.ts`, new `mcp.ts`; `src/ports/index.ts`; `src/workflow/safety-service.ts`; `src/worker/main.ts`, `protocol-server.ts`; `src/models/types.ts`, `gateway.ts`, new `tool-messages.ts`, `adapters/openai-compatible.ts`, `ollama.ts`, `anthropic.ts`, `gemini.ts` (OpenRouter reuses the OpenAI-compatible serializer).

Tests: modified `packages/runtime/test/architecture.test.ts`, `models-gateway.test.ts`, `models-worker.test.ts`, `safety-service.test.ts`, `worker.test.ts`; new `mcp-config.test.ts`, `mcp-credentials.test.ts`, `mcp-host.test.ts`, `mcp-http.test.ts`, `mcp-peer.test.ts`, `mcp-persistence.test.ts`, `mcp-schema.test.ts`, `mcp-tool-gateway.test.ts`, `model-tool-loop.test.ts`, `native-mcp.test.ts`, `models/adapters-tools.test.ts`, `models/gemini-replay.test.ts`, `live/live-tools.test.ts`, `integration/mcp-live.test.ts`.

Docs: this report, live evidence JSON, `docs/STATUS.md`, proposed ADR 0013 amendment, earlier execution handoff. Main-checkout `docs/STATUS.md` has only a handoff/authorization pointer; main product files were not synchronized.

## Remaining work, risks and rollback

- Native sandboxed STDIO launch/relay and its adversarial scope/cancellation tests remain unimplemented; the public host refuses that path. No SDK unrestricted stdio spawn path is allowed.
- OAuth browser/callback/refresh lifecycle and extension v4 MCP tree/commands/approval UI remain unimplemented. The host explicitly refuses unfinished launch/OAuth operations.
- Complete fake-model exit-gate coverage, fresh packaged install, live extension E2E and final stage-wide build/integration/diff review remain pending. Actual HTTP/native/local-model coverage does not imply STDIO/OAuth/UI coverage.
- Gemini cloud replay serialization is tested offline only. Unsupported signed non-tool parts are disabled. No new cloud credentials, cloud requests, external messaging, release or marketplace publication occurred.
- Preserve all Claude branches, worktrees and main's pre-existing uncommitted changes. Rollback must remove only this reviewed Stage 04 patch after checking for concurrent edits. Migration 4 is additive: do not run an older binary against an upgraded DB; use a prior backup/isolated profile. Do not delete durable production evidence to recover from a failure.

Gate checklist: broker authorization/journal tests **pass** on the declared Linux host; real local model + HTTP MCP path **pass**; unit suite **pass** with two declared live skips; STDIO isolation/relay **not run / not implemented**; OAuth **not run / not implemented**; extension MCP UI/E2E **not run / not implemented**; final packaged integration **not run**; Stage 04 human acceptance **pending**.

Next stage (do not start without the required gate): Stage 05. Continue Stage 04's remaining paths first.
