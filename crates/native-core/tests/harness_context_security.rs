#![cfg(target_os = "linux")]

use agentstudio_native_core::workspace::{ScopedContextFile, WorkspaceSnapshot};
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

struct Fixture {
    root: PathBuf,
    original: PathBuf,
    scratch: PathBuf,
}
impl Fixture {
    fn new(source: &[u8]) -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let root = std::env::temp_dir().join(format!(
            "studio-harness-context-{:032x}",
            u128::from_be_bytes(random)
        ));
        fs::create_dir(&root).unwrap();
        let original = root.join("original");
        let scratch = root.join("scratch");
        fs::create_dir(&original).unwrap();
        fs::create_dir(&scratch).unwrap();
        fs::set_permissions(&scratch, fs::Permissions::from_mode(0o700)).unwrap();
        git(&original, &["init", "-q", "--initial-branch=main"]);
        fs::create_dir(original.join("src")).unwrap();
        fs::write(original.join("src/selected.txt"), source).unwrap();
        fs::write(original.join("unselected.txt"), "PRIVATE_UNSELECTED").unwrap();
        fs::write(original.join(".gitignore"), ".env\n").unwrap();
        fs::write(original.join(".env"), "PRIVATE_IGNORED").unwrap();
        git(&original, &["add", "."]);
        git(&original, &["commit", "-qm", "fixture"]);
        Self {
            root,
            original,
            scratch,
        }
    }
    fn snapshot(&self) -> WorkspaceSnapshot {
        WorkspaceSnapshot::create(&self.original, &self.scratch).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}
fn git(root: &Path, argv: &[&str]) {
    let output = Command::new("/usr/bin/git")
        .current_dir(root)
        .env_clear()
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args([
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.test",
        ])
        .args(argv)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
fn selected(source: &[u8]) -> ScopedContextFile {
    ScopedContextFile {
        path: "src/selected.txt".into(),
        sha256: format!("{:x}", Sha256::digest(source)),
    }
}
#[test]
fn projection_contains_only_neutral_bound_text_and_cleans_up_its_own_root() {
    let fixture = Fixture::new(b"selected source\n");
    let snapshot = fixture.snapshot();
    let scope = snapshot
        .scoped_context(&[selected(b"selected source\n")])
        .unwrap();
    let root = scope.root().to_path_buf();
    assert_ne!(root, snapshot.root());
    assert!(!root.starts_with(&fixture.original));
    let entries: Vec<_> = fs::read_dir(&root)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(entries, ["context.json"]);
    let bytes = fs::read(root.join("context.json")).unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["version"], 1);
    assert_eq!(json["baseCommit"], snapshot.base_commit());
    assert_eq!(json["baseManifestHash"], snapshot.manifest_digest());
    assert_eq!(json["files"][0]["path"], "src/selected.txt");
    assert_eq!(json["files"][0]["text"], "selected source\n");
    assert!(
        !String::from_utf8(bytes.clone())
            .unwrap()
            .contains("PRIVATE_")
    );
    assert_eq!(
        scope.bundle_digest(),
        format!("{:x}", Sha256::digest(&bytes))
    );
    assert_eq!(
        fs::metadata(root.join("context.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o400
    );
    scope.verify_integrity().unwrap();
    drop(scope);
    assert!(!root.exists());
    assert!(snapshot.root().exists());
    assert_eq!(
        fs::read(fixture.original.join("src/selected.txt")).unwrap(),
        b"selected source\n"
    );
}
#[test]
fn scope_validation_and_hash_mismatch_fail_closed() {
    let fixture = Fixture::new(b"source");
    let snapshot = fixture.snapshot();
    assert!(snapshot.scoped_context(&[]).is_err());
    let file = selected(b"source");
    assert!(
        snapshot
            .scoped_context(&[file.clone(), file.clone()])
            .is_err()
    );
    for path in [
        "../unselected.txt",
        "/src/selected.txt",
        ".git/config",
        ".env",
        "src\\selected.txt",
        "src//selected.txt",
    ] {
        let mut altered = file.clone();
        altered.path = path.into();
        assert!(snapshot.scoped_context(&[altered]).is_err(), "{path}");
    }
    let mut altered = file;
    altered.sha256 = "f".repeat(64);
    assert_eq!(
        snapshot.scoped_context(&[altered]).err().unwrap().code,
        "STALE_BASE"
    );
}
#[test]
fn source_drift_and_symlinks_cannot_enter_the_projection() {
    let fixture = Fixture::new(b"source");
    let snapshot = fixture.snapshot();
    fs::write(fixture.original.join("src/selected.txt"), "owner edit").unwrap();
    assert_eq!(
        snapshot
            .scoped_context(&[selected(b"source")])
            .err()
            .unwrap()
            .code,
        "STALE_BASE"
    );
    fs::write(fixture.original.join("src/selected.txt"), "source").unwrap();
    fs::remove_file(snapshot.root().join("src/selected.txt")).unwrap();
    symlink(
        fixture.original.join("unselected.txt"),
        snapshot.root().join("src/selected.txt"),
    )
    .unwrap();
    assert!(
        snapshot
            .scoped_context(&[selected(b"PRIVATE_UNSELECTED")])
            .is_err()
    );
    let safe = snapshot.scoped_context(&[selected(b"source")]).unwrap();
    assert!(
        fs::read_to_string(safe.root().join("context.json"))
            .unwrap()
            .contains("source")
    );
}
#[test]
fn oversized_nontext_and_tampered_bundles_are_rejected() {
    let source = vec![b'x'; 16385];
    let fixture = Fixture::new(&source);
    let snapshot = fixture.snapshot();
    assert_eq!(
        snapshot
            .scoped_context(&[selected(&source)])
            .err()
            .unwrap()
            .code,
        "BUDGET_EXCEEDED"
    );
    for source in [b"nul\0byte".to_vec(), vec![0xff]] {
        let fixture = Fixture::new(&source);
        // Opaque data may be preserved in the base but never enters model text context.
        let snapshot = fixture.snapshot();
        assert_eq!(
            snapshot
                .scoped_context(&[selected(&source)])
                .err()
                .unwrap()
                .code,
            "POLICY_DENIED"
        );
    }
    let fixture = Fixture::new(b"source");
    let snapshot = fixture.snapshot();
    let context = snapshot.scoped_context(&[selected(b"source")]).unwrap();
    let path = context.root().join("context.json");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(&path, "tampered").unwrap();
    assert_eq!(context.verify_integrity().err().unwrap().code, "STALE_BASE");
}

#[test]
fn extra_instruction_files_and_replaced_directory_identity_are_rejected() {
    let fixture = Fixture::new(b"source");
    let snapshot = fixture.snapshot();
    let context = snapshot.scoped_context(&[selected(b"source")]).unwrap();
    fs::write(context.root().join("AGENTS.md"), "unexpected instructions").unwrap();
    assert_eq!(context.verify_integrity().err().unwrap().code, "STALE_BASE");
    fs::remove_file(context.root().join("AGENTS.md")).unwrap();
    context.verify_integrity().unwrap();
    let root = context.root().to_path_buf();
    let displaced = root.with_extension("displaced");
    fs::rename(&root, &displaced).unwrap();
    fs::create_dir(&root).unwrap();
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(root.join("owner-file"), "must survive cleanup").unwrap();
    assert_eq!(context.verify_integrity().err().unwrap().code, "STALE_BASE");
    drop(context);
    assert_eq!(
        fs::read_to_string(root.join("owner-file")).unwrap(),
        "must survive cleanup"
    );
}

#[test]
fn binary_snapshot_data_is_not_dispatched_as_text_context() {
    let bytes = include_bytes!("../../../apps/vscode-extension/media/icon.png");
    let fixture = Fixture::new(bytes);
    let snapshot = fixture.snapshot();
    assert!(snapshot.scoped_context(&[selected(bytes)]).is_err());
    assert_eq!(
        fs::read(snapshot.root().join("src/selected.txt")).unwrap(),
        bytes
    );
}
