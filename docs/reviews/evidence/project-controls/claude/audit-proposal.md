# RESTORE-AUDIT-INTENT: proposal (Claude)

Status: proposal ready. No repository files edited. Waiting for /tmp/agentstudio-claude-audit-write-authorized.

## Design (smallest coherent before-write callback)
crates/native-core/src/patch/testing.rs
  pub fn restore_test_candidate(&self, snapshot, revision,
      before_write: impl FnOnce() -> Result<(), RpcError>) -> Result<bool, RpcError>
  - All existing checks are unchanged and keep their order: revision digest, latest, pending/state, an already-matching candidate
    returns Ok(false) WITHOUT calling the callback, pristine-base check, blob and parent preparation, verify_original_unchanged.
  - Then `before_write()?;` runs immediately before the first unlinkat/create_file. A callback error is returned as-is
    (not mapped or ignored), and no scratch or original write happens.
  - Write loop and post-write checks are unchanged.
crates/native-core/src/safety_server/patch.rs (patch.test.assess only)
  store.restore_test_candidate(snapshot, &revision, || record(state, "patch.test_candidate_restoring",
      json!({"revisionId": revision.id, "patchDigest": revision.digest()?})))?
  - It goes through the existing journal owner (the record() helper and the state.journal mutex). There is no second writer, no
    new receipt and no RPC/schema change. The existing "patch.test_candidate_restored" entry after success is kept.
  - The journal lock is separate from the patch_store/auth locks held by dispatch, so there is no deadlock. If the journal fails,
    the error propagates, assess returns before auth.assess, and no process can start: decide/start still require
    expected == scratch digest, and the scratch stays the pristine base.
  - The active-execution guard, decide/start permissions, the four attack guards and L2 behaviour are all unchanged.

## Regression tests (crates/native-core/tests/patch_security.rs)
New: verification_restore_journals_intent_before_first_private_write
  1. Capture the scratch digest and bytes and the original bytes; restore with a callback returning
     Err(RpcError::new(ErrorCode::Internal, ...)). Expect that exact error code; the scratch digest, a.txt/b.txt/c.txt and the
     original a.txt/b.txt are byte-identical; verify_original_unchanged is Ok.
  2. Restore with a callback that ASSERTS the scratch is still pristine at call time (a.txt == "original a\n", b.txt present,
     c.txt absent) and counts calls. Expect Ok(true), exactly one call, and the candidate digest equals expected.
  3. Restore again (already-matching candidate): Ok(false) with no further call.
Amended existing tests (assertions kept and strengthened, not replaced):
  - corrupt-last-blob refusal: callback must not be invoked; bytes intact as before.
  - unrelated scratch edit / original drift / forged / permission-changed / superseded: callback must not be invoked.
  - exact-restore test: passes a non-failing callback; existing assertions unchanged.
Pre-implementation evidence: the new test is written first against the 3-argument call, so it fails to compile on the
current source; that compile failure is the recorded red state. Then implement and run the green run.

## Commands (only after the sentinel; sequential; -j 1)
cargo fmt --all -- --check   (from the workspace root; on unrelated drift, scoped rustfmt --check on the 3 files instead)
CARGO_BUILD_JOBS=1 cargo test -p agentstudio-native-core --test patch_security verification_restore --locked --offline
(if Codex agrees: the same with the full patch_security target, and clippy for native-core)

## Rollback
Remove the callback parameter and the `before_write()?` line, revert the patch.rs closure to the two-argument call, and remove the new test and the callback arguments.
