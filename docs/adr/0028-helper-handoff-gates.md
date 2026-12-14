# ADR0028 — Claude helper handoff integration gates

Status: proposed / affected paths blocked. Source: owner-provided handoff `/tmp/agentstudio-claude-handoff-to-codex.md`, 2026-12-14. This records integration decisions; it does not accept a production security gate.

A/B/D/F were reviewed and merged with the existing progress/discovery changes, with Codex tests. C is integrated as parse-only validation without additional model calls. The two owner choices (extra calls beyond maxRounds and automatic root AGENTS.md/CLAUDE.md transmission) remain disabled unless explicitly selected. A generic continue instruction does not choose either option.

C's proposed extra correction round exceeds the immutable approved maxRounds. The minimal safe implementation now reports bounded syntax diagnostics and makes no extra call. A future opt-in must be part of an explicit, versioned, budgeted task grant; elapsed time, tokens, context and cancellation bounds must still apply. Existing limits are not silently extended.

E changes WorkflowPlanRevision and frozen v6/v7/v14 schemas in place and turns projectGuidance on in the worker. That patch is not integrated. A future version must preserve old maps, explicitly pin guidance paths/content/digests in persistence and context dispatch, scrub credentials, and request opt-in before root guidance can leave the machine. Repo guidance remains untrusted data, never authority. No automatic root-guidance transfer is enabled in this build.

The new-directory C1 patch is not integrated. Review found a potential recovery ownership problem: it journals planned directory names before mkdir; if a competing process creates an empty planned directory and mkdir returns EXIST, later recovery can remove that directory by name even though this transaction did not create it. This is a code-review finding, not a reproduced exploit. Minimal follow-up: version the recovery journal, distinguish planned from proven-created directory identities, and make cleanup refuse unknown ownership after partial mkdir/crashes or replacement. Verify crash recovery, competing mkdir, symlink replacement, existing empty dirs, nonempty dirs and exact rollback before enabling it. Current behavior still requires an existing parent directory and refuses missing parents.

Optional verification is not implemented through the handoff. The currently frozen direct-edit request requires verification. Changing it needs explicit owner authorization in this session and a versioned request/gate, rather than changing v14 in place. Exact source-apply approval and verified base remain mandatory regardless.

Independent features may be verified and proposed while these paths stay disabled. Do not merge the unsafe/incompatible helper patches merely because their isolated unit suites pass. Rollback for the integrated helpers is source/package reversal with the documented session backup precautions; no new persistence migration was added.
