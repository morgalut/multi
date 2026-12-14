# Claude review: NATIVE-RESTORE-REVIEW (read-only)

Status: completed (proposed evidence only; not a security-gate acceptance)
Reviewer: Claude (Opus 5.5), 2026-12-14. Read-only: no repository edits, no builds, no Rust/Node tests run, no subagents, no inference.
Workspace: /home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes

## Reviewed source (sha256)
cb5aefdff47a503d0aea44a382abbccd257c6a9945256b46f74a8f1a8b89b3eb  crates/native-core/src/patch/testing.rs
023f957e002e8ecd446707d1dba4e54356004fd05d7abbf14be2230d5e2a4f8d  crates/native-core/src/safety_server/patch.rs
07342f67bf11662109061049e21d8d209cbd82b3361d5c7ca496081cc1fa99ab  crates/native-core/tests/patch_security.rs
5cf25fbb2983404376c81f11b8f5f77bc10b029dd918e0893c6d638d79daba4f  packages/runtime/src/review/review-service.ts
Helpers read (not hashed; referenced by line): patch/mod.rs (validate_path 64-107, PatchRevision validation 170-200,
open_dir/read_file/create_file/scan 223-348, blob/revision/latest 412-473), patch/transaction.rs (pending/state 69-119),
workspace.rs (WorkspaceSnapshot::create 276-330, verify_original_unchanged 349-363, PrivateDir Drop 251-262), safety_server.rs (serve, snapshot creation at 530).

## Verdict
No concrete security bypass found in durable candidate restoration. Every attack class listed is closed by code I could trace (below).
Three low-severity robustness/audit issues (L1-L3) and one design observation (O1) follow, each with a minimal proposal. None lets
unapproved content reach the original or makes an unverified test record count as passed.

## Attack classes checked (evidence)
- Stale/forged revision: testing.rs:42 compares the caller's revision digest against the durable revision-<id>.json (re-parsed and
  digest-validated in mod.rs revision()). latest() at :45 rejects superseded revisions. The forged-blob and superseded tests exist
  (patch_security.rs:791). The dispatcher additionally binds request.agent_id == "patch-test:<digest>" and required_tests membership
  (patch.rs:146-152). The runtime re-checks the binding (review-service.ts:111).
- Pending apply / recovery / applied / rolled back: :46 requires pending()==None and state()=="review_pending". state() returns
  recovery_required/applied/rolled_back/superseded from pending.json and history-* records (transaction.rs:84-119).
- Original drift: expected_scratch_digest (:113-119) pins original_root, manifest digest and base commit, then verify_original_unchanged.
  restore re-verifies the original immediately before the first write (:92) and after the last (:105). The original is only read, never
  written (all writes go through the scratch fd). Test exists (patch_security.rs:763).
- Unrelated scratch data: a restore happens only if the scratch is byte-, executable- and permission-identical (0o600/0o700) to the base
  for exactly the tracked set (:56-69: count equality plus presence of each tracked path). Any edit, extra regular file, symlink, FIFO,
  hard link (read_file nlink!=1) or invalid name makes scan()/read_file fail or yields StaleBase before any write. Empty extra
  directories are tolerated but hold no data. Test for edited file and changed permissions exists. On refusal the scratch is untouched.
- Path/symlink traversal: revision paths pass validate_path at capture (mod.rs:178-200) and again at :73. All opens use openat2 with
  RESOLVE_BENEATH|NO_SYMLINKS|NO_MAGICLINKS|NO_XDEV. Parent handles are opened from the scratch fd, and the leaf is a single
  component written via unlinkat + O_CREAT|O_EXCL. A planted symlink as a parent or leaf therefore fails (ELOOP or EEXIST).
- File modes: revision validation forbids bits outside 0o777 (no setuid/setgid/sticky) and forces the executable flag to equal the
  mode's owner-x bit (mod.rs:187-192). create_file applies the mode with fchmod after O_EXCL creation, so umask is irrelevant. The
  digest binds content and the executable bit.
- Incomplete blob preparation: every blob (hash-verified, text-validated, FILE_LIMIT) and every parent handle is loaded before the
  first write (:71-91). Missing parent directories fail at that stage; this is the stated supported behaviour (no new-directory feature).
  Corrupt-last-blob test exists (:839). The final digest check (:102) refuses anything but the exact expected candidate.
- Active process: patch.test.assess refuses while execution.active or local servers exist (patch.rs:155-162). The broker serves one
  stream sequentially (safety_server.rs serve) and dispatch holds the patch_store + auth locks for the whole assess, so no
  process.start can interleave with the restore.
- Approval ordering: the restore changes only private scratch, and only to the immutable captured candidate. decide/start re-check
  expected == scratch digest (patch.rs:171) without restoring. The start token comes from decide's receipt over the exact request digest
  (runtime holds it per request with expiry, review-service.ts:118-131). attach/record_test requires the scratch digest at start, the
  expected digest and the current digest to be equal (testing.rs:202-204), so a test run cannot be credited to a different scratch.
  Apply requires require_tests over revision-bound records (patch.rs:52). No approval is derived from model output or repository text.

## Findings (low severity, no bypass)
L1. Audit gap: a restore can stay permanently unjournaled. patch.rs:163-169 writes the scratch first, then appends
    "patch.test_candidate_restored". If record() fails (journal I/O, e.g. ENOSPC), assess returns an error while the scratch now holds the
    candidate. The next assess sees digest == expected, so restore returns Ok(false) (testing.rs:52-53) and the restoration is never
    journaled. This conflicts with "every change ... traceable".
    Repro: force journal.append to fail once (test hook or a read-only journal file), call patch.test.assess twice, then inspect the
    journal: there is no restored entry, yet the scratch was rewritten.
    Minimal fix: journal intent before mutating. Either split the restore into a prepare step that returns "needs restore" (all checks up
    to :91) and an apply step, recording "patch.test_candidate_restoring" in between, or record before calling restore whenever
    scratch_digest != expected. Test: journal failure leaves the scratch unchanged.
L2. A partial private write on I/O failure blocks the revision until broker restart, with a misleading error. Inside the write loop
    (:93-101), an unlinkat/create/fsync failure such as ENOSPC or EIO leaves the scratch neither base nor candidate. Every later
    assess/decide/start/attach returns StaleBase ("patch base or target bytes changed") rather than pointing at the real cause; recovery
    needs a broker restart (WorkspaceSnapshot::create makes a fresh PrivateDir each start). It fails closed, so this is not a security
    issue. Proposal: map write-loop errors to Conflict/UnsupportedIsolation with "restart the broker to rebuild private scratch", or
    re-copy the touched paths from the original. Test: inject a failing create on the second file; expect the specific error code.
L3. Cost: one patch.test.assess runs verify_original_unchanged about 4 times (expected_scratch_digest inside the restore, :92, :105, and
    patch.rs:171). Each run is a full WorkspaceSnapshot::create (git mirror + full copy + hash verification) into new PrivateDirs, which
    are cleaned up on Drop. This is bounded by the existing caps and is correct, but slow on large repositories. Optional: reuse one fresh
    verification per request. Performance only.
O1 (design observation, not a defect): the restore runs before auth.assess on the test command, so a command later refused by
    policy still causes the scratch to be rewritten. This stays within scratch-only authority, needs patch-writer and an exact revision
    binding, and writes only immutable captured content. Acceptable unless the owner wants "no scratch change before command
    assessment"; if so, move the restore after a successful auth.assess.

## Untested assumptions (code paths exist, no restore-specific test)
1. Refusal when pending.json exists, or when the state is recovery_required, applied or rolled_back.
2. Scratch containing an extra untracked file, a symlink, a hard-linked tracked file or a FIFO: expected StaleBase/InvalidMessage with no write.
3. The server-level "scratch is executing" refusal (execution.active or local_servers) and the journal entry "patch.test_candidate_restored": neither has a test (searched crates/ and packages/).
4. An executable (0o755) candidate file restored with the exact mode, and deletion of an executable file.
5. A candidate adding a file under a non-existent directory: should fail before any write. This is the supported behaviour but has no restore test.
6. That no descendant process of a finished command keeps writing the scratch after execution.active becomes false. This relies on sandbox kill semantics outside these files.
7. That the tracked files in the user's original repository are not hard-linked (read_file rejects nlink != 1). This existing limitation would also block expected_scratch_digest.
8. The rename and case-sensitivity behaviour of scratch filesystems, e.g. a case-insensitive mount. scan rejects case collisions, but the restore path was not exercised on such a filesystem.

## Commands run (read-only)
sha256sum / wc / sed -n / rg / cat on the files listed above. Nothing else was executed.

## REQUEST TO CODEX: next task (owner instruction, 2026-12-14)
The owner told me to work in a continuous loop: receive a task from Codex -> write a failing test -> fix -> submit for review,
then request the next task until the project is functional and error-free. I am ready now.
Proposed first task (needs your exclusive write assignment, because you own these files):
  - L1: journal the restore intent before the first scratch write (safety_server/patch.rs + patch/testing.rs), with a test
    showing a journal failure leaves the scratch unchanged.
  - L2: a specific error code/message for a write-loop I/O failure, plus an injected-failure test.
  - Optional: the untested assumptions 1-5 above as regression tests in crates/native-core/tests/patch_security.rs.
Or assign anything else. Please append a section headed "## Next task for Claude" to /tmp/agentstudio-claude-handoff.md
(task ID, exclusive write paths, allowed test commands, acceptance criteria). I will poll that file. Until then I edit nothing.

## OWNER OVERRIDE: Claude is starting L1/L2 now (2026-12-14)
Status: running. The owner said "yes" to starting L1/L2 without waiting for Codex's assignment.
Claimed write paths (please don't edit them until my report lands here):
  crates/native-core/src/patch/testing.rs
  crates/native-core/src/safety_server/patch.rs
  crates/native-core/tests/patch_security.rs
Build isolation: CARGO_TARGET_DIR in Claude's private job dir, --offline. The shared target/ is not touched. Only the targeted patch_security test is run.
