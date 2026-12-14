#![cfg(target_os = "linux")]

use agentstudio_native_core::workspace::WorkspaceSnapshot;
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
    fn new() -> Self {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let name = u128::from_ne_bytes(random);
        let root = std::env::temp_dir().join(format!("studio-snapshot-{name:032x}"));
        fs::create_dir(&root).unwrap();
        let original = root.join("original");
        let scratch = root.join("scratch");
        fs::create_dir(&original).unwrap();
        fs::create_dir(&scratch).unwrap();
        fs::set_permissions(&scratch, fs::Permissions::from_mode(0o700)).unwrap();
        git(&original, &["init", "-q", "--initial-branch=main"]);
        fs::create_dir(original.join("src")).unwrap();
        fs::write(original.join("src/main.txt"), "base\n").unwrap();
        fs::write(original.join(".gitignore"), "cache/\n").unwrap();
        git(&original, &["add", "."]);
        git(&original, &["commit", "-qm", "initial"]);
        Self {
            root,
            original,
            scratch,
        }
    }

    fn snapshot(
        &self,
    ) -> Result<WorkspaceSnapshot, agentstudio_native_core::workspace::WorkspaceError> {
        WorkspaceSnapshot::create(&self.original, &self.scratch)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn git(root: &Path, args: &[&str]) {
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
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn snapshot_is_independent_and_omits_ignored_files() {
    let repo = Fixture::new();
    fs::create_dir(repo.original.join("cache")).unwrap();
    fs::write(repo.original.join("cache/local"), "omitted").unwrap();
    let snapshot = repo.snapshot().unwrap();
    let next = repo.snapshot().unwrap();
    assert_eq!(snapshot.manifest_digest(), next.manifest_digest());
    assert_eq!(snapshot.base_commit(), next.base_commit());
    assert_eq!(snapshot.original_root(), repo.original);
    assert_ne!(snapshot.root(), next.root());
    assert_eq!(
        fs::metadata(snapshot.root()).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert!(!snapshot.root().join(".git").exists());
    assert!(!snapshot.root().join("cache").exists());
    fs::write(snapshot.root().join("src/main.txt"), "changed in scratch").unwrap();
    assert_eq!(
        fs::read(repo.original.join("src/main.txt")).unwrap(),
        b"base\n"
    );
    snapshot.verify_original_unchanged().unwrap();
}

#[test]
fn rejects_untracked_staged_and_unstaged_changes_and_detects_drift() {
    let repo = Fixture::new();
    let snapshot = repo.snapshot().unwrap();
    let untracked = repo.original.join("untracked");
    fs::write(&untracked, "untracked").unwrap();
    assert!(repo.snapshot().is_err());
    fs::remove_file(untracked).unwrap();

    fs::write(repo.original.join("src/main.txt"), "edit\n").unwrap();
    assert!(repo.snapshot().is_err());
    assert!(snapshot.verify_original_unchanged().is_err());
    git(&repo.original, &["add", "src/main.txt"]);
    assert!(repo.snapshot().is_err());
    git(&repo.original, &["commit", "-qm", "change"]);
    assert!(snapshot.verify_original_unchanged().is_err());
}

#[test]
fn rejects_symlink_roots_git_indirection_and_tracked_symlinks() {
    let repo = Fixture::new();
    let alias = repo.root.join("alias");
    symlink(&repo.original, &alias).unwrap();
    assert!(WorkspaceSnapshot::create(&alias, &repo.scratch).is_err());
    let indirect = repo.root.join("indirect");
    fs::create_dir(&indirect).unwrap();
    fs::write(
        indirect.join(".git"),
        format!("gitdir: {}\n", repo.original.join(".git").display()),
    )
    .unwrap();
    assert!(WorkspaceSnapshot::create(&indirect, &repo.scratch).is_err());

    let outside = repo.root.join("outside.txt");
    fs::write(&outside, "outside\n").unwrap();
    symlink(&outside, repo.original.join("src/link.txt")).unwrap();
    git(&repo.original, &["add", "src/link.txt"]);
    git(&repo.original, &["commit", "-qm", "symlink"]);
    assert!(repo.snapshot().is_err());
}

#[test]
fn never_executes_original_git_settings_or_copies_credential_paths() {
    let repo = Fixture::new();
    let marker = repo.root.join("filter-ran");
    git(
        &repo.original,
        &[
            "config",
            "core.fsmonitor",
            &format!("touch {}", marker.display()),
        ],
    );
    let snapshot = repo.snapshot().unwrap();
    assert!(!marker.exists());
    drop(snapshot);

    git(&repo.original, &["config", "--unset", "core.fsmonitor"]);
    fs::write(repo.original.join(".env"), "EXAMPLE=fixture\n").unwrap();
    git(&repo.original, &["add", ".env"]);
    git(&repo.original, &["commit", "-qm", "credential fixture"]);
    assert!(repo.snapshot().is_err());
}

#[test]
fn missing_git_index_explains_initial_commit_or_repair_without_changing_source() {
    let fixture = Fixture::new();
    fs::remove_file(fixture.original.join(".git/index")).unwrap();
    let error = fixture
        .snapshot()
        .err()
        .expect("missing index must refuse capture");
    assert_eq!(error.code, "STALE_BASE");
    assert!(
        error.message.contains("initial commit"),
        "{}",
        error.message
    );
    assert_eq!(
        fs::read_to_string(fixture.original.join("src/main.txt")).unwrap(),
        "base\n"
    );
    assert!(!fixture.original.join(".git/index").exists());
}

#[test]
fn unchanged_png_is_copied_exactly_and_binary_drift_remains_stale() {
    let repo = Fixture::new();
    let png = include_bytes!("../../../apps/vscode-extension/media/icon.png");
    fs::write(repo.original.join("image.png"), png).unwrap();
    git(&repo.original, &["add", "image.png"]);
    git(&repo.original, &["commit", "-qm", "image"]);
    let snapshot = repo
        .snapshot()
        .expect("unchanged PNG must not block source work");
    assert_eq!(fs::read(snapshot.root().join("image.png")).unwrap(), png);
    assert!(snapshot.tracked_paths().contains(&"image.png".into()));
    snapshot.verify_original_unchanged().unwrap();
    fs::write(repo.original.join("image.png"), b"changed image").unwrap();
    assert_eq!(
        snapshot.verify_original_unchanged().unwrap_err().code,
        "STALE_BASE"
    );
}

#[test]
fn binary_private_keys_and_executable_binaries_are_still_refused() {
    let repo = Fixture::new();
    fs::write(
        repo.original.join("data.bin"),
        b"\xff\0-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n",
    )
    .unwrap();
    git(&repo.original, &["add", "data.bin"]);
    git(&repo.original, &["commit", "-qm", "private fixture"]);
    assert_eq!(repo.snapshot().err().unwrap().code, "POLICY_DENIED");
    fs::write(repo.original.join("data.bin"), b"\x7fELF\0fixture").unwrap();
    fs::set_permissions(
        repo.original.join("data.bin"),
        fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    git(&repo.original, &["add", "data.bin"]);
    git(&repo.original, &["commit", "-qm", "executable fixture"]);
    assert_eq!(repo.snapshot().err().unwrap().code, "POLICY_DENIED");
}

#[test]
fn opaque_assets_still_obey_the_file_size_budget() {
    let repo = Fixture::new();
    let asset = fs::File::create(repo.original.join("oversized.png")).unwrap();
    asset.set_len(16 * 1024 * 1024 + 1).unwrap();
    git(&repo.original, &["add", "oversized.png"]);
    git(&repo.original, &["commit", "-qm", "oversized asset"]);
    assert_eq!(repo.snapshot().err().unwrap().code, "BUDGET_EXCEEDED");
}
