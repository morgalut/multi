//! Linux strict execution. Callers supply broker-owned scratch and an already authorized argv.

pub mod harness;
mod harness_relay;
pub mod mcp;

use crate::cgroup::{Scope, ScopeLauncher};
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::fs::{Mode, OFlags, ResolveFlags, fcntl_getfl, fcntl_setfl, fstat, open, openat2};
use rustix::io::{Errno, FdFlags, fcntl_setfd};
use rustix::process::{
    Pid, PidfdFlags, Resource, Rlimit, Signal, geteuid, getpid, pidfd_open, pidfd_send_signal,
    setrlimit,
};
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::fd::{AsRawFd, OwnedFd};
use std::os::unix::fs::MetadataExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::OnceLock;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const BWRAP: &str = "/usr/bin/bwrap";
const BUSYBOX: &str = "/usr/bin/busybox";
const RUNTIME_LIBS: [(&str, &str); 3] = [
    (
        "/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2",
        "/lib64/ld-linux-x86-64.so.2",
    ),
    (
        "/usr/lib/x86_64-linux-gnu/libc.so.6",
        "/usr/lib/x86_64-linux-gnu/libc.so.6",
    ),
    (
        "/usr/lib/x86_64-linux-gnu/libgcc_s.so.1",
        "/usr/lib/x86_64-linux-gnu/libgcc_s.so.1",
    ),
];
const BUSYBOX_APPLETS: [&str; 19] = [
    "ash", "cat", "env", "false", "id", "mkdir", "mv", "nc", "printf", "pwd", "rm", "setsid", "sh",
    "sleep", "test", "touch", "true", "unshare", "yes",
];
const SHIM: &str = "/.agentstudio-exec-shim";
const ENV: [(&str, &str); 4] = [
    ("HOME", "/tmp/home"),
    ("LANG", "C"),
    ("PATH", "/bin:/usr/bin:/work"),
    ("PWD", "/work"),
];
const FILE_BYTES: u64 = 16 * 1024 * 1024;
const ADDRESS_BYTES: u64 = 512 * 1024 * 1024;
const OPEN_FILES: u64 = 64;
const PROCESSES: u64 = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
const POLL_INTERVAL: Timespec = Timespec {
    tv_sec: 0,
    tv_nsec: 10_000_000,
};
const RELEASE: u8 = 1;
const READY: u8 = 2;

#[derive(Debug)]
pub enum SandboxError {
    UnsupportedIsolation(String),
    InvalidRequest(String),
    Io(io::Error),
}

impl fmt::Display for SandboxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedIsolation(message) => write!(f, "unsupported isolation: {message}"),
            Self::InvalidRequest(message) => write!(f, "invalid sandbox request: {message}"),
            Self::Io(error) => write!(f, "sandbox I/O failed: {error}"),
        }
    }
}

impl std::error::Error for SandboxError {}

impl From<io::Error> for SandboxError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<Errno> for SandboxError {
    fn from(error: Errno) -> Self {
        io::Error::from(error).into()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub timeout: Duration,
    /// Combined retained stdout and stderr bytes.
    pub output_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(30),
            output_bytes: 32 * 1024,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunTermination {
    Exited,
    Cancelled,
    TimedOut,
    OutputLimit,
}

#[derive(Debug)]
pub struct RunResult {
    pub termination: RunTermination,
    pub exit_code: Option<i32>,
    pub signal: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl RunResult {
    fn new(termination: RunTermination) -> Self {
        Self {
            termination,
            exit_code: None,
            signal: None,
            stdout: Vec::new(),
            stderr: Vec::new(),
        }
    }
}

#[derive(Debug)]
pub struct Capabilities {
    /// Per-process rlimits are always in effect. When true, every command tree also runs in a
    /// verified transient cgroup scope with the aggregate limits defined in `crate::cgroup`.
    pub aggregate_limits: bool,
    /// The seccomp filter from `crate::seccomp` was verified active inside the sandbox. Always
    /// true: the probe fails closed when it cannot verify the filter.
    pub seccomp: bool,
}

pub struct LinuxBwrapSandbox {
    shim: PathBuf,
    /// Decided by the first successful profile probe and fixed afterwards, so a disclosed
    /// aggregate-limits capability is never silently dropped by a later run.
    aggregate: OnceLock<Option<ScopeLauncher>>,
}

impl LinuxBwrapSandbox {
    pub fn new(shim: PathBuf) -> Self {
        Self {
            shim,
            aggregate: OnceLock::new(),
        }
    }

    pub fn shim_path(&self) -> &Path {
        &self.shim
    }

    pub fn probe(&self, scratch: &Path, original: &Path) -> Result<Capabilities, SandboxError> {
        let scratch_fd = self.preflight(scratch, original)?;
        self.select_runtime(&scratch_fd, original, &AtomicBool::new(false))?;
        Ok(Capabilities {
            aggregate_limits: self.launcher().is_some(),
            seccomp: true,
        })
    }

    fn launcher(&self) -> Option<&ScopeLauncher> {
        self.aggregate.get().and_then(Option::as_ref)
    }

    /// Runs the profile probe, preferring aggregate limits on the first call. If the scope cannot
    /// be created or verified, the documented degraded mode (per-process rlimits only) is used.
    fn select_runtime(
        &self,
        scratch: &OwnedFd,
        original: &Path,
        cancel: &AtomicBool,
    ) -> Result<bool, SandboxError> {
        if let Some(mode) = self.aggregate.get() {
            return self.probe_profile(scratch.try_clone()?, original, mode.as_ref(), cancel);
        }
        if let Ok(launcher) = ScopeLauncher::detect() {
            match self.probe_profile(scratch.try_clone()?, original, Some(&launcher), cancel) {
                Ok(true) => {
                    let _ = self.aggregate.set(Some(launcher));
                    return Ok(true);
                }
                Ok(false) => return Ok(false),
                Err(_) => (),
            }
        }
        let ready = self.probe_profile(scratch.try_clone()?, original, None, cancel)?;
        if ready {
            let _ = self.aggregate.set(None);
        }
        Ok(ready)
    }

    pub fn run(
        &self,
        scratch: &Path,
        original: &Path,
        argv: &[String],
        limits: Limits,
        cancel: &AtomicBool,
    ) -> Result<RunResult, SandboxError> {
        if argv.first().is_none_or(String::is_empty)
            || argv.iter().any(|arg| arg.contains('\0'))
            || limits.timeout.is_zero()
            || limits.timeout > MAX_TIMEOUT
            || !(1..=MAX_OUTPUT_BYTES).contains(&limits.output_bytes)
        {
            return Err(SandboxError::InvalidRequest(
                "invalid argv or limits".into(),
            ));
        }
        if cancel.load(Ordering::Acquire) {
            return Ok(RunResult::new(RunTermination::Cancelled));
        }
        let scratch_fd = self.preflight(scratch, original)?;
        if !self.select_runtime(&scratch_fd, original, cancel)? || cancel.load(Ordering::Acquire) {
            return Ok(RunResult::new(RunTermination::Cancelled));
        }
        let cpu_seconds = limits.timeout.as_secs().saturating_add(1);
        let mut args = vec![
            OsString::from("run"),
            FILE_BYTES.to_string().into(),
            ADDRESS_BYTES.to_string().into(),
            cpu_seconds.to_string().into(),
            OPEN_FILES.to_string().into(),
            PROCESSES.to_string().into(),
            "--".into(),
        ];
        args.extend(argv.iter().map(OsString::from));
        self.run_profile(scratch_fd, &args, limits, self.launcher(), cancel, None)
    }

    fn preflight(&self, scratch: &Path, original: &Path) -> Result<OwnedFd, SandboxError> {
        let valid_path = |path: &Path| {
            path.is_absolute()
                && path != Path::new("/")
                && path
                    .components()
                    .all(|part| matches!(part, Component::RootDir | Component::Normal(_)))
        };
        if !valid_path(scratch)
            || !valid_path(original)
            || original.to_str().is_none()
            || original.starts_with(scratch)
            || scratch.starts_with(original)
        {
            return Err(SandboxError::InvalidRequest(
                "scratch and original must be disjoint absolute paths".into(),
            ));
        }
        verify_bwrap()?;
        let shim = &self.shim;
        let resolved_shim = fs::canonicalize(shim).map_err(unsupported)?;
        let shim_meta = fs::metadata(&resolved_shim).map_err(unsupported)?;
        if !valid_path(shim)
            || resolved_shim.starts_with(original)
            || resolved_shim.starts_with(scratch)
            || !shim_meta.is_file()
            || shim_meta.mode() & 0o6022 != 0
            || ![0, geteuid().as_raw()].contains(&shim_meta.uid())
        {
            return Err(SandboxError::UnsupportedIsolation(
                "exec shim must be part of a trusted broker installation".into(),
            ));
        }
        let root = open(
            "/",
            OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(unsupported)?;
        let open_dir = |path: &Path| {
            openat2(
                &root,
                path.strip_prefix("/").expect("validated absolute path"),
                OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
            )
            .map_err(unsupported)
        };
        let original_fd = open_dir(original)?;
        let scratch_fd = open_dir(scratch)?;
        let original_info = fstat(&original_fd)?;
        let scratch_info = fstat(&scratch_fd)?;
        if scratch_info.st_uid != geteuid().as_raw()
            || scratch_info.st_mode & 0o077 != 0
            || (scratch_info.st_dev, scratch_info.st_ino)
                == (original_info.st_dev, original_info.st_ino)
        {
            return Err(SandboxError::InvalidRequest(
                "scratch must be private, owned by the broker user, and separate from original"
                    .into(),
            ));
        }
        pidfd_open(getpid(), PidfdFlags::empty()).map_err(unsupported)?;
        Ok(scratch_fd)
    }

    fn probe_profile(
        &self,
        scratch: OwnedFd,
        original: &Path,
        launcher: Option<&ScopeLauncher>,
        cancel: &AtomicBool,
    ) -> Result<bool, SandboxError> {
        let limits = Limits {
            timeout: PROBE_TIMEOUT,
            output_bytes: 4096,
        };
        let result = self
            .run_profile(
                scratch,
                &[
                    "probe".into(),
                    original.as_os_str().to_owned(),
                    BUSYBOX.into(),
                ],
                limits,
                launcher,
                cancel,
                None,
            )
            .map_err(unsupported)?;
        if result.termination == RunTermination::Cancelled {
            return Ok(false);
        }
        if result.termination != RunTermination::Exited || result.exit_code != Some(0) {
            return Err(SandboxError::UnsupportedIsolation(format!(
                "strict profile probe failed ({:?}): {}",
                result.termination,
                String::from_utf8_lossy(&result.stderr).trim()
            )));
        }
        Ok(true)
    }

    fn run_profile(
        &self,
        scratch: OwnedFd,
        args: &[OsString],
        limits: Limits,
        launcher: Option<&ScopeLauncher>,
        cancel: &AtomicBool,
        mcp: Option<&mcp::Profile<'_>>,
    ) -> Result<RunResult, SandboxError> {
        let (mut output, shim_output) = UnixStream::pair()?;
        let shim_output: OwnedFd = shim_output.into();
        let mut profile: Vec<OsString> = [
            "--unshare-all",
            "--unshare-user",
            "--disable-userns",
            "--assert-userns-disabled",
            "--die-with-parent",
            "--new-session",
            "--dir",
            "/bin",
            "--dir",
            "/usr",
            "--dir",
            "/usr/bin",
            "--dir",
            "/usr/lib",
            "--dir",
            "/usr/lib/x86_64-linux-gnu",
            "--dir",
            "/lib64",
            "--ro-bind",
            BUSYBOX,
            "/bin/busybox",
        ]
        .map(OsString::from)
        .into();
        let harness = mcp.is_some_and(|profile| profile.harness.is_some());
        if harness {
            profile.truncate(profile.len() - 3); // No BusyBox binary mount in the harness profile.
        } else {
            for applet in BUSYBOX_APPLETS {
                profile.extend(
                    ["--symlink", "busybox", &format!("/bin/{applet}")].map(OsString::from),
                );
            }
        }
        profile.extend(
            [
                "--ro-bind",
                RUNTIME_LIBS[0].0,
                RUNTIME_LIBS[0].1,
                "--ro-bind",
                RUNTIME_LIBS[1].0,
                RUNTIME_LIBS[1].1,
                "--ro-bind",
                RUNTIME_LIBS[2].0,
                RUNTIME_LIBS[2].1,
                "--proc",
                "/proc",
                "--dev",
                "/dev",
                "--size",
                "67108864",
                "--tmpfs",
                "/tmp",
                "--dir",
                "/tmp/home",
                "--bind-fd",
                "0",
                "/work",
                "--chdir",
                "/work",
                "--clearenv",
            ]
            .map(OsString::from),
        );
        if !harness {
            profile.extend(["--symlink", "/bin/busybox", "/usr/bin/env"].map(OsString::from));
        }
        let mounted = if let Some(mcp) = mcp {
            mcp::mounts(mcp)?
        } else {
            Vec::new()
        };
        if let Some(mcp) = mcp {
            let index = profile
                .iter()
                .position(|s| s == "--bind-fd")
                .expect("workspace mount");
            if mcp.request.workspace_access == "none" {
                profile.splice(
                    index..index + 3,
                    ["--tmpfs", "/work", "--remount-ro", "/work"].map(OsString::from),
                );
            } else {
                profile[index] = "--ro-bind-fd".into();
            }
            for (fd, target) in &mounted {
                if let Some(parent) = Path::new(target).parent() {
                    profile.extend([OsString::from("--dir"), parent.as_os_str().into()]);
                }
                profile.extend([
                    OsString::from("--ro-bind-fd"),
                    fd.as_raw_fd().to_string().into(),
                    target.into(),
                ]);
            }
        }
        let unit = launcher
            .map(|_| crate::cgroup::unit_name().map_err(SandboxError::UnsupportedIsolation))
            .transpose()?;
        // Bubblewrap installs this filter right before it executes the shim; the probe verifies it.
        // `systemd-run --scope` execs Bubblewrap in place, so the descriptor is inherited through it.
        let filter = if harness {
            crate::seccomp::harness_program_pipe()
        } else {
            crate::seccomp::program_pipe()
        }
        .map_err(unsupported)?;
        let filter_fd = filter.as_raw_fd();
        if filter_fd <= 2 {
            return Err(SandboxError::UnsupportedIsolation(
                "seccomp program pipe would replace a standard descriptor".into(),
            ));
        }
        let mut command = match (launcher, &unit) {
            (Some(launcher), Some(unit)) => {
                let mut command = launcher.command(unit);
                command.arg(BWRAP);
                command
            }
            _ => {
                let mut command = Command::new(BWRAP);
                command.env_clear().current_dir("/");
                command
            }
        };
        let spawn_guard = crate::SPAWN_LOCK
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        fcntl_setfd(&filter, FdFlags::empty())?;
        profile.extend(
            ENV.into_iter()
                .map(|(name, value)| {
                    if harness && name == "PATH" {
                        (name, "/nonexistent")
                    } else {
                        (name, value)
                    }
                })
                .flat_map(|(name, value)| ["--setenv", name, value])
                .map(OsString::from),
        );
        if let Some(mcp) = mcp {
            for (name, value) in &mcp.env {
                profile.extend(["--setenv".into(), name.into(), value.into()]);
            }
        }
        profile.extend([
            OsString::from("--seccomp"),
            filter_fd.to_string().into(),
            "--ro-bind".into(),
            self.shim.as_os_str().into(),
            SHIM.into(),
        ]);
        // Secret environment values never appear in host argv. Bubblewrap reads its profile
        // from an anonymous descriptor and closes it before the shim runs.
        let profile_fd =
            rustix::fs::memfd_create("agentstudio-profile", rustix::fs::MemfdFlags::CLOEXEC)?;
        let mut profile_file = std::fs::File::from(profile_fd);
        for arg in profile {
            profile_file.write_all(arg.as_encoded_bytes())?;
            profile_file.write_all(&[0])?;
        }
        use std::io::{Seek, SeekFrom};
        profile_file.seek(SeekFrom::Start(0))?;
        fcntl_setfd(&profile_file, FdFlags::empty())?;
        for (fd, _) in &mounted {
            fcntl_setfd(fd, FdFlags::empty())?;
        }
        let child = command
            .args(["--args", &profile_file.as_raw_fd().to_string(), "--", SHIM])
            .args(args)
            .stdin(Stdio::from(scratch))
            .stdout(Stdio::from(shim_output))
            .stderr(Stdio::piped())
            .spawn();
        // Bubblewrap owns its inherited copy; close ours before any other spawn can inherit it.
        drop(filter);
        drop(profile_file);
        drop(mounted);
        drop(spawn_guard);
        // The builder owns the parent copies of the child's stdio; close them now so the shim
        // socket and stderr pipe report EOF when the sandbox exits.
        drop(command);
        let child = child.map_err(unsupported)?;
        let mut running = SandboxedChild::new(child)?;
        if let Some(unit) = &unit {
            // The shim is still gated: nothing untrusted runs until the scope is verified.
            let pid = Pid::from_child(&running.child);
            let scope = Scope::attach(pid, unit, || matches!(running.child.try_wait(), Ok(None)))
                .map_err(|e| {
                SandboxError::UnsupportedIsolation(format!("aggregate limits: {e}"))
            })?;
            running.scope = Some(scope);
        }
        let mut stderr = running.child.stderr.take().expect("stderr was piped");
        fcntl_setfl(&stderr, fcntl_getfl(&stderr)? | OFlags::NONBLOCK)?;
        output.set_nonblocking(true)?;
        if cancel.load(Ordering::Acquire) {
            return running.stop(RunResult::new(RunTermination::Cancelled));
        }
        output.write_all(&[RELEASE])?;
        if mcp.is_none() {
            output.shutdown(Shutdown::Write)?;
        }
        let deadline = Instant::now() + limits.timeout;
        let mut result = RunResult::new(RunTermination::Exited);
        let mut remaining = limits.output_bytes;
        let mut stdout_eof = false;
        let mut stderr_eof = false;
        let mut ready = false;
        loop {
            if cancel.load(Ordering::Acquire) {
                result.termination = RunTermination::Cancelled;
                return running.stop(result);
            }
            if Instant::now() >= deadline {
                result.termination = RunTermination::TimedOut;
                return running.stop(result);
            }
            let stdout_ok = read_output(
                &mut output,
                &mut result.stdout,
                &mut remaining,
                &mut stdout_eof,
                Some(&mut ready),
            )?;
            let stderr_ok = read_output(
                &mut stderr,
                &mut result.stderr,
                &mut remaining,
                &mut stderr_eof,
                None,
            )?;
            if let Some(mcp) = mcp {
                let mut queue = mcp
                    .relay
                    .output
                    .lock()
                    .map_err(|_| io::Error::other("MCP relay lock"))?;
                if queue.len() + result.stdout.len() > 32768 {
                    result.termination = RunTermination::OutputLimit;
                    return running.stop(result);
                }
                queue.append(&mut result.stdout);
                drop(queue);
                let mut input = mcp
                    .relay
                    .input
                    .lock()
                    .map_err(|_| io::Error::other("MCP relay lock"))?;
                let bytes = input.make_contiguous();
                if !bytes.is_empty() {
                    match output.write(bytes) {
                        Ok(n) => {
                            input.drain(..n);
                        }
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => (),
                        Err(e) => return Err(e.into()),
                    }
                }
            }
            if !stdout_ok || !stderr_ok {
                result.termination = RunTermination::OutputLimit;
                return running.stop(result);
            }
            if stdout_eof
                && stderr_eof
                && let Some(status) = running.child.try_wait()?
            {
                running.reaped = true;
                if !ready {
                    return Err(SandboxError::UnsupportedIsolation(format!(
                        "exec shim did not acknowledge sandbox setup: {}",
                        String::from_utf8_lossy(&result.stderr).trim()
                    )));
                }
                return Ok(with_status(result, status));
            }
            let mut fds = Vec::with_capacity(3);
            if !stdout_eof {
                fds.push(PollFd::new(&output, PollFlags::IN));
            }
            if !stderr_eof {
                fds.push(PollFd::new(&stderr, PollFlags::IN));
            }
            if stdout_eof && stderr_eof {
                fds.push(PollFd::new(&running.pidfd, PollFlags::IN));
            }
            match poll(&mut fds, Some(&POLL_INTERVAL)) {
                Ok(_) | Err(Errno::INTR) => (),
                Err(error) => return Err(error.into()),
            }
        }
    }
}

fn unsupported(error: impl fmt::Display) -> SandboxError {
    SandboxError::UnsupportedIsolation(error.to_string())
}

fn verify_bwrap() -> Result<(), SandboxError> {
    for (path, is_directory) in [
        ("/", true),
        ("/usr", true),
        ("/usr/bin", true),
        ("/usr/lib", true),
        ("/usr/lib/x86_64-linux-gnu", true),
        (BWRAP, false),
        (BUSYBOX, false),
        (RUNTIME_LIBS[0].0, false),
        (RUNTIME_LIBS[1].0, false),
        (RUNTIME_LIBS[2].0, false),
    ] {
        let meta = fs::symlink_metadata(path).map_err(unsupported)?;
        if meta.uid() != 0
            || meta.mode() & 0o6022 != 0
            || (is_directory && !meta.is_dir())
            || (!is_directory && !meta.is_file())
        {
            return Err(SandboxError::UnsupportedIsolation(
                "system Bubblewrap path is not owned and protected by root".into(),
            ));
        }
    }
    if !is_static_elf(BUSYBOX) {
        return Err(SandboxError::UnsupportedIsolation(
            "the allowlisted BusyBox runtime must be a static ELF binary".into(),
        ));
    }
    if geteuid().is_root() {
        return Err(SandboxError::UnsupportedIsolation(
            "strict execution requires an unprivileged broker user".into(),
        ));
    }
    Ok(())
}

fn is_static_elf(path: &str) -> bool {
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    if bytes.len() < 64
        || &bytes[..4] != b"\x7fELF"
        || bytes[4] != 2
        || bytes[5] != 1
        || u16::from_le_bytes([bytes[18], bytes[19]]) != 62
    {
        return false;
    }
    let Ok(phoff) = usize::try_from(u64::from_le_bytes(bytes[32..40].try_into().unwrap())) else {
        return false;
    };
    let phentsize = u16::from_le_bytes([bytes[54], bytes[55]]) as usize;
    let phnum = u16::from_le_bytes([bytes[56], bytes[57]]) as usize;
    if phentsize < 4
        || phoff
            .checked_add(phentsize.saturating_mul(phnum))
            .is_none_or(|end| end > bytes.len())
    {
        return false;
    }
    (0..phnum).all(|index| {
        let offset = phoff + index * phentsize;
        u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) != 3 // PT_INTERP
    })
}

fn read_output(
    stream: &mut impl Read,
    output: &mut Vec<u8>,
    remaining: &mut usize,
    eof: &mut bool,
    ready: Option<&mut bool>,
) -> Result<bool, SandboxError> {
    if *eof {
        return Ok(true);
    }
    let mut chunk = [0; 8192];
    let n = match stream.read(&mut chunk) {
        Ok(0) => {
            *eof = true;
            return Ok(true);
        }
        Ok(n) => n,
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
            ) =>
        {
            return Ok(true);
        }
        Err(error) => return Err(error.into()),
    };
    let bytes = &chunk[..n];
    let bytes = if let Some(ready) = ready
        && !*ready
    {
        if bytes[0] != READY {
            return Err(SandboxError::UnsupportedIsolation(
                "unexpected bytes before exec shim acknowledgement".into(),
            ));
        }
        *ready = true;
        &bytes[1..]
    } else {
        bytes
    };
    let retained = bytes.len().min(*remaining);
    output.extend_from_slice(&bytes[..retained]);
    *remaining -= retained;
    Ok(retained == bytes.len())
}

fn with_status(mut result: RunResult, status: ExitStatus) -> RunResult {
    result.exit_code = status.code();
    result.signal = status.signal();
    result
}

struct SandboxedChild {
    child: Child,
    pidfd: OwnedFd,
    reaped: bool,
    scope: Option<Scope>,
}

impl SandboxedChild {
    fn new(mut child: Child) -> Result<Self, SandboxError> {
        let pid = Pid::from_child(&child);
        match pidfd_open(pid, PidfdFlags::empty()) {
            Ok(pidfd) => Ok(Self {
                child,
                pidfd,
                reaped: false,
                scope: None,
            }),
            Err(error) => {
                // The trusted shim is still gated. Reap this direct child without releasing it.
                let _ = child.kill();
                let _ = child.wait();
                Err(unsupported(error))
            }
        }
    }

    fn stop(&mut self, result: RunResult) -> Result<RunResult, SandboxError> {
        if let Some(scope) = &self.scope {
            scope.kill();
        }
        match pidfd_send_signal(&self.pidfd, Signal::KILL) {
            Ok(()) | Err(Errno::SRCH) => (),
            Err(error) => return Err(error.into()),
        }
        let status = self.child.wait()?;
        self.reaped = true;
        Ok(with_status(result, status))
    }
}

impl Drop for SandboxedChild {
    fn drop(&mut self) {
        if !self.reaped
            && let Some(scope) = &self.scope
        {
            scope.kill();
        }
        if !self.reaped
            && let Ok(()) | Err(Errno::SRCH) = pidfd_send_signal(&self.pidfd, Signal::KILL)
        {
            let _ = self.child.wait();
        }
    }
}

/// Entrypoint of the dedicated shim. Protocol bytes use fd 1, a full-duplex Unix socket.
pub fn shim_main(argv: &[String]) -> io::Result<()> {
    let bad = |message| io::Error::new(io::ErrorKind::InvalidInput, message);
    let mut release = [0];
    if rustix::io::read(std::io::stdout(), &mut release)? != 1 || release != [RELEASE] {
        return Err(bad("broker did not release supervised execution"));
    }
    match argv {
        [mode, original, host_sentinel] if mode == "probe" => {
            probe_inside(Path::new(original), Path::new(host_sentinel))?;
            acknowledge()?;
            Ok(())
        }
        [
            mode,
            files,
            memory,
            cpu,
            descriptors,
            processes,
            delimiter,
            exe,
            args @ ..,
        ] if (mode == "run" || mode == "stdio" || mode == "harness-relay") && delimiter == "--" => {
            for (resource, limit) in [
                (Resource::Fsize, files),
                (Resource::As, memory),
                (Resource::Cpu, cpu),
                (Resource::Nofile, descriptors),
                (Resource::Nproc, processes),
            ] {
                let limit: u64 = limit.parse().map_err(|_| bad("invalid resource limit"))?;
                limit_resource(resource, limit)?;
            }
            limit_resource(Resource::Core, 0)?;
            acknowledge()?;
            let input = if mode == "stdio" || mode == "harness-relay" {
                Stdio::from(rustix::io::dup(std::io::stdout())?)
            } else {
                Stdio::null()
            };
            if mode == "harness-relay" {
                return harness_relay::shim(exe, args, input);
            }
            Err(Command::new(exe).args(args).stdin(input).exec())
        }
        _ => Err(bad("invalid exec shim arguments")),
    }
}

fn acknowledge() -> io::Result<()> {
    if rustix::io::write(std::io::stdout(), &[READY])? != 1 {
        return Err(io::Error::new(
            io::ErrorKind::WriteZero,
            "could not acknowledge sandbox setup",
        ));
    }
    Ok(())
}

fn limit_resource(resource: Resource, value: u64) -> io::Result<()> {
    setrlimit(
        resource,
        Rlimit {
            current: Some(value),
            maximum: Some(value),
        },
    )?;
    Ok(())
}

fn probe_inside(original: &Path, host_sentinel: &Path) -> io::Result<()> {
    let fail = |message| io::Error::other(message);
    let status = fs::read_to_string("/proc/self/status")?;
    if !status
        .lines()
        .any(|line| line == "CapEff:\t0000000000000000")
        || !status.lines().any(|line| line == "NoNewPrivs:\t1")
    {
        return Err(fail("unexpected effective capabilities or NoNewPrivs"));
    }
    if !status.lines().any(|line| line == "Seccomp:\t2") {
        return Err(fail("seccomp filter is not active"));
    }
    // unshare(0) succeeds without the filter, so EPERM here proves the deny list is in force.
    let denied = Command::new("/bin/busybox")
        .args(["unshare", "/bin/busybox", "true"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()?;
    if denied.status.success()
        || !String::from_utf8_lossy(&denied.stderr).contains("Operation not permitted")
    {
        return Err(fail("seccomp filter does not deny unshare"));
    }
    if fs::read_dir("/proc/self/fd")?.count() > 4 {
        return Err(fail("unexpected inherited descriptors"));
    }
    let net = fs::read_to_string("/proc/self/net/dev")?;
    let interfaces: Vec<_> = net
        .lines()
        .skip(2)
        .filter_map(|line| line.split_once(':').map(|(name, _)| name.trim()))
        .collect();
    if interfaces != ["lo"] {
        return Err(fail("network namespace has interfaces other than loopback"));
    }
    if !matches!(fs::symlink_metadata(original), Err(error) if error.kind() == io::ErrorKind::NotFound)
        || !matches!(fs::symlink_metadata(host_sentinel), Err(error) if error.kind() == io::ErrorKind::NotFound)
    {
        return Err(fail("original workspace path is visible"));
    }
    let vars: Vec<_> = std::env::vars_os().collect();
    if vars.len() != ENV.len()
        || !ENV.iter().all(|&(key, value)| {
            vars.iter()
                .any(|(name, v)| name == OsStr::new(key) && v == OsStr::new(value))
        })
    {
        return Err(fail("environment differs from the strict profile"));
    }
    let nested = Command::new("/bin/busybox")
        .args(["unshare", "-Ur", "/bin/busybox", "true"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if nested.success() {
        return Err(fail("nested user namespaces are enabled"));
    }
    Ok(())
}
