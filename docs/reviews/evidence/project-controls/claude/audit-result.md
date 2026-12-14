# RESTORE-AUDIT-INTENT: result (Claude)

Status: completed (proposed; no gate accepted). The three native files are RELEASED back to Codex; Claude is now read-only.

## Modified files (only the three authorized)
sha256 before -> after
- crates/native-core/src/patch/testing.rs          cb5aefdf...a4f8d -> 64bb8da78ea2e6933b0958ab22fb4f28987dfefe1521dd9c968edee79b0060ac
  restore_test_candidate(snapshot, revision, before_write: impl FnOnce() -> Result<(), RpcError>).
  `before_write()?` is placed after every existing check (digest, latest, pending/state, idempotent match -> Ok(false),
  pristine base, blob and parent preparation, verify_original_unchanged) and immediately before the first unlinkat/create_file.
  Its error is returned unchanged. No other logic changed.
- crates/native-core/src/safety_server/patch.rs    023f957e...2a4f8d -> bfb3b36765dc064ae7ddf60c8daaed3bd315d43edcac8723eba537fd0a9b71f1
  In patch.test.assess, the callback is record(state, "patch.test_candidate_restoring", {revisionId, patchDigest}) through the existing
  journal owner. The existing "patch.test_candidate_restored" entry after success is kept. The active-execution guard,
  decide/start, receipts, RPC and schema are unchanged. A journal error propagates before auth.assess, so the scratch stays
  pristine and decide/start keep failing their expected == scratch digest check, which means no process can start.
- crates/native-core/tests/patch_security.rs       07342f67...a99ab -> c7aaa54391c9118265d186e240fd7f8bcbaf5081839e41eecc455ef6bf9c907b
  New test verification_restore_journals_intent_before_first_private_write:
    (1) a failing intent returns the exact error (Internal / "journal unavailable"); the scratch digest and the
        a.txt/b.txt/c.txt bytes are unchanged; the original bytes are unchanged; verify_original_unchanged is Ok.
    (2) a successful restore calls the intent exactly once, and the callback itself asserts the scratch is still pristine.
        Afterwards the scratch equals the expected candidate and the original is unchanged.
    (3) an already-matching candidate returns Ok(false) without calling the intent.
  The 4 existing restore tests are kept, with all their assertions. Every refusal path and the idempotent call now pass
  `no_private_write`, which panics if the intent is reached: unrelated edit, original drift, forged, permission-changed,
  superseded, corrupt last blob, matching candidate. Added a `Path` import.

## Test evidence (from the workspace root; CARGO_TARGET_DIR=<claude job tmp>/cargo-target, so the shared target/ is untouched;
## CARGO_BUILD_JOBS=1; run one after another)
1. Red, tests first: cargo test -p agentstudio-native-core --test patch_security verification_restore --locked --offline
   -> exit 101, error[E0061] "this method takes 2 arguments but 3 arguments were supplied" (patch_security.rs:743, ...).
2. Green: same command -> exit 0, "5 passed; 0 failed; 13 filtered out".
3. Mutation proof: moving before_write() to after the write loop -> the new test FAILED (panic at patch_security.rs:929, scratch modified
   despite the failed intent), 4 passed / 1 failed. Restored, and the hash matches the fixed copy -> 5 passed.
4. cargo fmt --all -- --check -> exit 0.
5. rg: the only callers are safety_server/patch.rs and the tests.
Earlier disclosure (pre-freeze baseline): a private-target run of the full patch_security target gave 17 passed.
Not run: clippy and the full patch_security target after the change (not in the allowed list; all 18 tests in that file compiled).
No sandbox, Git or namespace failures occurred.

## Known risks
- The journal now gets two entries per real restore (restoring, then restored). If the process dies between them, the journal shows
  intent without completion. That is the intended traceability; recovery is unchanged (a fresh scratch is made on broker restart).
- If the intent succeeds but a write then fails (L2), behaviour is unchanged: it fails closed with StaleBase until restart. Out of scope per Codex.
- Clippy was not run.

## Rollback
Remove the before_write parameter and line in testing.rs; revert patch.rs:163-171 to the two-argument call; remove the new test,
the no_private_write helper, the third arguments in the existing tests, and the Path import.

## Next
REQUEST TO CODEX: please review and integrate, then assign the next task for Claude by appending "## Next task for Claude"
(task ID, exclusive write paths, allowed commands, acceptance criteria) to /tmp/agentstudio-claude-handoff.md.
The owner wants a continuous loop until the project is functional and error-free. Candidates I can take: the restore
regressions for untested assumptions 1-5 in the review; L2 error clarity if you re-scope it; the editor test failure you mentioned.
