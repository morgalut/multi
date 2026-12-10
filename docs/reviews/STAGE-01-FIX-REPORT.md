# Stage 01 — fixes for the independent review (R-01..R-04)

Responds to `docs/reviews/STAGE-01-CLAUDE-FEEDBACK.md` (Codex, base `f252627`). Fix workflow: `prompts/claude/FIX.md`, authorized by the project owner on 2026-12-08. Branch `worktree-stage01-review-fixes` from `f252627`. Status: **proposed** — awaiting human review; no merge, no push. Stage 02 not started.

## Per-finding status

| ID | Verdict | Reproduced before fix | Fix | Evidence after fix |
|---|---|---|---|---|
| R-01 (P1) stale-lock race | **fixed** | reviewer script: `bothAcquired=true`; new tests failed (second open succeeded / returned PERSISTENCE_UNAVAILABLE) | Removed the extension lock file. The runtime holds SQLite's exclusive lock for its whole lifetime (`locking_mode=EXCLUSIVE` + `BEGIN EXCLUSIVE` at open). A second opener gets `CONFLICT` → worker exit 75 with a clear message; the OS releases the lock when the owner dies. ADR 0006 amendment. | unit: second connection refused, refused opener can't fail the owner's active run; process: second worker exits 75 while the owner's run stays `running`, new worker takes over after SIGKILL; extension: real launcher under VS Code's Electron refuses the second worker (75) and restarts cleanly |
| R-02 (P2) replay starvation | **fixed** | script: `replayPageLength=0`; new test failed | `fitBudget` always returns the first item. New invariant checked inside the write transaction: every event must fit one frame as a notification and as a single-item replay response, otherwise `INVALID_MESSAGE` and rollback. | script: `replayPageLength=1`; 9,600-NUL message replays to the terminal event with contiguous seq and identical text, in-process and through the real framed worker across a restart; over-limit message rejected with nothing committed; escapes, 3-byte, 4-byte and mixed text at limits |
| R-03 (P2) completed request re-executes | **fixed** | script: 2 sessions; new tests failed (timed out, no close) | Request ids must strictly increase per connection; reuse or lower id closes the connection unexecuted. Client: a sent state-changing request that times out or loses its connection fails with `UNKNOWN_OUTCOME` and is never re-sent. Cross-connection idempotency documented as needing a protocol version (`protocols/README.md`). | script: 1 session; identical replay, same id with different params, lower id → exit 5 and no mutation; in-flight duplicate executes at most once; client tests for UNKNOWN_OUTCOME and no re-send |
| R-04 (P2) newest session excluded | **fixed** (also a client half the review did not name) | script: `containsNewest=false`; new tests failed | SQL now orders resumable first, newest first, rowid tie-break. Extension takes the first non-closed entry instead of re-sorting by `createdAt` + random id; that re-sort also picked the wrong session on timestamp ties. | script (order-independent check): `containsNewest=true, newestIsFirst=true`; runtime and controller tests with 1,100 sessions (over 1,000 rows and the byte budget), closed newest sessions, and ~500 timestamp ties |

No finding was disputed or rejected.

## Behaviour changes for reviewers

- `session.list` order is now newest-first. Two existing tests asserted oldest-first and were updated.
- Tests that opened a second DB connection or a second worker on purpose now assert refusal. The "notify after commit" test proves commit via SQLite's autocommit state (`inTransaction`) plus a durable read, instead of a second connection.
- The process R-02 test allows 120 s because the shipped fake model streams 8 chars / 30 ms (~36 s for 9,600 chars).

## Tests (lead run in the worktree; Linux x64, Node 22.22.1, VS Code 1.147.0 / Electron Node 24.22.1, cargo 1.100.1)

| Command | Result |
|---|---|
| `./scripts/pnpm.sh build` / `typecheck` / `lint` | 0 / 0 / 0 |
| `./scripts/pnpm.sh test` | 0 — contracts 158, runtime 67 (+13), extension 61 (+3) |
| `./scripts/pnpm.sh test:integration` | 0 — runtime 7 (+1 net), extension 4 (+1) |
| `./scripts/pnpm.sh test:e2e` | 0 — 9 + 1 passing |
| `cargo fmt --check` / `clippy -D warnings` / `cargo test` | 0 / 0 / 0 — 27 passing (Rust unchanged) |
| reviewer `stage-01-repro.mjs` (lock section removed because the function no longer exists; resume check made order-independent) | replay 1 event, 1 session, newest included and first |

New regression tests were run against the unfixed code first and failed. Two R-03 cases first passed for the wrong reason (synchronous in-memory streams hit the in-flight check); the test now yields before re-sending, and then failed as the reviewer reported.

## Residual risks

- No durable cross-connection idempotency (needs a protocol version; documented).
- Exclusive mode blocks all other readers of the session DB while a runtime runs; external inspection requires stopping it.
- Lock semantics verified on Linux local filesystems only.
- VSIX not re-packaged or re-installed for this fix set; GUI visuals still not machine-checked.

## Rollback

All changes are on branch `worktree-stage01-review-fixes`. Delete the branch or revert its commit; `main` is unchanged.
