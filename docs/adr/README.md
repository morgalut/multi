# Architecture decision records

ADRs 0001–0007 accepted by the user on 2026-12-08 (Stage 00 acceptance).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-language-split.md) | Language split (TS extension + Node worker, Rust native core, Python optional, Go deferred) | accepted |
| [0002](0002-sdk-versions.md) | SDK and toolchain versions | accepted |
| [0003](0003-ipc.md) | IPC transports, framing and version negotiation | accepted |
| [0004](0004-linux-isolation.md) | Linux isolation via system bubblewrap | accepted |
| [0005](0005-authentication.md) | Provider authentication | accepted |
| [0006](0006-storage.md) | Storage (node:sqlite runtime DB, native journal, SecretStorage) | accepted |
| [0007](0007-license.md) | Project license: Apache-2.0 | accepted |
| [0008](0008-durable-mutation-identity.md) | Durable mutation identity and versioned retry contract | proposed |
| [0009](0009-legacy-event-recovery.md) | Lossless recovery of oversized legacy events | proposed |
| [0010](0010-scoped-execution-runtime.md) | Scoped execution runtime and journal head integrity | proposed |
| [0011](0011-journal-trust-boundary.md) | Evidence journal trust boundary (same-account rollback out of scope) | accepted |
| [0012](0012-model-gateway.md) | Model gateway: single egress-enforcing transport, credentials by reference, protocol v3 | accepted |
| [0013](0013-mcp-host.md) | MCP host: SDK client 2.4.0, broker-sandboxed STDIO, broker-authorized dispatch, protocol v4 | accepted (owner continuation recorded in STATUS.md) |
| [0014](0014-patch-review-gateway.md) | Immutable patch review, exact-revision apply and explicit drift-safe recovery | accepted |
| [0015](0015-single-model-workflow.md) | Approved immutable plans, bounded single-model scratch workflow and review handoff | accepted |
| [0016](0016-readonly-reviewer.md) | Scoped read-only reviewer, provenance, human lifecycle and correction handoff | accepted |
| [0017](0017-bounded-orchestration.md) | Bounded DAG, isolated text proposals, explicit routing/reservations and mandatory reviewer gate | accepted |
| [0018](0018-scoped-context.md) | Scoped immutable FTS/symbol evidence, required-context budgets, bounded read reuse and visible dispatch provenance | accepted |
| [0019](0019-external-harness-conformance.md) | Version-pinned external harness conformance; unverified native launch/account paths remain disabled | proposed |
| [0020](0020-private-harness-history.md) | Full terminal reconciliation using a private sandbox-only reference journal | proposed |
| [0021](0021-harness-virtual-address-envelope.md) | Explicit reference virtual-address envelope with mandatory aggregate physical limits | proposed |
| [0022](0022-model-settings-assets.md) | Real-provider settings, bounded local model assets and stage model selection | proposed |
| [0023](0023-activity-provider-access.md) | Readable activity, local catalog and explicit blocked account access | proposed |
| [0024](0024-bounded-model-catalog.md) | Revision-pinned bounded model discovery and explicit real-model continuity | proposed |
