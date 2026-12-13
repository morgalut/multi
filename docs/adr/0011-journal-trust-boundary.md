# ADR 0011 — Evidence journal trust boundary

- Status: **accepted** by the project owner on 2026-12-09, with Stage 02.
- Date: 2026-12-09
- Stage: 02 (native safety broker)
- Related: DESIGN §4.1 (trust assumptions), docs/THREAT_MODEL.md §4, ADR 0010, docs/reviews/STAGE-02-CLAUDE-FEEDBACK.md §2.

## Context

The Stage 02 broker writes an append-only journal of approvals, receipts and outcomes, plus a private head checkpoint (sequence, length, full-file SHA-256). Startup refuses a missing, truncated, corrupt or mismatched journal/checkpoint pair. Real-host tests show this detects deletion, suffix truncation and mutation by commands running inside the sandbox, as well as accidental storage loss.

Stage 02 is blocked because another process running as the **same OS account** can delete both files, or replace them with an older valid pair, and the broker cannot tell. AGENTS.md asks for "immutable evidence". DESIGN §4.1, however, defines the trust boundary: "host OS/user and installed product code are trusted; arbitrary malicious extensions or processes running as the user are outside the product guarantee." THREAT_MODEL §4 repeats this as a non-guarantee.

Any rollback-resistant anchor needs something the same account cannot rewrite. The options:

| Option | Resists same-account rollback | Cost / problem |
|---|---|---|
| A. Scope the guarantee to product-controlled actors (sandboxed commands, agents, runtime) and accidental loss | No | None. Matches DESIGN §4.1 |
| B. `chattr +a` append-only journal | Partly | Needs `CAP_LINUX_IMMUTABLE` (root) to set; unavailable to a VSIX install |
| C. Journal owned by a separate OS user / system service | Yes, against that account | Requires privileged installation; contradicts the VSIX-only, no-service install (DESIGN §1.1) |
| D. TPM monotonic counter or remote witness | Yes | Hardware dependency or a cloud service; DESIGN forbids a mandatory cloud service |
| E. Mirror the journal head into the runtime's SQLite events | No (same account can roll back both) | Adds coupling across stores (DESIGN: one owner per store) for little real gain |

## Decision (proposed)

Adopt **A** for v1:

1. The journal is **tamper-evident against product-controlled actors and accidental loss**: sandboxed commands, model/agent actions, the runtime and the extension. Missing, truncated, corrupt or mismatched state fails closed (already implemented and tested).
2. It is **not tamper-proof** against other processes running as the same OS account. This is the DESIGN §4.1 boundary, stated explicitly, not a weakened invariant. Product text and docs must never call the journal "immutable" or "tamper-proof" without this qualifier.
3. "Immutable evidence" in AGENTS.md is read as: the product never rewrites or deletes recorded evidence, and detects any change it cannot explain. That is what the implementation provides.
4. Options C and D stay open for a future hardened profile (managed/enterprise install), with their own ADR.

## Consequences

- Stage 02 can be judged against the declared boundary rather than an unreachable one. Acceptance remains a human security decision.
- THREAT_MODEL gains an explicit row (T17) for same-account evidence rollback, marked out of scope with this ADR as the reason.
- If the owner rejects this ADR, Stage 02 stays blocked until C or D is designed, which needs installation privileges or a new external dependency.

## Evidence

- `cargo test -p agentstudio-native-core --test core_process -- --ignored safety_v2_runs_only_after_digest_bound_approval_and_detects_journal_loss` → pass on Linux x86_64 (2026-12-09, re-run by Claude): approval-bound execution, receipt replay rejection, original preserved, corrupt / truncated / deleted journal refused.
- `cargo test -p agentstudio-native-core --test sandbox_security -- --ignored` → 5/5 pass, including the host-sentinel read denial.
