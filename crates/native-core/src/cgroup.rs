//! Aggregate (whole command tree) resource limits through a transient systemd user scope.
//!
//! The broker launches `/usr/bin/bwrap` through `/usr/bin/systemd-run --user --scope`, which asks
//! the user's own systemd manager to create a transient scope with fixed cgroup v2 limits, moves
//! itself into it, then execs Bubblewrap. Untrusted code only starts after the broker releases the
//! exec shim, and the broker only releases it after it has verified from the host side that the
//! child is in the expected scope and that the kernel reports the expected limit values.

use rustix::fs::statfs;
use rustix::process::{Pid, geteuid};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

pub(crate) const SYSTEMD_RUN: &str = "/usr/bin/systemd-run";
/// Whole-tree memory cap (`memory.max`), half the per-process address-space rlimit, so a single
/// process that is within its rlimit can still be stopped by the aggregate cap.
pub(crate) const MEMORY_BYTES: u64 = 256 * 1024 * 1024;
/// Swap is disabled for the tree so `MEMORY_BYTES` is the real bound (`memory.swap.max`).
pub(crate) const SWAP_BYTES: u64 = 0;
/// Whole-tree task cap (`pids.max`, counts threads), including the Bubblewrap supervisor and
/// sandbox init. Lower than the per-user-namespace `RLIMIT_NPROC` of 64.
pub(crate) const TASKS: u64 = 32;
/// Any OOM kill in the tree kills the whole tree (`memory.oom.group`), so a partially killed
/// command cannot continue in an undefined state.
const OOM_POLICY: &str = "kill";
/// One CPU worth of time per period for the whole tree (`cpu.max`).
pub(crate) const CPU_QUOTA_PERCENT: u64 = 100;
const CPU_PERIOD_USEC: u64 = 100_000;
const CGROUP_ROOT: &str = "/sys/fs/cgroup";
const CGROUP2_SUPER_MAGIC: u32 = 0x6367_7270;
const ATTACH_TIMEOUT: Duration = Duration::from_secs(5);
const ATTACH_POLL: Duration = Duration::from_millis(5);
static NEXT_UNIT: AtomicU64 = AtomicU64::new(0);

/// A verified way to start transient user scopes. Constructed only when static preconditions hold.
#[derive(Debug)]
pub(crate) struct ScopeLauncher {
    runtime_dir: PathBuf,
}

// A scrubbed broker environment must not disable discovery of the user's conventional manager.
// Selection grants no trust: detect still validates the selected directory/socket, and attach
// verifies the actual kernel cgroup and every limit before releasing untrusted execution.
fn runtime_directory(provided: Option<OsString>, uid: u32) -> PathBuf {
    provided
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(format!("/run/user/{uid}")))
}

impl ScopeLauncher {
    /// Checks the host preconditions. Any failure means aggregate limits are unavailable.
    pub(crate) fn detect() -> Result<Self, String> {
        for (path, is_directory) in [("/", true), ("/usr", true), ("/usr/bin", true)] {
            root_protected(path, is_directory)?;
        }
        root_protected(SYSTEMD_RUN, false)?;
        let fs = statfs(CGROUP_ROOT).map_err(|e| format!("{CGROUP_ROOT}: {e}"))?;
        if fs.f_type as u32 != CGROUP2_SUPER_MAGIC {
            return Err("unified cgroup v2 hierarchy is not mounted".into());
        }
        let uid = geteuid().as_raw();
        // Preserve an explicit path; an absent variable uses deterministic OS convention. Both
        // paths must pass exactly the same private-owner/socket and kernel readback checks.
        let runtime_dir = runtime_directory(std::env::var_os("XDG_RUNTIME_DIR"), uid);
        let dir = fs::symlink_metadata(&runtime_dir).map_err(|e| e.to_string())?;
        if !normal_absolute(&runtime_dir)
            || runtime_dir.to_str().is_none()
            || !dir.is_dir()
            || dir.uid() != uid
            || dir.mode() & 0o077 != 0
        {
            return Err("XDG_RUNTIME_DIR is not a private directory of the broker user".into());
        }
        let bus = fs::symlink_metadata(runtime_dir.join("bus")).map_err(|e| e.to_string())?;
        if !bus.file_type().is_socket() || bus.uid() != uid {
            return Err("user bus socket is not owned by the broker user".into());
        }
        Ok(Self { runtime_dir })
    }

    /// A `systemd-run` command that will exec the arguments appended by the caller in a new scope.
    pub(crate) fn command(&self, unit: &str) -> Command {
        let mut command = Command::new(SYSTEMD_RUN);
        command
            .env_clear()
            .env("XDG_RUNTIME_DIR", &self.runtime_dir)
            .current_dir("/")
            .args(scope_args(unit));
        command
    }
}

/// Arguments for `systemd-run`; the caller appends the absolute program and its arguments.
pub(crate) fn scope_args(unit: &str) -> Vec<OsString> {
    [
        "--user".to_owned(),
        "--scope".to_owned(),
        "--quiet".to_owned(),
        "--collect".to_owned(),
        format!("--unit={unit}"),
        "--property=MemoryAccounting=yes".to_owned(),
        format!("--property=MemoryMax={MEMORY_BYTES}"),
        format!("--property=MemorySwapMax={SWAP_BYTES}"),
        format!("--property=OOMPolicy={OOM_POLICY}"),
        "--property=TasksAccounting=yes".to_owned(),
        format!("--property=TasksMax={TASKS}"),
        format!("--property=CPUQuota={CPU_QUOTA_PERCENT}%"),
        "--".to_owned(),
    ]
    .map(OsString::from)
    .into()
}

/// A unique, systemd-safe scope name for one sandboxed process tree.
pub(crate) fn unit_name() -> Result<String, String> {
    let mut random = [0_u8; 8];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let random: String = random.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!(
        "agentstudio-sandbox-{}-{}-{random}.scope",
        std::process::id(),
        NEXT_UNIT.fetch_add(1, Ordering::Relaxed)
    ))
}

/// The verified cgroup of one running sandboxed process tree.
#[derive(Debug)]
pub(crate) struct Scope {
    dir: PathBuf,
}

impl Scope {
    /// Waits until `pid` is in the scope `unit` and verifies its limits. `alive` reports whether the
    /// launcher process is still running; the caller must keep `pid` unreaped while it is.
    pub(crate) fn attach(
        pid: Pid,
        unit: &str,
        mut alive: impl FnMut() -> bool,
    ) -> Result<Self, String> {
        let deadline = Instant::now() + ATTACH_TIMEOUT;
        let proc_path = format!("/proc/{}/cgroup", pid.as_raw_nonzero());
        let path = loop {
            let contents = fs::read_to_string(&proc_path).map_err(|e| e.to_string())?;
            if let Some(path) = scope_path(&contents, unit) {
                break path;
            }
            if !alive() {
                return Err("systemd-run exited before entering the transient scope".into());
            }
            if Instant::now() >= deadline {
                return Err("timed out waiting for the transient scope".into());
            }
            std::thread::sleep(ATTACH_POLL);
        };
        let dir = Path::new(CGROUP_ROOT).join(path.strip_prefix("/").unwrap_or(&path));
        let meta = fs::symlink_metadata(&dir).map_err(|e| e.to_string())?;
        if !meta.is_dir() || meta.uid() != geteuid().as_raw() {
            return Err("transient scope is not owned by the broker user".into());
        }
        verify_limits(|name| fs::read_to_string(dir.join(name)))?;
        if !dir.join("cgroup.kill").exists() {
            return Err("cgroup.kill is unavailable".into());
        }
        Ok(Self { dir })
    }

    /// Kills every process in the scope. Errors are ignored: the scope may already be empty and
    /// collected, and the caller additionally kills the direct child through its pidfd.
    pub(crate) fn kill(&self) {
        let _ = fs::write(self.dir.join("cgroup.kill"), "1");
    }
}

fn root_protected(path: &str, is_directory: bool) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{path}: {e}"))?;
    if meta.uid() != 0
        || meta.mode() & 0o6022 != 0
        || (is_directory && !meta.is_dir())
        || (!is_directory && !meta.is_file())
    {
        return Err(format!("{path} is not owned and protected by root"));
    }
    Ok(())
}

fn normal_absolute(path: &Path) -> bool {
    path.is_absolute()
        && path
            .components()
            .all(|part| matches!(part, Component::RootDir | Component::Normal(_)))
}

/// Returns the unified-hierarchy path from `/proc/<pid>/cgroup` if its final component is `unit`.
pub(crate) fn scope_path(contents: &str, unit: &str) -> Option<PathBuf> {
    let mut lines = contents.lines();
    let path = Path::new(lines.next()?.strip_prefix("0::")?);
    if lines.next().is_some()
        || !normal_absolute(path)
        || path.file_name()? != unit
        || path.parent()? == Path::new("/")
    {
        return None;
    }
    Some(path.to_owned())
}

/// Checks the kernel-reported limit files of a scope against the constants above.
pub(crate) fn verify_limits(read: impl Fn(&str) -> io::Result<String>) -> Result<(), String> {
    for (file, expected) in [
        ("memory.max", MEMORY_BYTES.to_string()),
        ("memory.swap.max", SWAP_BYTES.to_string()),
        ("memory.oom.group", "1".to_owned()),
        ("pids.max", TASKS.to_string()),
        (
            "cpu.max",
            format!(
                "{} {CPU_PERIOD_USEC}",
                CPU_PERIOD_USEC * CPU_QUOTA_PERCENT / 100
            ),
        ),
    ] {
        let actual = read(file).map_err(|e| format!("{file}: {e}"))?;
        if actual.trim_end() != expected {
            return Err(format!(
                "{file} is {:?}, expected {expected:?}",
                actual.trim_end()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNIT: &str = "agentstudio-sandbox-1-0-00.scope";

    #[test]
    fn runtime_dir_selection_handles_scrubbed_environment_without_trusting_invalid_values() {
        assert_eq!(
            runtime_directory(None, 1000),
            PathBuf::from("/run/user/1000")
        );
        assert_eq!(runtime_directory(None, 42), PathBuf::from("/run/user/42"));
        assert_eq!(
            runtime_directory(Some("/private/runtime".into()), 1000),
            PathBuf::from("/private/runtime")
        );
        // Provided invalid values must reach the normal validation; never hide them by fallback.
        assert_eq!(runtime_directory(Some("".into()), 1000), PathBuf::from(""));
        assert_eq!(
            runtime_directory(Some("relative".into()), 1000),
            PathBuf::from("relative")
        );
    }

    #[test]
    fn scope_arguments_are_fixed_and_end_with_a_delimiter() {
        let args: Vec<_> = scope_args(UNIT)
            .into_iter()
            .map(|arg| arg.into_string().unwrap())
            .collect();
        assert_eq!(
            args,
            [
                "--user",
                "--scope",
                "--quiet",
                "--collect",
                "--unit=agentstudio-sandbox-1-0-00.scope",
                "--property=MemoryAccounting=yes",
                "--property=MemoryMax=268435456",
                "--property=MemorySwapMax=0",
                "--property=OOMPolicy=kill",
                "--property=TasksAccounting=yes",
                "--property=TasksMax=32",
                "--property=CPUQuota=100%",
                "--",
            ]
        );
    }

    #[test]
    fn launcher_command_has_a_minimal_environment() {
        let launcher = ScopeLauncher {
            runtime_dir: "/run/user/1000".into(),
        };
        let command = launcher.command(UNIT);
        assert_eq!(command.get_program(), SYSTEMD_RUN);
        assert_eq!(command.get_current_dir(), Some(Path::new("/")));
        let envs: Vec<_> = command.get_envs().collect();
        assert_eq!(
            envs,
            [("XDG_RUNTIME_DIR".as_ref(), Some("/run/user/1000".as_ref()))]
        );
        assert_eq!(command.get_args().count(), scope_args(UNIT).len());
    }

    #[test]
    fn unit_names_are_unique_and_safe() {
        let first = unit_name().unwrap();
        let second = unit_name().unwrap();
        assert_ne!(first, second);
        for name in [first, second] {
            assert!(name.starts_with("agentstudio-sandbox-") && name.ends_with(".scope"));
            assert!(
                name.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            );
        }
    }

    #[test]
    fn accepts_only_the_expected_unified_scope_path() {
        let path = format!("/user.slice/user-1000.slice/user@1000.service/app.slice/{UNIT}");
        assert_eq!(
            scope_path(&format!("0::{path}\n"), UNIT),
            Some(PathBuf::from(&path))
        );
        for contents in [
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/other.scope\n".to_owned(),
            format!("0::/{UNIT}\n"),
            format!("0::/app.slice/../{UNIT}\n"),
            format!("0::app.slice/{UNIT}\n"),
            format!("1:name=systemd:/app.slice/{UNIT}\n"),
            format!("0::/app.slice/{UNIT}\n0::/app.slice/{UNIT}\n"),
            String::new(),
        ] {
            assert_eq!(scope_path(&contents, UNIT), None, "{contents:?}");
        }
    }

    #[test]
    fn verifies_kernel_reported_limits() {
        let good = |name: &str| {
            Ok(match name {
                "memory.max" => "268435456\n",
                "memory.swap.max" => "0\n",
                "memory.oom.group" => "1\n",
                "pids.max" => "32\n",
                "cpu.max" => "100000 100000\n",
                _ => unreachable!(),
            }
            .to_owned())
        };
        verify_limits(good).unwrap();
        for (bad_file, bad_value) in [
            ("memory.max", "max"),
            ("memory.swap.max", "max"),
            ("memory.oom.group", "0"),
            ("pids.max", "max"),
            ("cpu.max", "max 100000"),
        ] {
            let read = |name: &str| {
                if name == bad_file {
                    Ok(bad_value.to_owned())
                } else {
                    good(name)
                }
            };
            assert!(verify_limits(read).is_err(), "{bad_file} accepted");
        }
        let missing = |name: &str| {
            if name == "cpu.max" {
                Err(io::Error::from(io::ErrorKind::NotFound))
            } else {
                good(name)
            }
        };
        assert!(verify_limits(missing).is_err());
    }
}
