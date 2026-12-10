#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

use agentstudio_native_core::sandbox::{Limits, LinuxBwrapSandbox, RunTermination, SandboxError};
use std::fs;
use std::net::TcpListener;
use std::os::unix::fs::symlink;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

struct Fixture {
    root: PathBuf,
    original: PathBuf,
    scratch: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "agentstudio-sandbox-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let original = root.join("original");
        let scratch = root.join("scratch");
        fs::create_dir(&original).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&scratch).unwrap();
        Self {
            root,
            original,
            scratch,
        }
    }

    fn sandbox(&self) -> LinuxBwrapSandbox {
        let shim = self.root.join("agentstudio-exec-shim");
        fs::copy(env!("CARGO_BIN_EXE_agentstudio-exec-shim"), &shim).unwrap();
        fs::set_permissions(&shim, fs::Permissions::from_mode(0o700)).unwrap();
        LinuxBwrapSandbox::new(shim)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn rejects_an_original_workspace_used_as_scratch() {
    let fixture = Fixture::new();
    let error = fixture
        .sandbox()
        .probe(&fixture.scratch, &fixture.scratch)
        .unwrap_err();
    assert!(matches!(error, SandboxError::InvalidRequest(_)));
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn only_private_scratch_is_writable_and_environment_is_exact() {
    let fixture = Fixture::new();
    let original_file = fixture.original.join("original.txt");
    fs::write(&original_file, "original").unwrap();
    let modified = fs::metadata(&original_file).unwrap().modified().unwrap();
    symlink(&original_file, fixture.scratch.join("escape")).unwrap();
    let sandbox = fixture.sandbox();
    sandbox.probe(&fixture.scratch, &fixture.original).unwrap();
    let marker = Path::new("/work/written.txt");
    let argv = [
        "/bin/touch".into(),
        marker.to_str().unwrap().into(),
        original_file.to_str().unwrap().into(),
        "/work/escape".into(),
    ];
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &argv,
            Limits::default(),
            &AtomicBool::new(false),
        )
        .unwrap();
    assert_eq!(result.termination, RunTermination::Exited);
    assert_ne!(result.exit_code, Some(0));
    assert!(fixture.scratch.join("written.txt").is_file());
    assert_eq!(
        fs::metadata(&original_file).unwrap().modified().unwrap(),
        modified
    );
    assert_eq!(fs::read_to_string(original_file).unwrap(), "original");
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn cannot_read_host_sentinel_outside_private_scratch() {
    let fixture = Fixture::new();
    let sentinel = fixture.root.join("host-secret.txt");
    fs::write(&sentinel, "host-secret-sentinel\n").unwrap();
    let result = fixture
        .sandbox()
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/bin/cat".into(), sentinel.to_string_lossy().into_owned()],
            Limits::default(),
            &AtomicBool::new(false),
        )
        .unwrap();
    assert_ne!(result.exit_code, Some(0));
    assert!(
        result.stdout.is_empty(),
        "host sentinel leaked through sandbox"
    );
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn denies_host_loopback_and_scrubs_the_command_environment() {
    let fixture = Fixture::new();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let sandbox = fixture.sandbox();
    let cancel = AtomicBool::new(false);
    let blocked = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &[
                "/bin/nc".into(),
                "-w".into(),
                "1".into(),
                "127.0.0.1".into(),
                port.to_string(),
            ],
            Limits::default(),
            &cancel,
        )
        .unwrap();
    assert_ne!(blocked.exit_code, Some(0), "sandbox reached host loopback");
    let env = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/usr/bin/env".into()],
            Limits::default(),
            &cancel,
        )
        .unwrap();
    assert_eq!(env.exit_code, Some(0));
    let env = String::from_utf8(env.stdout).unwrap();
    let mut entries: Vec<_> = env.lines().collect();
    entries.sort_unstable();
    assert_eq!(
        entries,
        [
            "HOME=/tmp/home",
            "LANG=C",
            "PATH=/bin:/usr/bin:/work",
            "PWD=/work"
        ]
    );
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn enforces_output_and_wall_clock_limits() {
    let fixture = Fixture::new();
    let sandbox = fixture.sandbox();
    let cancel = AtomicBool::new(false);
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/bin/yes".into()],
            Limits {
                output_bytes: 263,
                ..Limits::default()
            },
            &cancel,
        )
        .unwrap();
    assert_eq!(result.termination, RunTermination::OutputLimit);
    assert_eq!(result.stdout.len() + result.stderr.len(), 263);
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/bin/sleep".into(), "8".into()],
            Limits {
                timeout: Duration::from_millis(120),
                ..Limits::default()
            },
            &cancel,
        )
        .unwrap();
    assert_eq!(result.termination, RunTermination::TimedOut);
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn kills_detached_descendants_on_cancellation() {
    let fixture = Fixture::new();
    let sandbox = fixture.sandbox();
    fs::write(
        fixture.scratch.join("parent.sh"),
        "/bin/setsid /bin/sh /work/child.sh &\n/bin/sleep 8\n",
    )
    .unwrap();
    fs::write(
        fixture.scratch.join("child.sh"),
        "printf started > /work/child-started\n/bin/sleep 1\nprintf survived > /work/survived\n",
    )
    .unwrap();
    let cancel = AtomicBool::new(false);
    let argv = ["/bin/sh".into(), "/work/parent.sh".into()];
    let result = thread::scope(|scope| {
        let run = scope.spawn(|| {
            sandbox.run(
                &fixture.scratch,
                &fixture.original,
                &argv,
                Limits::default(),
                &cancel,
            )
        });
        let deadline = Instant::now() + Duration::from_secs(4);
        let started = fixture.scratch.join("child-started");
        while !started.exists() && !run.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        cancel.store(true, Ordering::Release);
        let result = run.join().unwrap().unwrap();
        assert!(started.exists(), "detached child did not start");
        result
    });
    assert_eq!(result.termination, RunTermination::Cancelled);
    thread::sleep(Duration::from_millis(1100));
    assert!(!fixture.scratch.join("survived").exists());
}
