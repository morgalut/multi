# ADR 0014 — Immutable patch review and explicit filesystem recovery

Status: accepted by the owner on 2026-12-09, responding "yes start phase 6" to the concrete Phase 05 candidate and ADR acceptance request. Candidate identity is recorded in STATUS.md.

## Decision

The existing Rust broker owns immutable source blobs, patch revisions, revision-bound test evidence, exact-request receipts and filesystem transactions. The existing runtime SQLite writer owns review disposition and persistent human comments; the existing event writer emits metadata-only review events. No second policy engine, workflow database writer or event pipeline is introduced.

Runtime protocol v5 adds patch review methods. Earlier protocol versions cannot invoke them. The model never receives the private patch gateway or receipt tokens. CODE and ORCHESTRATOR can edit scratch; PLAN and REVIEWER cannot edit or apply. Auto policy does not remove the human original-apply approval requirement.

Capture enumerates the entire scratch tree and compares it with the pinned trusted Git snapshot, rather than trusting a supplied diff. Revisions bind session/workspace, base commit/manifest, complete changed-file paths and before/after hashes and permissions. Content-addressed blobs and revision metadata are immutable. A new revision invalidates prior approval and requires its own native test evidence. Native command results, not a caller-provided pass flag, establish verification through the broker endpoint. A failed result may be followed by another separately approved run of the same exact revision; the failed record is retained as history, and a passed result is final.

The initial supported profile is Linux x86_64 and clean local Git snapshots. Changed files are UTF-8 text, at most 16 KiB per side, 64 files and 256 KiB aggregate changed content. Metadata is bounded to 48 KiB and revision history to 128 entries. Paths use a restricted portable ASCII grammar; symlinks, special files, binary content, secret-bearing paths, directory creation and executable/mode changes are refused. Existing ordinary permission bits are preserved. Rename support is deferred; the complete diff represents supported additions/deletions explicitly. Unsupported filesystem primitives fail closed.

The editor uses untitled drafts and immutable virtual old/new documents for VS Code native diff and comment threads. Comments retain original versions, selected text, context and supersession. Unambiguous context remaps; missing/ambiguous locations become outdated and block approval until explicit human resolution. No automatic comment deletion or model self-resolution. Approval binds patch/review/editor digests, current mode/policy, session and workspace. Source-buffer dirty state and document versions are checked around asynchronous approval and immediately before dispatch; the editor never saves or discards user buffers to enable apply.

## Filesystem transaction and recovery

Before original mutation the broker validates the exact receipt, latest revision, mandatory verification, snapshot identity and original hashes. A durable private pending transaction and journal evidence precede per-file changes. Approved content is staged beside the target and synced; existing files use atomic rename exchange, and new/deleted files use no-replace operations. The displaced original is checked. Only the exact approved bytes and modes may be committed. Final hashes and evidence are checked before archiving the pending transaction.

Multi-file changes are not a filesystem-wide atomic operation. Restart or interrupted dispatch exposes recovery_required and never silently retries or finishes application. Explicit recovery binds the transaction ID and observed filesystem digest. Finalize accepts only an already complete approved result; rollback restores known before-bytes only when current targets/staging match known transaction states. Unexpected external bytes are retained with backups and require manual reconciliation. Preparing rollback writes private metadata only; cancellation may remove only a still-untouched preparation. No automatic cleanup may remove unknown source bytes.

The broker's existing workspace lock serializes extension-owned operations. Other extensions and same-account processes remain outside its isolation boundary (ADR 0011); they cannot be universally prevented from racing file changes. Hash/identity checks and preserving displaced bytes detect conflicts and avoid knowingly overwriting unexpected bytes during recovery. Backups and transaction history remain private until a separately implemented explicit retention policy.

## Verification and consequences

Require native adversarial fixtures for path/mode/symlink/binary checks, complete diff/scope, stale revision/base, required tests, original preservation, interruption and drift-safe recovery; runtime tests for immutable persistence, comments, approval invalidation and session separation; editor tests for dirty/version/context changes during approval; and a real VS Code review/comment/revise/test/apply/rollback scenario against a disposable Git fixture. Exact commands and observed results belong in the Phase 05 completion report.

This ADR describes a bounded initial profile, not universal repository compatibility or a release approval. Phase 06 implementation remains gated on human acceptance of the concrete Phase 05 candidate.
