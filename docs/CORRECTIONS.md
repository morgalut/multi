# Reviewer-to-correction reference scenario

The four findings below are illustrative, not proven defects in Agent Studio or a user repository. Implement a separate synthetic fixture with a documented vulnerable/baseline variant and expected outcomes. Do not introduce the defects into production. When reviewing an actual project, first verify applicability; reject unsupported findings. Use a controlled fixture and no real credentials.

## R-001 — Token expiration (P0 if verified)

Inspect auth contract, existing JWT library and clock semantics. Prove expired token reaches protected route. Use library signature and claim verification, allowlisted algorithms, trusted keys, issuer/audience and required expiration per contract. Define clock skew explicitly. Never write custom crypto. Regression tests: valid, expired, missing/malformed exp, boundary controlled clock, invalid signature/issuer/audience/algorithm as applicable. Verify rejected tokens cannot authorize protected operation. Do not change public claim requirements without approval. Fix acceptance: reproducer fails before and passes after; valid behavior intact.

## R-002 — Non-atomic read-modify-write (P1 if verified)

Trace storage access and business invariants; reproduce lost update with synchronized concurrent callers using the actual DB. Choose atomic update for simple mutation, optimistic compare-and-swap version for complex updates or correctly isolated transaction/locking for multi-record invariants. A transaction alone is not sufficient at every isolation level. Make conflicts explicit; bounded retry only if idempotent or recomputation safe. Validate rollback, constraints, contention, concurrent requests, and no duplicate external effects. Fix acceptance: no lost updates on reproducible test; conflicts detected; no unbounded retries.

## R-003 — Repeated embedding computation (P2 if verified)

Instrument baseline invocation counts, cacheable input distribution and latency. Key by canonical exact embedding input, provider, immutable model version or configured invalidation epoch, dimensions, task type, preprocessing version, inference parameters and auth scope. Never share across unauthorized projects. Validate shape, finite values and version on read. Add bounded cache, eviction, and per-process singleflight; failed/cancelled computations do not poison cache, follower cancellation must not cancel other consumers. Multi-process dedup needs explicit coordination, not assumed. Benchmark cold/warm and concurrent loads, model calls, p95, disk/RAM, retrieval quality; only claim measured improvement. Fix acceptance: identical authorized requests reuse vector; changed key misses; cache is bounded; retrieval quality unchanged within declared tolerance.

## R-004 — Duplicated validation (P3 if verified)

Prove semantic equivalence, same ownership/lifecycle and failure semantics. Characterize current behavior with tests. Extract narrowly scoped validator in domain/application/presentation/infrastructure as appropriate; do not create generic validation dumping ground. No refactor if duplication encodes distinct business rules. Verify public behavior, dependency direction, no cyclic dependency, no new coupling. Fix acceptance: behavior preserved or evidence-backed no-change decision.

## Execution and handoff

After read-only verification and plan approval, R-001, R-002 and R-003 may run in parallel only if paths/data invariants are independent; max 3 by default, separate scratch workspaces, budget reservations. R-004 follows only necessary dependencies (typically R-001 if shared validation). Integrate compatible changes in deterministic order; resolve conflicts explicitly. Reproduce findings against merged scratch, run full regression suite, independent review, then native diff and human comments. No original changes until final approved revision. Record unresolved findings and user disposition. The demo tests should assert all four can be found/selected, accepted or rejected, converted to tasks, corrected, re-reviewed and approved, including at least one rejected finding and one stale comment/approval case.

## Suggested evidence layout

`review/findings.json`, `review/evidence.json`, `plans/correction.md`, `patches/<finding>-<rev>.diff`, `verification/test-results.json`, `verification/benchmark.json`, `audit/events.jsonl`, `final-review.md`. Store under authorized artifact location; paths are logical outputs, not mandatory duplicated database files.
