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
#[ignore = "requires approved Linux namespaces; fixed authored CPU loop with120ms deadline, no allocations"]
fn silent_cpu_loop_is_stopped_by_the_existing_native_deadline() {
    let fixture = Fixture::new();
    let sandbox = fixture.sandbox();
    let cancel = AtomicBool::new(false);
    let started = Instant::now();
    // Fixed trusted conformance fixture; no model/repository-provided host shell execution.
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/bin/sh".into(), "-c".into(), "while :; do :; done".into()],
            Limits {
                timeout: Duration::from_millis(120),
                output_bytes: 1024,
            },
            &cancel,
        )
        .unwrap();
    assert_eq!(result.termination, RunTermination::TimedOut);
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "fixed CPU fixture outlived the bounded startup/kill grace"
    );
    assert!(result.stdout.is_empty());
    assert!(result.stderr.is_empty());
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

fn aggregate_sandbox(fixture: &Fixture) -> LinuxBwrapSandbox {
    let sandbox = fixture.sandbox();
    let capabilities = sandbox.probe(&fixture.scratch, &fixture.original).unwrap();
    assert!(
        capabilities.aggregate_limits,
        "approved host must provide a systemd user scope with cgroup v2 limits"
    );
    sandbox
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces and a systemd user manager on an approved host"]
fn aggregate_task_limit_caps_the_whole_command_tree() {
    let fixture = Fixture::new();
    let sandbox = aggregate_sandbox(&fixture);
    let script = |count: u32| {
        format!(
            "i=0\nwhile [ $i -lt {count} ]; do /bin/sleep 2 & i=$((i+1)); done\nprintf spawned\n"
        )
    };
    // 48 concurrent tasks stay below RLIMIT_NPROC (64) but exceed the aggregate TasksMax (32).
    fs::write(fixture.scratch.join("many.sh"), script(48)).unwrap();
    fs::write(fixture.scratch.join("few.sh"), script(8)).unwrap();
    let cancel = AtomicBool::new(false);
    let run = |name: &str| {
        sandbox
            .run(
                &fixture.scratch,
                &fixture.original,
                &["/bin/sh".into(), format!("/work/{name}")],
                Limits::default(),
                &cancel,
            )
            .unwrap()
    };
    let capped = run("many.sh");
    assert_eq!(capped.termination, RunTermination::Exited);
    assert_ne!(capped.exit_code, Some(0));
    assert!(capped.stdout.is_empty(), "all 48 tasks were spawned");
    assert!(
        String::from_utf8_lossy(&capped.stderr).contains("can't fork"),
        "{}",
        String::from_utf8_lossy(&capped.stderr)
    );
    let allowed = run("few.sh");
    assert_eq!(allowed.exit_code, Some(0));
    assert_eq!(allowed.stdout, b"spawned");
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces and a systemd user manager on an approved host"]
fn aggregate_memory_limit_kills_allocation_beyond_the_cap() {
    let fixture = Fixture::new();
    let sandbox = aggregate_sandbox(&fixture);
    let cancel = AtomicBool::new(false);
    // dd touches its whole block buffer. 300 MiB is within the per-process 512 MiB address-space
    // rlimit but beyond the 256 MiB aggregate MemoryMax (swap disabled), so the kernel OOM-kills it
    // and, with memory.oom.group set, the whole tree including the Bubblewrap supervisor.
    let dd = |block: &str| {
        sandbox
            .run(
                &fixture.scratch,
                &fixture.original,
                &[
                    "/bin/busybox".into(),
                    "dd".into(),
                    format!("bs={block}"),
                    "count=1".into(),
                    "if=/dev/zero".into(),
                    "of=/dev/null".into(),
                ],
                Limits::default(),
                &cancel,
            )
            .unwrap()
    };
    let killed = dd("300M");
    assert_eq!(killed.termination, RunTermination::Exited);
    assert!(
        killed.signal == Some(9),
        "allocation beyond MemoryMax was not killed: {:?} {:?} {}",
        killed.exit_code,
        killed.signal,
        String::from_utf8_lossy(&killed.stderr)
    );
    let allowed = dd("64M");
    assert_eq!(allowed.exit_code, Some(0));
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces and a systemd user manager on an approved host"]
fn approved_commands_still_succeed_under_aggregate_limits() {
    let fixture = Fixture::new();
    let sandbox = aggregate_sandbox(&fixture);
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &["/bin/printf".into(), "ok".into()],
            Limits::default(),
            &AtomicBool::new(false),
        )
        .unwrap();
    assert_eq!(result.termination, RunTermination::Exited);
    assert_eq!(result.exit_code, Some(0));
    assert_eq!(result.stdout, b"ok");
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn seccomp_filter_is_active_and_ordinary_commands_still_work() {
    let fixture = Fixture::new();
    let sandbox = fixture.sandbox();
    let run = |argv: &[&str]| {
        sandbox
            .run(
                &fixture.scratch,
                &fixture.original,
                &argv.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
                Limits::default(),
                &AtomicBool::new(false),
            )
            .unwrap()
    };
    let capabilities = sandbox.probe(&fixture.scratch, &fixture.original).unwrap();
    assert!(capabilities.seccomp);
    let status = run(&["/bin/cat", "/proc/self/status"]);
    assert_eq!(status.exit_code, Some(0));
    let status = String::from_utf8(status.stdout).unwrap();
    assert!(status.lines().any(|line| line == "Seccomp:\t2"), "{status}");
    assert!(status.lines().any(|line| line == "NoNewPrivs:\t1"));
    // A shell script forks children and writes into scratch.
    let written = run(&[
        "/bin/sh",
        "-c",
        "/bin/printf 'kept\\n' > /work/out.txt && /bin/mkdir /work/d && /bin/mv /work/out.txt /work/d/ && /bin/cat /work/d/out.txt",
    ]);
    assert_eq!(written.exit_code, Some(0), "{written:?}");
    assert_eq!(written.stdout, b"kept\n");
    assert_eq!(
        fs::read(fixture.scratch.join("d/out.txt")).unwrap(),
        b"kept\n"
    );
    // unshare(0) succeeds without the filter; BusyBox reports the filter's EPERM.
    let unshare = run(&["/bin/unshare", "/bin/true"]);
    assert_ne!(unshare.exit_code, Some(0));
    assert!(
        String::from_utf8_lossy(&unshare.stderr).contains("Operation not permitted"),
        "{unshare:?}"
    );
}

/// Runs inside the sandbox from a scratch copy of this test binary; a no-op on the host.
#[test]
#[ignore = "child half of denied_syscalls_fail_inside_the_sandbox"]
fn seccomp_child_inside_sandbox() {
    if !Path::new("/.agentstudio-exec-shim").exists() {
        return;
    }
    unsafe extern "C" {
        fn syscall(number: i64, ...) -> i64;
    }
    let raw = |nr: i64, a0: i64, a1: i64, a2: i64| -> Result<i64, i32> {
        // SAFETY: arguments are integers or null pointers; every denied call is rejected by the
        // filter before the kernel reads memory, and allowed ones take no pointers.
        let ret = unsafe { syscall(nr, a0, a1, a2, 0_i64, 0_i64, 0_i64) };
        if ret == -1 {
            Err(std::io::Error::last_os_error().raw_os_error().unwrap())
        } else {
            Ok(ret)
        }
    };
    const EPERM: i32 = 1;
    const ENOSYS: i32 = 38;
    let status = fs::read_to_string("/proc/self/status").unwrap();
    assert!(status.lines().any(|line| line == "Seccomp:\t2"));
    // The seccomp program pipe is consumed by Bubblewrap and never reaches the command: only
    // standard descriptors and the directory listing's own fd are open.
    for entry in fs::read_dir("/proc/self/fd").unwrap() {
        let entry = entry.unwrap();
        let fd: u32 = entry.file_name().to_str().unwrap().parse().unwrap();
        let target = fs::read_link(entry.path()).unwrap_or_default();
        println!("fd {fd} -> {}", target.display());
        assert!(
            fd <= 2 || target.starts_with("/proc"),
            "unexpected inherited fd {fd} -> {}",
            target.display()
        );
    }
    let denied = [
        ("ptrace(PTRACE_TRACEME)", 101, 0, 0, 0),
        ("unshare(0)", 272, 0, 0, 0),
        ("unshare(CLONE_NEWUSER)", 272, 0x1000_0000, 0, 0),
        ("mount", 165, 0, 0, 0),
        ("umount2", 166, 0, 0, 0),
        ("keyctl(GET_KEYRING_ID, SESSION)", 250, 0, -3, 0),
        ("add_key", 248, 0, 0, 0),
        ("bpf", 321, 0, 0, 0),
        ("perf_event_open", 298, 0, 0, 0),
        ("userfaultfd", 323, 0, 0, 0),
        ("io_uring_setup", 425, 1, 0, 0),
        ("setns", 308, 0, 0, 0),
        ("process_vm_readv", 310, 1, 0, 0),
        ("open_by_handle_at", 304, 0, 0, 0),
        ("syslog", 103, 3, 0, 0),
        ("personality(PER_LINUX32)", 135, 8, 0, 0),
        ("ioctl(TIOCSTI)", 16, 0, 0x5412, 0),
        ("ioctl(TIOCLINUX)", 16, 0, 0x541C, 0),
    ];
    for (name, nr, a0, a1, a2) in denied {
        assert_eq!(raw(nr, a0, a1, a2), Err(EPERM), "{name}");
    }
    // clone(CLONE_NEWNS | SIGCHLD): a child created by a broken filter exits immediately.
    match raw(56, 0x2_0000 | 17, 0, 0) {
        Ok(0) => std::process::exit(97),
        result => assert_eq!(result, Err(EPERM), "clone(CLONE_NEWNS)"),
    }
    assert_eq!(raw(435, 0, 0, 0), Err(ENOSYS), "clone3");
    assert!(raw(135, 0xFFFF_FFFF, 0, 0).is_ok(), "personality query");
    assert!(raw(39, 0, 0, 0).is_ok(), "getpid");
    // Process creation still works through glibc's clone3 -> clone fallback.
    let child = std::process::Command::new("/bin/true").status().unwrap();
    assert!(child.success());
    println!("seccomp-child-verified");
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn denied_syscalls_fail_inside_the_sandbox() {
    let fixture = Fixture::new();
    let sandbox = fixture.sandbox();
    let exe = std::env::current_exe().unwrap();
    fs::copy(&exe, fixture.scratch.join("seccomp-child")).unwrap();
    let result = sandbox
        .run(
            &fixture.scratch,
            &fixture.original,
            &[
                "/work/seccomp-child".into(),
                "--ignored".into(),
                "--exact".into(),
                "seccomp_child_inside_sandbox".into(),
                "--nocapture".into(),
                "--test-threads=1".into(),
            ],
            Limits::default(),
            &AtomicBool::new(false),
        )
        .unwrap();
    let stdout = String::from_utf8_lossy(&result.stdout);
    println!("{stdout}");
    assert_eq!(
        result.exit_code,
        Some(0),
        "{stdout}\n{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(stdout.contains("seccomp-child-verified"), "{stdout}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

#[test]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host"]
fn mcp_stdio_is_bidirectional_read_only_and_cancellable() {
    use agentstudio_native_core::authorization::mcp_launch::McpLaunchRequest;
    use agentstudio_native_core::sandbox::mcp::Relay;
    use std::sync::Arc;
    let fixture = Fixture::new();
    fs::write(fixture.scratch.join("fixture"), "unchanged").unwrap();
    let sandbox = fixture.sandbox();
    let request:McpLaunchRequest=serde_json::from_value(serde_json::json!({
        "id":"00000000-0000-4000-8000-000000000001", "sessionId":"00000000-0000-4000-8000-000000000002", "serverId":"00000000-0000-4000-8000-000000000003", "workspaceId":"ws", "mode":"PLAN", "policyVersion":0,
        "argv":["/bin/sh","-c","test -r /work/fixture && ! touch /work/new && /bin/cat"],"env":{},"secretEnvNames":[],"mounts":[],"workspaceAccess":"snapshot_read_only","network":"denied","expiresAt":2000
    })).unwrap();
    let relay = Arc::new(Relay::default());
    relay.input.lock().unwrap().extend(b"bidirectional\n");
    let worker_relay = relay.clone();
    let scratch = fixture.scratch.clone();
    let original = fixture.original.clone();
    let worker = thread::spawn(move || {
        sandbox
            .run_mcp(
                &scratch,
                &original,
                &request,
                Default::default(),
                worker_relay,
            )
            .unwrap()
    });
    let deadline = Instant::now() + Duration::from_secs(15);
    while !relay
        .output
        .lock()
        .unwrap()
        .windows(14)
        .any(|w| w == b"bidirectional\n")
    {
        if worker.is_finished() {
            panic!("MCP server ended before relay output: {:?}", worker.join());
        }
        assert!(Instant::now() < deadline, "relay timed out");
        thread::sleep(Duration::from_millis(10));
    }
    relay.cancel.store(true, Ordering::Release);
    assert_eq!(
        worker.join().unwrap().termination,
        RunTermination::Cancelled
    );
    assert!(!fixture.scratch.join("new").exists());
    assert_eq!(
        fs::read_to_string(fixture.scratch.join("fixture")).unwrap(),
        "unchanged"
    );
}
