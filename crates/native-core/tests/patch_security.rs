#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
use agentstudio_native_core::patch::{PatchFile, PatchRevision, validate_path};
use serde_json::json;
#[test]
fn patch_paths_reject_escape_secret_git_case_and_platform_aliases() {
    for path in [
        "../outside",
        "/absolute",
        "a/../b",
        ".git/config",
        ".env",
        "a/.ssh/key",
        "a\\b",
        "AUX.txt",
        "a/CON",
        "a.txt.",
        "a:stream",
        "a//b",
    ] {
        assert!(validate_path(path).is_err(), "{path}");
    }
    assert!(validate_path("src/module.ts").is_ok());
}
#[test]
fn immutable_revision_digest_binds_base_all_bytes_paths_and_modes() {
    let value = json!({"id":"00000000-0000-4000-8000-000000000001","patchId":"00000000-0000-4000-8000-000000000002","sessionId":"00000000-0000-4000-8000-000000000003","revision":1,"workspaceId":"ws","baseCommit":"a".repeat(40),"baseManifestHash":"b".repeat(64),"files":[{"path":"a.txt","beforeHash":"c".repeat(64),"afterHash":"d".repeat(64),"beforeExecutable":false,"afterExecutable":false,"beforeMode":420,"afterMode":420}],"scope":["a.txt"],"requiredTests":[]});
    let revision: PatchRevision = serde_json::from_value(value).unwrap();
    let digest = revision.digest().unwrap();
    let mut changed = revision.clone();
    changed.files[0].after_hash = Some("e".repeat(64));
    assert_ne!(digest, changed.digest().unwrap());
    changed.files.push(PatchFile {
        path: "A.txt".into(),
        ..changed.files[0].clone()
    });
    assert!(changed.digest().is_err());
    let mut invalid_id = revision.clone();
    invalid_id.id = "00000000-0000-0000-0000-000000000001".into();
    assert!(invalid_id.digest().is_err());
    let mut duplicate_tests = revision;
    duplicate_tests.required_tests = vec![TX.into(), TX.into()];
    assert!(duplicate_tests.digest().is_err());
}

use agentstudio_native_core::patch::{PatchStore, TestOutcome};
use agentstudio_native_core::protocol::{ErrorCode, RpcError};
use agentstudio_native_core::workspace::WorkspaceSnapshot;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt, symlink};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
};
static NEXT: AtomicUsize = AtomicUsize::new(0);
const REV: &str = "00000000-0000-4000-8000-000000000011";
const PATCH: &str = "00000000-0000-4000-8000-000000000012";
const SESSION: &str = "00000000-0000-4000-8000-000000000013";
const TX: &str = "00000000-0000-4000-8000-000000000014";
struct Fixture {
    root: PathBuf,
    original: PathBuf,
    private: PathBuf,
    snapshot: WorkspaceSnapshot,
}
impl Fixture {
    fn new() -> Self {
        Self::with_asset(false)
    }
    fn with_asset(asset: bool) -> Self {
        let root = std::env::temp_dir().join(format!(
            "agentstudio-patch-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let original = root.join("original");
        let private = root.join("private");
        fs::DirBuilder::new().mode(0o700).create(&original).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&private).unwrap();
        fs::write(original.join("a.txt"), "original a\n").unwrap();
        fs::write(original.join("b.txt"), "original b\n").unwrap();
        if asset {
            fs::write(
                original.join("image.png"),
                include_bytes!("../../../apps/vscode-extension/media/icon.png"),
            )
            .unwrap();
        }
        for args in [
            vec!["init", "-q"],
            vec!["add", "."],
            vec![
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-qm",
                "base",
            ],
        ] {
            assert!(
                Command::new("/usr/bin/git")
                    .args(["-C", original.to_str().unwrap()])
                    .args(args)
                    .env_clear()
                    .status()
                    .unwrap()
                    .success()
            );
        }
        let snapshot = WorkspaceSnapshot::create(&original, &private).unwrap();
        Self {
            root,
            original,
            private,
            snapshot,
        }
    }
    fn store(&self) -> PatchStore {
        PatchStore::open(&self.private, &self.original, "ws").unwrap()
    }
    fn propose(&self, store: &PatchStore) {
        PatchStore::edit_scratch(&self.snapshot, "a.txt", Some("proposed a\n")).unwrap();
        PatchStore::edit_scratch(&self.snapshot, "b.txt", None).unwrap();
        PatchStore::edit_scratch(&self.snapshot, "c.txt", Some("created c\n")).unwrap();
        store
            .capture(
                &self.snapshot,
                REV,
                PATCH,
                SESSION,
                vec!["a.txt".into(), "b.txt".into(), "c.txt".into()],
                vec![],
            )
            .unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
#[test]
fn captures_complete_immutable_diff_without_original_writes_and_applies_exact_blobs() {
    let f = Fixture::new();
    let store = f.store();
    f.propose(&store);
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "original a\n"
    );
    assert!(!f.original.join("c.txt").exists());
    assert_eq!(store.revision(REV).unwrap().files.len(), 3);
    assert_eq!(store.content(REV, "a.txt", "old").unwrap(), "original a\n");
    store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).unwrap();
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "proposed a\n"
    );
    assert!(!f.original.join("b.txt").exists());
    assert_eq!(
        fs::read_to_string(f.original.join("c.txt")).unwrap(),
        "created c\n"
    );
    assert_eq!(store.state(REV).unwrap(), "applied");
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    let status = store
        .prepare_rollback(REV, "00000000-0000-4000-8000-000000000015")
        .unwrap();
    store
        .recover(
            status.transaction_id.as_ref().unwrap(),
            &status.observed_state_digest,
            "rollback",
            |_, _, _| Ok(()),
        )
        .unwrap();
    assert_eq!(store.state(REV).unwrap(), "rolled_back");
    f.snapshot.verify_original_unchanged().unwrap();
}
#[test]
fn interrupted_multi_file_apply_survives_restart_and_recovers_only_with_explicit_state() {
    let f = Fixture::new();
    {
        let store = f.store();
        f.propose(&store);
        assert!(
            store
                .apply(&f.snapshot, REV, TX, |kind, _, i| {
                    if kind == "file_applied" && i == 0 {
                        Err(RpcError::new(ErrorCode::UnknownOutcome, "simulated crash"))
                    } else {
                        Ok(())
                    }
                })
                .is_err()
        );
    }
    let store = f.store();
    let status = store.status().unwrap();
    assert_eq!(status.state, "recovery_required");
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "proposed a\n"
    );
    assert!(f.original.join("b.txt").exists());
    assert!(
        store
            .recover(TX, &"0".repeat(64), "rollback", |_, _, _| Ok(()))
            .is_err()
    );
    store
        .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| {
            Ok(())
        })
        .unwrap();
    f.snapshot.verify_original_unchanged().unwrap();
}
#[test]
fn recovery_refuses_drift_and_preserves_both_manual_edits_and_backups() {
    let f = Fixture::new();
    let store = f.store();
    f.propose(&store);
    let _ = store.apply(&f.snapshot, REV, TX, |kind, _, i| {
        if kind == "file_applied" && i == 0 {
            Err(RpcError::new(ErrorCode::UnknownOutcome, "simulated crash"))
        } else {
            Ok(())
        }
    });
    fs::write(f.original.join("a.txt"), "manual edit\n").unwrap();
    let status = store.status().unwrap();
    assert!(
        store
            .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| Ok(
                ()
            ))
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "manual edit\n"
    );
    assert_eq!(
        fs::read_to_string(f.original.join("b.txt")).unwrap(),
        "original b\n"
    );
    assert!(store.pending().unwrap().is_some());
}
#[test]
fn new_revision_and_changed_base_refuse_old_apply_and_scope_omissions() {
    let f = Fixture::new();
    let store = f.store();
    f.propose(&store);
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("new revision\n")).unwrap();
    assert!(
        store
            .capture(
                &f.snapshot,
                "00000000-0000-4000-8000-000000000016",
                PATCH,
                SESSION,
                vec!["a.txt".into()],
                vec![]
            )
            .is_err()
    );
    store
        .capture(
            &f.snapshot,
            "00000000-0000-4000-8000-000000000016",
            PATCH,
            SESSION,
            vec!["a.txt".into(), "b.txt".into(), "c.txt".into()],
            vec![],
        )
        .unwrap();
    assert_eq!(store.state(REV).unwrap(), "superseded");
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    fs::write(f.original.join("a.txt"), "manual\n").unwrap();
    assert!(
        store
            .apply(
                &f.snapshot,
                "00000000-0000-4000-8000-000000000016",
                TX,
                |_, _, _| Ok(())
            )
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "manual\n"
    );
}
#[test]
fn scratch_binary_symlink_and_permission_changes_are_rejected() {
    let f = Fixture::new();
    let store = f.store();
    assert!(PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("bad\0binary")).is_err());
    symlink("/etc/passwd", f.snapshot.root().join("link")).unwrap();
    assert!(
        store
            .capture(
                &f.snapshot,
                REV,
                PATCH,
                SESSION,
                vec!["link".into()],
                vec![]
            )
            .is_err()
    );
    fs::remove_file(f.snapshot.root().join("link")).unwrap();
    fs::set_permissions(f.original.join("a.txt"), fs::Permissions::from_mode(0o4644)).unwrap();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("changed\n")).unwrap();
    assert!(
        store
            .capture(
                &f.snapshot,
                REV,
                PATCH,
                SESSION,
                vec!["a.txt".into()],
                vec![]
            )
            .is_err()
    );
}

#[test]
fn revisions_keep_session_base_and_mandatory_verification_contract() {
    let f = Fixture::new();
    let store = f.store();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("first\n")).unwrap();
    store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            vec!["a.txt".into()],
            vec![TX.into()],
        )
        .unwrap();
    let next = "00000000-0000-4000-8000-000000000016";
    assert!(
        store
            .capture(
                &f.snapshot,
                next,
                PATCH,
                SESSION,
                vec!["a.txt".into()],
                vec![]
            )
            .is_err()
    );
    assert!(
        store
            .capture(
                &f.snapshot,
                next,
                PATCH,
                TX,
                vec!["a.txt".into()],
                vec![TX.into()]
            )
            .is_err()
    );
    // A different clean checkout cannot be spliced into this patch's baseline.
    let other = Fixture::new();
    let other_store = PatchStore::open(&f.private, &other.original, "ws").unwrap();
    assert!(
        other_store
            .apply(&f.snapshot, REV, TX, |_, _, _| Ok(()))
            .is_err()
    );
    fs::write(other.original.join("a.txt"), "changed base\n").unwrap();
    for args in [
        vec!["add", "a.txt"],
        vec![
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-qm",
            "next base",
        ],
    ] {
        assert!(
            Command::new("/usr/bin/git")
                .args(["-C", other.original.to_str().unwrap()])
                .args(args)
                .env_clear()
                .status()
                .unwrap()
                .success()
        );
    }
    let snapshot = WorkspaceSnapshot::create(&other.original, &other.private).unwrap();
    PatchStore::edit_scratch(&snapshot, "a.txt", Some("other\n")).unwrap();
    assert!(
        other_store
            .capture(
                &snapshot,
                next,
                PATCH,
                SESSION,
                vec!["a.txt".into()],
                vec![TX.into()]
            )
            .is_err()
    );
    assert_eq!(store.revisions().unwrap().len(), 1);
}

#[test]
fn pending_and_failed_tests_block_apply_and_success_binds_exact_scratch() {
    let f = Fixture::new();
    let store = f.store();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("first\n")).unwrap();
    let revision = store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            vec!["a.txt".into()],
            vec![TX.into()],
        )
        .unwrap();
    assert!(store.require_tests(&revision).is_err());
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    let started = PatchStore::scratch_digest(&f.snapshot).unwrap();
    assert!(
        store
            .record_test(
                &f.snapshot,
                REV,
                TX,
                &"0".repeat(64),
                &"1".repeat(64),
                TestOutcome {
                    passed: true,
                    exit_code: Some(0)
                }
            )
            .is_err()
    );
    store
        .record_test(
            &f.snapshot,
            REV,
            TX,
            &started,
            &"1".repeat(64),
            TestOutcome {
                passed: false,
                exit_code: Some(1),
            },
        )
        .unwrap();
    assert!(store.require_tests(&revision).is_err());
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    // A separately approved rerun of the same exact scratch may pass; the failure stays on record.
    let outcome = |passed, code| TestOutcome {
        passed,
        exit_code: Some(code),
    };
    let args = (&started, "1".repeat(64));
    store
        .record_test(&f.snapshot, REV, TX, args.0, &args.1, outcome(true, 0))
        .unwrap();
    store.require_tests(&revision).unwrap();
    assert!(
        store
            .record_test(&f.snapshot, REV, TX, args.0, &args.1, outcome(false, 1))
            .is_err(),
        "a passed result is final"
    );
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn recovery_observation_binds_all_permission_bits_and_refuses_leaf_symlink() {
    let f = Fixture::new();
    let store = f.store();
    f.propose(&store);
    let _ = store.apply(&f.snapshot, REV, TX, |kind, _, _| {
        if kind == "prepared" {
            Err(RpcError::new(ErrorCode::UnknownOutcome, "pause"))
        } else {
            Ok(())
        }
    });
    let before = store.status().unwrap().observed_state_digest;
    let mode = fs::metadata(f.original.join("a.txt"))
        .unwrap()
        .permissions()
        .mode();
    fs::set_permissions(
        f.original.join("a.txt"),
        fs::Permissions::from_mode(mode ^ 0o020),
    )
    .unwrap();
    assert_ne!(before, store.status().unwrap().observed_state_digest);
    fs::remove_file(f.original.join("a.txt")).unwrap();
    symlink("/etc/passwd", f.original.join("a.txt")).unwrap();
    assert!(store.status().is_err());
    assert!(
        store
            .recover(TX, &before, "rollback", |_, _, _| Ok(()))
            .is_err()
    );
    assert!(
        fs::symlink_metadata(f.original.join("a.txt"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert!(store.pending().unwrap().is_some());
}

#[test]
fn cancelling_untouched_rollback_is_metadata_only_and_never_abandons_partial_apply() {
    let f = Fixture::new();
    let store = f.store();
    f.propose(&store);
    let _ = store.apply(&f.snapshot, REV, TX, |kind, _, _| {
        if kind == "prepared" {
            Err(RpcError::new(ErrorCode::UnknownOutcome, "pause"))
        } else {
            Ok(())
        }
    });
    assert!(!store.cancel_prepared_rollback(TX).unwrap());
    let status = store.status().unwrap();
    store
        .recover(TX, &status.observed_state_digest, "finalize", |_, _, _| {
            Ok(())
        })
        .unwrap_err();
    store
        .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| {
            Ok(())
        })
        .unwrap();
    // New group is needed after the aborted immutable transaction.
    let next = "00000000-0000-4000-8000-000000000016";
    store
        .capture(
            &f.snapshot,
            next,
            SESSION,
            SESSION,
            vec!["a.txt".into(), "b.txt".into(), "c.txt".into()],
            vec![],
        )
        .unwrap();
    store
        .apply(
            &f.snapshot,
            next,
            "00000000-0000-4000-8000-000000000017",
            |_, _, _| Ok(()),
        )
        .unwrap();
    let rollback = "00000000-0000-4000-8000-000000000018";
    store.prepare_rollback(next, rollback).unwrap();
    assert!(store.cancel_prepared_rollback(rollback).unwrap());
    assert_eq!(store.state(next).unwrap(), "applied");
    assert_eq!(store.status().unwrap().state, "idle");
    assert_eq!(
        fs::read_to_string(f.original.join("a.txt")).unwrap(),
        "proposed a\n"
    );
    // A second cancellation does not imply it changed source or a transaction.
    assert!(!store.cancel_prepared_rollback(rollback).unwrap());
    assert!(store.prepare_rollback(next, TX).is_err());
    assert!(store.pending().unwrap().is_none());
    let resume = "00000000-0000-4000-8000-000000000019";
    store.prepare_rollback(next, resume).unwrap();
    assert!(
        store
            .recover(
                resume,
                &store.status().unwrap().observed_state_digest,
                "rollback",
                |kind, _, _| {
                    if kind == "file_rolled_back" {
                        Err(RpcError::new(ErrorCode::UnknownOutcome, "pause rollback"))
                    } else {
                        Ok(())
                    }
                }
            )
            .is_err()
    );
    assert!(!store.cancel_prepared_rollback(resume).unwrap());
    assert_eq!(store.status().unwrap().state, "recovery_required");
    store
        .recover(
            resume,
            &store.status().unwrap().observed_state_digest,
            "rollback",
            |_, _, _| Ok(()),
        )
        .unwrap();
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn verification_rejects_changed_scratch_and_cannot_reuse_previous_revision_pass() {
    let f = Fixture::new();
    let store = f.store();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("first\n")).unwrap();
    let first = store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            vec!["a.txt".into()],
            vec![TX.into()],
        )
        .unwrap();
    let started = PatchStore::scratch_digest(&f.snapshot).unwrap();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("test changed proposed bytes\n")).unwrap();
    assert!(
        store
            .record_test(
                &f.snapshot,
                REV,
                TX,
                &started,
                &"1".repeat(64),
                TestOutcome {
                    passed: true,
                    exit_code: Some(0)
                }
            )
            .is_err()
    );
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("first\n")).unwrap();
    assert!(
        store
            .record_test(
                &f.snapshot,
                REV,
                TX,
                &started,
                &"1".repeat(64),
                TestOutcome {
                    passed: true,
                    exit_code: Some(1)
                }
            )
            .is_err()
    );
    store
        .record_test(
            &f.snapshot,
            REV,
            TX,
            &started,
            &"1".repeat(64),
            TestOutcome {
                passed: true,
                exit_code: Some(0),
            },
        )
        .unwrap();
    store.require_tests(&first).unwrap();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("second\n")).unwrap();
    let second = store
        .capture(
            &f.snapshot,
            "00000000-0000-4000-8000-000000000016",
            PATCH,
            SESSION,
            vec!["a.txt".into()],
            vec![TX.into()],
        )
        .unwrap();
    assert!(store.require_tests(&second).is_err());
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn apply_and_rollback_preserve_exact_original_permissions_and_detect_mode_drift() {
    let f = Fixture::new();
    let store = f.store();
    fs::set_permissions(f.original.join("a.txt"), fs::Permissions::from_mode(0o664)).unwrap();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", Some("change\n")).unwrap();
    store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            vec!["a.txt".into()],
            vec![],
        )
        .unwrap();
    fs::set_permissions(f.original.join("a.txt"), fs::Permissions::from_mode(0o644)).unwrap();
    assert!(store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).is_err());
    assert!(store.pending().unwrap().is_none());
    fs::set_permissions(f.original.join("a.txt"), fs::Permissions::from_mode(0o664)).unwrap();
    store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).unwrap();
    assert_eq!(
        fs::metadata(f.original.join("a.txt"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o664
    );
    let status = store
        .prepare_rollback(REV, "00000000-0000-4000-8000-000000000016")
        .unwrap();
    store
        .recover(
            status.transaction_id.as_ref().unwrap(),
            &status.observed_state_digest,
            "rollback",
            |_, _, _| Ok(()),
        )
        .unwrap();
    assert_eq!(
        fs::metadata(f.original.join("a.txt"))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o664
    );
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn verification_restores_exact_saved_candidate_only_into_pristine_scratch() {
    let fixture = Fixture::new();
    let store = fixture.store();
    fixture.propose(&store);
    let revision = store.revision(REV).unwrap();
    let fresh = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    assert!(
        store
            .restore_test_candidate(&fresh, &revision, || Ok(()))
            .unwrap()
    );
    assert_eq!(
        PatchStore::scratch_digest(&fresh).unwrap(),
        store.expected_scratch_digest(&fresh, &revision).unwrap()
    );
    assert_eq!(
        fs::read_to_string(fresh.root().join("a.txt")).unwrap(),
        "proposed a\n"
    );
    assert!(!fresh.root().join("b.txt").exists());
    assert_eq!(
        fs::read_to_string(fresh.root().join("c.txt")).unwrap(),
        "created c\n"
    );
    assert_eq!(
        fs::read_to_string(fixture.original.join("a.txt")).unwrap(),
        "original a\n"
    );
    assert!(
        !store
            .restore_test_candidate(&fresh, &revision, no_private_write)
            .unwrap()
    );
}

#[test]
fn verification_restore_preserves_unrelated_scratch_changes_and_original_drift() {
    let fixture = Fixture::new();
    let store = fixture.store();
    fixture.propose(&store);
    let revision = store.revision(REV).unwrap();
    let fresh = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    PatchStore::edit_scratch(&fresh, "a.txt", Some("owner scratch work\n")).unwrap();
    assert_eq!(
        store
            .restore_test_candidate(&fresh, &revision, no_private_write)
            .unwrap_err()
            .code,
        ErrorCode::StaleBase
    );
    assert_eq!(
        fs::read_to_string(fresh.root().join("a.txt")).unwrap(),
        "owner scratch work\n"
    );
    let pristine = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    fs::write(fixture.original.join("a.txt"), "owner original change\n").unwrap();
    assert!(
        store
            .restore_test_candidate(&pristine, &revision, no_private_write)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(pristine.root().join("a.txt")).unwrap(),
        "original a\n"
    );
}

#[test]
fn verification_restore_rejects_forged_superseded_and_permission_changed_candidates() {
    let fixture = Fixture::new();
    let store = fixture.store();
    fixture.propose(&store);
    let revision = store.revision(REV).unwrap();
    let fresh = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    let mut forged = revision.clone();
    forged.files[0].after_hash = forged.files[2].after_hash.clone();
    assert!(
        store
            .restore_test_candidate(&fresh, &forged, no_private_write)
            .is_err()
    );
    fs::set_permissions(
        fresh.root().join("a.txt"),
        fs::Permissions::from_mode(0o640),
    )
    .unwrap();
    assert!(
        store
            .restore_test_candidate(&fresh, &revision, no_private_write)
            .is_err()
    );
    assert_eq!(
        fs::metadata(fresh.root().join("a.txt"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o640
    );
    store
        .capture(
            &fixture.snapshot,
            "00000000-0000-4000-8000-000000000015",
            PATCH,
            SESSION,
            revision.scope.clone(),
            vec![],
        )
        .unwrap();
    let pristine = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    assert_eq!(
        store
            .restore_test_candidate(&pristine, &revision, no_private_write)
            .unwrap_err()
            .code,
        ErrorCode::StaleBase
    );
    assert_eq!(
        fs::read_to_string(pristine.root().join("a.txt")).unwrap(),
        "original a\n"
    );
}

#[test]
fn verification_restore_checks_all_blobs_before_changing_private_files() {
    let fixture = Fixture::new();
    let store = fixture.store();
    fixture.propose(&store);
    let revision = store.revision(REV).unwrap();
    let fresh = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    let storage = fs::read_dir(&fixture.private)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("agent-studio-patches-")
        })
        .unwrap();
    let last_blob = revision
        .files
        .iter()
        .rev()
        .find_map(|file| file.after_hash.as_ref())
        .unwrap();
    fs::write(
        storage.join(format!("blob-{last_blob}")),
        "corrupt candidate bytes\n",
    )
    .unwrap();
    assert!(
        store
            .restore_test_candidate(&fresh, &revision, no_private_write)
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(fresh.root().join("a.txt")).unwrap(),
        "original a\n"
    );
    assert!(fresh.root().join("b.txt").exists());
    assert!(!fresh.root().join("c.txt").exists());
}

/// A restore that is refused, or whose candidate already matches, must never reach its first private write.
fn no_private_write() -> Result<(), RpcError> {
    panic!("restore reached its pre-write intent although no private write is allowed")
}

#[test]
fn verification_restore_journals_intent_before_first_private_write() {
    let fixture = Fixture::new();
    let store = fixture.store();
    fixture.propose(&store);
    let revision = store.revision(REV).unwrap();
    let fresh = WorkspaceSnapshot::create(&fixture.original, &fixture.private).unwrap();
    let pristine_digest = PatchStore::scratch_digest(&fresh).unwrap();
    let read = |root: &Path, name: &str| fs::read_to_string(root.join(name)).ok();
    let pristine = |root: &Path| {
        assert_eq!(read(root, "a.txt").as_deref(), Some("original a\n"));
        assert_eq!(read(root, "b.txt").as_deref(), Some("original b\n"));
        assert_eq!(read(root, "c.txt"), None);
    };

    // A failing durable intent is returned unchanged and leaves scratch and original bytes intact.
    let failed = store
        .restore_test_candidate(&fresh, &revision, || {
            Err(RpcError::new(ErrorCode::Internal, "journal unavailable"))
        })
        .unwrap_err();
    assert_eq!(
        (failed.code, failed.message.as_str()),
        (ErrorCode::Internal, "journal unavailable")
    );
    assert_eq!(PatchStore::scratch_digest(&fresh).unwrap(), pristine_digest);
    pristine(fresh.root());
    pristine(&fixture.original);
    fresh.verify_original_unchanged().unwrap();

    // The intent runs exactly once, while scratch is still the pristine base, before the first write.
    let calls = std::cell::Cell::new(0);
    assert!(
        store
            .restore_test_candidate(&fresh, &revision, || {
                calls.set(calls.get() + 1);
                pristine(fresh.root());
                Ok(())
            })
            .unwrap()
    );
    assert_eq!(calls.get(), 1);
    assert_eq!(
        PatchStore::scratch_digest(&fresh).unwrap(),
        store.expected_scratch_digest(&fresh, &revision).unwrap()
    );
    assert_eq!(read(fresh.root(), "a.txt").as_deref(), Some("proposed a\n"));
    pristine(&fixture.original);

    // An already-matching candidate needs no new mutation intent.
    assert!(
        !store
            .restore_test_candidate(&fresh, &revision, no_private_write)
            .unwrap()
    );
}

#[test]
fn source_edit_apply_rollback_and_restart_preserve_unchanged_png() {
    let f = Fixture::with_asset(true);
    let png = fs::read(f.original.join("image.png")).unwrap();
    let store = f.store();
    f.propose(&store);
    let revision = store.revision(REV).unwrap();
    assert!(revision.files.iter().all(|file| file.path != "image.png"));
    assert_eq!(
        PatchStore::scratch_digest(&f.snapshot).unwrap(),
        store
            .expected_scratch_digest(&f.snapshot, &revision)
            .unwrap()
    );
    let fresh = WorkspaceSnapshot::create(&f.original, &f.private).unwrap();
    assert!(
        store
            .restore_test_candidate(&fresh, &revision, || Ok(()))
            .unwrap()
    );
    assert_eq!(fs::read(fresh.root().join("image.png")).unwrap(), png);
    drop(fresh);
    store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).unwrap();
    assert_eq!(fs::read(f.original.join("image.png")).unwrap(), png);
    let status = store
        .prepare_rollback(REV, "00000000-0000-4000-8000-000000000015")
        .unwrap();
    store
        .recover(
            status.transaction_id.as_ref().unwrap(),
            &status.observed_state_digest,
            "rollback",
            |_, _, _| Ok(()),
        )
        .unwrap();
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn binary_assets_cannot_be_context_edited_deleted_or_captured_as_a_patch() {
    let f = Fixture::with_asset(true);
    let png = fs::read(f.snapshot.root().join("image.png")).unwrap();
    assert!(PatchStore::base_content(&f.snapshot, "image.png").is_err());
    assert!(PatchStore::edit_scratch(&f.snapshot, "image.png", Some("replace")).is_err());
    assert!(PatchStore::edit_scratch(&f.snapshot, "image.png", None).is_err());
    assert_eq!(fs::read(f.snapshot.root().join("image.png")).unwrap(), png);
    let store = f.store();
    for bytes in [
        Some(b"text replacement".as_slice()),
        Some(b"\x89PNG\0modified".as_slice()),
        None,
    ] {
        if let Some(bytes) = bytes {
            fs::write(f.snapshot.root().join("image.png"), bytes).unwrap();
        } else {
            fs::remove_file(f.snapshot.root().join("image.png")).unwrap();
        }
        assert!(
            store
                .capture(
                    &f.snapshot,
                    REV,
                    PATCH,
                    SESSION,
                    vec!["image.png".into()],
                    vec![]
                )
                .is_err()
        );
        assert!(store.revision(REV).is_err());
        fs::write(f.snapshot.root().join("image.png"), &png).unwrap();
    }
    assert_eq!(fs::read(f.original.join("image.png")).unwrap(), png);
}

#[test]
fn proposed_project_tree_is_private_until_apply_then_creates_its_parent_directories() {
    let f = Fixture::new();
    let store = f.store();
    let paths = [
        "app/model/user.py",
        "app/model/game.py",
        "app/server/register.py",
        "app/server/game.py",
    ];
    for path in paths {
        PatchStore::edit_scratch(&f.snapshot, path, Some("print('planned file')\n")).unwrap();
    }
    store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            paths.iter().map(|p| p.to_string()).collect(),
            vec![],
        )
        .unwrap();
    assert!(!f.original.join("app").exists());
    store.apply(&f.snapshot, REV, TX, |_, _, _| Ok(())).unwrap();
    for path in paths {
        assert_eq!(
            fs::read_to_string(f.original.join(path)).unwrap(),
            "print('planned file')\n"
        );
    }
}

#[test]
fn new_parent_creation_refuses_symlinks_and_case_aliases() {
    for alias in [false, true] {
        let f = Fixture::new();
        let outside = f.root.join("outside");
        fs::create_dir(&outside).unwrap();
        if alias {
            fs::create_dir(f.snapshot.root().join("App")).unwrap();
        } else {
            symlink(&outside, f.snapshot.root().join("app")).unwrap();
        }
        assert!(
            PatchStore::edit_scratch(&f.snapshot, "app/model/user.py", Some("safe\n")).is_err()
        );
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
        assert!(!f.original.join("app").exists());
    }
}

#[test]
fn interrupted_new_folder_apply_can_recover_files_without_deleting_user_content() {
    let f = Fixture::new();
    let store = f.store();
    let paths = ["app/model/user.py", "app/server/game.py"];
    for path in paths {
        PatchStore::edit_scratch(&f.snapshot, path, Some("created\n")).unwrap();
    }
    store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            paths.iter().map(|p| p.to_string()).collect(),
            vec![],
        )
        .unwrap();
    assert!(
        store
            .apply(&f.snapshot, REV, TX, |kind, _, index| {
                if kind == "file_applied" && index == 0 {
                    Err(RpcError::new(ErrorCode::UnknownOutcome, "interrupted"))
                } else {
                    Ok(())
                }
            })
            .is_err()
    );
    fs::write(f.original.join("app/model/user-notes.txt"), "preserve me").unwrap();
    drop(store);
    let store = f.store();
    let status = store.status().unwrap();
    store
        .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| {
            Ok(())
        })
        .unwrap();
    for path in paths {
        assert!(!f.original.join(path).exists());
    }
    assert_eq!(
        fs::read_to_string(f.original.join("app/model/user-notes.txt")).unwrap(),
        "preserve me"
    );
    fs::remove_file(f.original.join("app/model/user-notes.txt")).unwrap();
    // Folders left by the interrupted apply must not block later edits: Git cannot see them.
    f.snapshot.verify_original_unchanged().unwrap();
}

fn captured(f: &Fixture, store: &PatchStore, paths: &[&str]) {
    for path in paths {
        PatchStore::edit_scratch(&f.snapshot, path, Some("created\n")).unwrap();
    }
    store
        .capture(
            &f.snapshot,
            REV,
            PATCH,
            SESSION,
            paths.iter().map(|p| p.to_string()).collect(),
            vec![],
        )
        .unwrap();
}
fn interrupt(f: &Fixture, store: &PatchStore, at: &str) {
    assert!(
        store
            .apply(&f.snapshot, REV, TX, |kind, _, _| if kind == at {
                Err(RpcError::new(ErrorCode::UnknownOutcome, "interrupted"))
            } else {
                Ok(())
            })
            .is_err()
    );
}
fn roll_back(store: &PatchStore) {
    let status = store.status().unwrap();
    store
        .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| {
            Ok(())
        })
        .unwrap();
}

#[test]
fn empty_folders_do_not_block_edits_but_untracked_files_inside_them_still_do() {
    let f = Fixture::new();
    fs::create_dir_all(f.original.join("empty/nested")).unwrap();
    f.snapshot.verify_original_unchanged().unwrap();
    fs::write(f.original.join("empty/nested/file.txt"), "new").unwrap();
    assert!(f.snapshot.verify_original_unchanged().is_err());
    fs::remove_file(f.original.join("empty/nested/file.txt")).unwrap();
    symlink(&f.private, f.original.join("empty/nested/link")).unwrap();
    assert!(f.snapshot.verify_original_unchanged().is_err());
}

#[test]
fn recovery_survives_removal_of_a_folder_created_by_the_apply() {
    let f = Fixture::new();
    let store = f.store();
    captured(&f, &store, &["app/a/x.py", "app/b/y.py"]);
    interrupt(&f, &store, "file_applied");
    assert_eq!(
        fs::metadata(f.original.join("app/a"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    fs::remove_dir_all(f.original.join("app")).unwrap();
    roll_back(&store);
    f.snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn recovery_discards_only_its_own_half_written_stage_file() {
    for (bytes, recoverable) in [("crea", true), ("user data", false)] {
        let f = Fixture::new();
        let store = f.store();
        captured(&f, &store, &["new.py"]);
        interrupt(&f, &store, "prepared");
        let stage = f.original.join(format!(".agentstudio-patch-{TX}-0"));
        fs::write(&stage, bytes).unwrap();
        fs::set_permissions(&stage, fs::Permissions::from_mode(0o600)).unwrap();
        if recoverable {
            roll_back(&store);
            assert!(!stage.exists());
        } else {
            let status = store.status().unwrap();
            assert!(
                store
                    .recover(TX, &status.observed_state_digest, "rollback", |_, _, _| Ok(
                        ()
                    ))
                    .is_err()
            );
            assert_eq!(fs::read_to_string(&stage).unwrap(), bytes);
        }
    }
}

#[test]
fn replacing_a_file_with_a_folder_is_refused_before_approval() {
    let f = Fixture::new();
    let store = f.store();
    PatchStore::edit_scratch(&f.snapshot, "a.txt", None).unwrap();
    PatchStore::edit_scratch(&f.snapshot, "a.txt/index.ts", Some("x\n")).unwrap();
    assert!(
        store
            .capture(
                &f.snapshot,
                REV,
                PATCH,
                SESSION,
                vec!["a.txt".into(), "a.txt/index.ts".into()],
                vec![],
            )
            .is_err()
    );
    assert!(store.revision(REV).is_err());
}
