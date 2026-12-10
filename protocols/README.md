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

## Conformance fixtures (shared by TS and Rust tests)

- `fixtures/messages.json` — envelope-level cases: `{name, phase: "handshake"|"session", input, expect: "valid"|"invalid"}`. `phase: handshake` cases are the first message a responder receives (only `hello` is valid there). `phase: session` cases arrive after a successful handshake (`request`, `response`, `notification` valid; any `hello*` invalid).
- `fixtures/frames.json` — framing cases: `{name, hex, max, expect: "frames"|"oversize"|"incomplete"|"invalid_utf8"|"invalid_json", count?}`.
- `fixtures/handshake.json` — negotiation cases: `{name, offered: number[], supported: number[], expect: {ack: number} | "reject"}`.
