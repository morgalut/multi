# Wire protocol `agentstudio.rpc` v1 (frozen)

Normative source: `packages/contracts/src/{protocol,rpc,native,framing}.ts` and ADR 0003. JSON Schemas in `schemas/` are generated from the zod contracts (`pnpm schemas:generate`) and checked for drift by tests.

- **Framing:** uint32 big-endian body length + UTF-8 JSON body. Max body 65536 bytes, checked on the header before reading the body. Oversize, invalid UTF-8 or invalid JSON ⇒ close the transport (no resync).
- **Transport:** private inherited fd 3 pipe (POSIX). Never stdin/stdout/stderr.
- **Handshake:** initiator sends `hello {protocol, versions[], peer}`; responder replies `hello_ack {version}` (highest common) or `hello_reject {reason}` then closes. Anything else before handshake ⇒ protocol error, close. Initiator verifies the acked version was offered.
- **Messages:** `request {id>0, method, params}` → exactly one `response {id, result | error}`; `notification {method, params}` has no `id`. Unknown fields are rejected everywhere (strict objects).
- **Errors:** `{code, message}` with codes from `ErrorCode`.

## Additive v2 safety methods

The extension-to-runtime handshake offers protocol v2 only when the extension has loaded a trusted Linux x64 native manifest. Otherwise it continues to offer v1. The runtime accepts both versions, but routes `safety.*` only on a v2 connection. The runtime-to-native-core private fd-3 handshake is v2-only and never falls back to the v1 fake broker.

V2 adds `safety.prepare`, `safety.assess`, `safety.decide`, `safety.start`, `safety.poll`, and `safety.cancel`. Their strict JSON contracts are generated separately in `schemas/safety-v2-methods.schema.json`; v1 schema files remain unchanged. The native broker binds requests to one trusted workspace, session, mode, policy version, snapshot digest, and host user. It records one-time user receipts in memory, probes Bubblewrap at preparation and dispatch, exposes only a private scratch snapshot, denies network access, and closes on malformed or repeated request IDs. An unknown response after a decision or start is not retried.

This stage exposes a manual command-palette route with a single command per broker instance and workspace-root cwd. It has no original-source apply path. Unsupported platforms, untrusted or dirty Git workspaces, unsaved editor buffers, remotes, multi-root workspaces, and failed isolation probes refuse execution.

## Normative rules added after the Stage 01 review (v1; no message shape changes)

- **Request IDs are unique within each extension-to-runtime connection.** The runtime accepts distinct out-of-order IDs. It tracks the contiguous prefix of IDs starting at 1 and up to 4096 additional IDs. Reusing an ID, whether in flight or completed, closes the connection with exit code 5 before dispatch. Accepting an ID that would exceed the bound also closes the connection. Filling a gap can fold IDs into the prefix and free capacity (review R-03).
- **Mutation outcomes across runtime connections.** A sent state-changing request (`session.create`, `session.setMode`, `session.setPolicy`, `chat.send`, `chat.cancel`) whose response times out, is lost, or fails validation has outcome `UNKNOWN_OUTCOME`. Clients reconcile by reading committed state (`session.list`, `events.replay`) and must never automatically resend the mutation. Each v1 connection starts a new request-ID space. Durable mutation identity requires a versioned protocol and persisted idempotency keys.
- **Every stored event fits one frame** both as an `event.appended` notification and as a single-item `events.replay` response. Content that would violate this is rejected with `INVALID_MESSAGE` before anything is committed. `events.replay` always returns at least one event while any remain after `afterSeq`; an empty page means there are no more (review R-02).
- **`session.list` order:** resumable (non-closed) sessions first, newest first, ties broken by creation order. Truncation (row limit or response budget) keeps the session to resume; clients take the first non-closed entry and must not re-sort (review R-04).
- **Runtime worker exit 75:** the workspace database is owned by another live runtime (review R-01).

## Additive v5 patch review methods

Runtime v5 adds the `patch.*` methods in `schemas/patch-v5-methods.schema.json`. Earlier negotiated versions cannot invoke them. The existing native private transport stays v2; the new patch endpoint contracts are generated separately in `schemas/patch-native-methods.schema.json` and validated by the runtime adapter. Privileged authority stays in the native receipt engine, and patch review adds metadata-only durable `patch.review_changed` events.

Immutable revisions bind complete changed paths, before/after content hashes and permissions, base snapshot, session and mandatory test identities. Human apply/recovery decisions additionally bind revision, review/comment state, source editor versions, mode/policy and observed filesystem state. Native receipt tokens stay inside trusted runtime memory. Lost, malformed or uncertain native patch responses are `UNKNOWN_OUTCOME` with no automatic retry; reconcile revisions, comments and transaction status before another mutation. Missing successor metadata recovers prior feedback as blocking/outdated rather than silently dropping it.

## Additive v6 PLAN/CODE workflow methods

Runtime v6 adds `workflow.*`, generated in `schemas/workflow-v6-methods.schema.json`. Earlier negotiated connections cannot invoke these methods. Plans contain immutable scoped context hashes, model configuration/capability identity and bounded instructions/criteria/budgets. `workflow.plan.create` requires the UI's `expectedModelDigest`; the service pins it before any asynchronous context reads or provider dispatch. Plan/task histories use cursor-based bounded pages, never unbounded full-body arrays.

Exact plan approvals and generated scratch-batch approvals are separate. Metadata-only `workflow.changed`, `workflow.decision` and `workflow.model_result` events share the existing durable pipeline. Decisions bind request and edit digests/current policy; model results correlate unique inference run IDs with immutable plan and nullable task IDs. Runtime SQLite remains the sole writer of workflow tables; native v2 owns the existing scratch, verification and source gateway. Every original apply still requires the v5 patch receipt flow.

Starting a task consumes an exact plan approval once. Capture handoff is durable; a plan that already produced a patch requires a linked correction plan before another run. Restart marks in-flight tasks interrupted and never automatically replays provider calls or mutations. Explicit inspection/reconciliation can read retained task/patch state. Lost or uncertain mutation responses remain UNKNOWN_OUTCOME with no automatic retry.

## Additive v7 standalone reviewer methods

Runtime v7 adds the bounded `reviewer.*` contracts in `schemas/reviewer-v7-methods.schema.json`; earlier negotiated versions cannot invoke them. Reviews bind declared paths/sides/whole-line selection, source/base hashes and the expected selected-model configuration before capture. Selection content retains only selected bytes with global offsets and a separate slice hash; citations retain the opaque full-file hash.

Finding identity, citation validity, semantic verification and human disposition are separate. Model assertions remain unverified, static candidates supported, and neither becomes reproduced from hashes. Re-review preserves old evidence and explicit reasons; only a current completed descendant with scoped absence supports explicit human resolution. Handoff creates a proposed v6 plan under PLAN and retains all existing generated-edit, verification and v5 original-apply gates. Memory promotion is disabled. Read-only metadata updates and model usage share the existing durable event writer and SQLite owner.

## Additive v8 bounded orchestration methods

Runtime v8 adds `orchestrator.*` in `schemas/orchestrator-v8-methods.schema.json`. Earlier negotiated versions cannot dispatch these methods. Immutable plans bind scoped source/base, explicit per-role model/configuration identities and budgets before capture. Exact human plan and merged-edit approvals are separate, expiring and consumed once even in Auto. Model workers only return bounded text proposals; no tools or approval authority. Native materialization holds the existing patch-service lock and never applies original source.

Orchestration events and migration8 reuse the existing durable event/SQLite writer. Reservations precede every attempt; nullable actual usage remains unknown, and unknown usage consumes its explicit allowance. Cancellation stops dispatch and settles active evidence before publishing a terminal state. Restart marks active work interrupted without replay. A durably reserved patch group cannot pass native apply assessment/execution until an exact full-patch standalone review completes with zero findings, in addition to existing verification/comments/manual receipts. See ADR0017 for bounds and limitations.

## Conformance fixtures (shared by TS and Rust tests)

- `fixtures/messages.json` — envelope-level cases: `{name, phase: "handshake"|"session", input, expect: "valid"|"invalid"}`. `phase: handshake` cases are the first message a responder receives (only `hello` is valid there). `phase: session` cases arrive after a successful handshake (`request`, `response`, `notification` valid; any `hello*` invalid).
- `fixtures/frames.json` — framing cases: `{name, hex, max, expect: "frames"|"oversize"|"incomplete"|"invalid_utf8"|"invalid_json", count?}`.
- `fixtures/handshake.json` — negotiation cases: `{name, offered: number[], supported: number[], expect: {ack: number} | "reject"}`.

Protocol v12 adds revision-pinned, read-only `models.catalogPage` (16 models/page) and `models.connectionsPage` (4 connections/page). The v1–v11 schemas and 64KiB frame limit remain unchanged. Legacy model-list/probe responses are byte-bounded prefixes; v12 clients read the complete cache through bounded pages. A stale revision/cursor fails with STALE_BASE; refresh explicitly. Client traversal stops after 128 model pages/2000 entries, 16 connection pages, or a 15-second overall budget checked between RPC responses. Existing per-RPC deadlines remain enforced; no mutation or inference is retried.
