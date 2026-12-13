# ADR 0016 — Scoped standalone reviewer and evidence-bound corrections

Status: accepted by the owner 2026-12-10: “yes approve start next stage 8”. Candidate identities are recorded in STATUS.md.

## Decision

Runtime protocol v7 adds standalone review of declared files, whole-line selections and immutable patch revisions. The initial profile keeps the accepted trusted clean local Linux x64 snapshot boundary. It does not add arbitrary repository command execution, dirty live snapshots, branch-range discovery or a second model/database/event owner.

The reviewer application exposes only four existing native reads: workspace metadata, base content, patch metadata and immutable patch content. REVIEWER remains read-only even in Auto. Deterministic analysis uses the already pinned TypeScript parser on bounded strings, without loading a project, resolving imports, evaluating source or spawning processes. Optional model analysis uses the existing gateway, expected model/configuration identity, scoped data policy and bounded JSON output, with no tool authority or fallback. UI intent is pinned before the first prompt; the service pins it before asynchronous context reads.

Snapshots bind workspace/base, declared paths/sides and content hashes. Selection records retain only the selected whole lines, a local content hash, line offset and opaque full-file hash for citation/diagnostic integrity. No unselected bytes enter retained review data or model context. Creating a correction from a selection explicitly expands to the complete cited file only after the handoff confirmation. File findings use the cited path; patch corrections retain the entire parent diff as required by the accepted gateway.

Finding citations must match exact path, side, file hash, global line range and excerpt. This proves provenance, not the semantic defect. Static observations are supported candidates; model claims remain unverified regardless of provider-supplied verification/source fields. Neither may become reproduced from citation validation. Dedup preserves distinct root causes and never replaces a supported static claim with an unverified model assertion. Patch origin is conservative: exact old roots are pre-existing, plausible renames/moves are unknown, and only newly observed static roots are introduced; model-only origin is unknown.

Human acceptance, rejection, dispute and resolution are separate from verification. Reasons are retained in append-only events; immutable finding/source identity and review lineage are checked on save and read. Re-review retains old findings and marks stale/not-observed evidence without auto-resolution. Resolution requires an explicit reason and a fresh completed descendant review covering the whole cited path, with that finding no longer observed. Reappearance can reopen a previously resolved finding with preserved ancestry. Model output cannot resolve comments or promote memory.

## Correction and failure behavior

A human-selected, accepted, current supported finding can create a proposed plan only after switching to PLAN. Durable pending intent is recorded before asynchronous planning, so an uncertain response does not silently retry. Existing plan approval, generated-edit approval, native verification and source apply remain separate. Correction references are monotonic; stale patch bases are refused before old patch content or provider dispatch. No original source is written by the reviewer.

Restart marks active reviews interrupted without replaying analysis or commands. Invalid/stale provenance, model/session changes, oversized records and unsupported snapshots fail closed. Immutable history and memory policy are local: automatic promotion is false and promotion is unsupported in this profile. A valid citation or human acceptance does not produce independently reproduced project memory.

Source diagnostics inspect only already-open, clean, hash-matching user buffers. The adapter never opens or reads original files itself to publish markers, preventing a replaced path from becoming an alternate read port. Closed/stale files remain inspectable through immutable virtual evidence. The product never automatically saves or reverts original buffers; a user may explicitly reload them after native replacement and commit a checkpoint before clean-file re-review. Test harness reloads/commits occur only in disposable fixtures.

## Verification and limits

Four isolated fixtures implement the CORRECTIONS.md scenarios with actual JWT-library, SQLite, deterministic embedding-count and validation-equivalence tests. The JWT fixture uses existing JOSE6.3.0 through a pinned test-only dependency, with no custom crypto or real credentials. Static candidate evaluation uses separate authored labels; metrics are not claims of general bug-detection accuracy. Mock embedding call counts and vector equality are measured; no latency, memory or real retrieval-quality gain is inferred.

The profile bounds eight paths, sixteen immutable sides, 16 KiB per text side, 32 KiB serialized retained source and a 48 KiB review record, with paginated results. Optional model context/output/time are explicitly bounded. The default offline fake returns no model findings; its known R004 correction is a documented simulation keyed to an exact fixture, not general coding intelligence. Selecting the built-in fake avoids provider credential/probe prerequisites for deterministic-only review.

The worker now bundles the existing TypeScript parser; its upstream license and notices are included in the VSIX. This does not replace the later full dependency/license audit. Non-Linux/Remote/WSL, broad repository analysis and real-model reviewer quality remain unverified. Human Stage 07 acceptance is required before Stage 08 orchestration.
