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
