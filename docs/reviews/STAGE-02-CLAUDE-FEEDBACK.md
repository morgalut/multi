# Claude feedback — Stage 02 native safety broker

Independent read-only review found two high-severity issues. The host runtime exposure is fixed and tested; execution is enabled only on the verified Linux x86_64 profile. The journal has a sandbox-isolated checkpoint, but a same-account host process can still delete or roll back both files. The review did not edit product files.

## 1. Host runtime exposed files outside the approved snapshot (fix added; review pending)

`crates/native-core/src/sandbox.rs` bind-mounts all of host `/usr` read-only into the command namespace. A manually approved command can therefore read other repositories or secrets stored anywhere readable under `/usr`; a read-only mount only blocks modification. The strict-profile probe does not test this boundary.

**Fix added:** replaced the recursive host `/usr` bind with an exact-file runtime: a static root-owned BusyBox binary, its explicitly linked applets, and the native shim's exact loader libraries. Runtime paths are created empty; unsupported filesystems, missing files, non-root-owned/writable tools and non-static BusyBox fail the probe. A real-host test places a sentinel outside scratch and confirms the command cannot read it. The manual command surface is intentionally limited to the minimal runtime and the approved scratch tree.

## 2. Journal suffix deletion was not detected (fix added; residual trust boundary)

`crates/native-core/src/safety_server.rs` opens the journal with `CREATE`; startup accepts an empty journal and any valid complete-record prefix. Deleting the journal or truncating complete trailing records silently loses prior approvals/outcomes. Per-record hashes and sequence numbers do not anchor the expected latest head.

**Fix added:** the broker now creates the journal and a separate private head checkpoint only as a matched first-use pair. The checkpoint binds the record sequence, total length and full journal digest; startup rejects missing, deleted, truncated or mismatched journal state. A real-host process regression covers content corruption, whole-record suffix truncation and journal deletion. The checkpoint is under the broker's private scratch parent and is not mounted in the command namespace.

**Residual blocker:** another process with the same host account could delete both files or replace them with an older valid pair, resetting or rolling back history. The guarantee is against commands inside the restricted namespace and accidental storage loss, not same-account host tampering. This does not meet the repository's immutable-evidence invariant until an independent rollback-resistant checkpoint exists or an authorized design decision narrows the invariant. Do not claim the journal is universally immutable or tamper-proof.

## Current disposition

The runtime visibility fix and adversarial host-sentinel test are implemented. Real Bubblewrap tests pass on this Linux x86_64 host, and an approved v2 command runs in the scoped profile. See [ADR 0010](../adr/0010-scoped-execution-runtime.md). Stage 02 is blocked on the journal rollback boundary and human security-gate review; no later stage should start before acceptance.
