//! DISPOSABLE Stage 00 isolation probe (Linux x86_64 only). Not production code.
//! std only: raw syscalls are declared via the libc `syscall` symbol that std already links.
//!
//! Subcommands:
//!   killtree <marker> <prog> [args...]  spawn prog (own process group), SIGKILL ONLY the
//!                                       direct child via pidfd, then scan /proc for survivors
//!                                       whose cmdline contains <marker>.
//!   openat2 <root_dir> <relpath>        try openat2 with several RESOLVE_* flag sets.
//!   landlock                            print the Landlock ABI version (or errno).

use std::ffi::CString;
use std::io::Error;
use std::os::raw::{c_int, c_long};
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::Duration;

extern "C" {
    fn syscall(num: c_long, ...) -> c_long;
}

// x86_64 syscall numbers
const SYS_PIDFD_SEND_SIGNAL: c_long = 424;
const SYS_PIDFD_OPEN: c_long = 434;
const SYS_OPENAT2: c_long = 437;
const SYS_LANDLOCK_CREATE_RULESET: c_long = 444;
const SYS_OPEN: c_long = 2;
const SYS_CLOSE: c_long = 3;

const SIGKILL: c_int = 9;
const O_RDONLY: u64 = 0;
const O_DIRECTORY: u64 = 0o200000;
const O_CLOEXEC: u64 = 0o2000000;
const O_PATH: u64 = 0o10000000;
const RESOLVE_NO_MAGICLINKS: u64 = 0x02;
const RESOLVE_NO_SYMLINKS: u64 = 0x04;
const RESOLVE_BENEATH: u64 = 0x08;

#[repr(C)]
struct OpenHow {
    flags: u64,
    mode: u64,
    resolve: u64,
}

fn errno_str() -> String {
    let e = Error::last_os_error();
    format!("errno={} ({})", e.raw_os_error().unwrap_or(-1), e)
}

fn survivors(marker: &str) -> Vec<(u32, String)> {
    let me = std::process::id();
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir("/proc") {
        for ent in rd.flatten() {
            let Ok(pid) = ent.file_name().to_string_lossy().parse::<u32>() else { continue };
            if pid == me {
                continue;
            }
            if let Ok(raw) = std::fs::read(format!("/proc/{pid}/cmdline")) {
                let cmd = String::from_utf8_lossy(&raw).replace('\0', " ");
                if cmd.contains(marker) && !cmd.contains("isolation-probe") {
                    out.push((pid, cmd.trim().to_string()));
                }
            }
        }
    }
    out
}

fn killtree(marker: &str, prog: &str, args: &[String]) -> i32 {
    let mut child = match Command::new(prog)
        .args(args)
        .stdin(Stdio::null())
        .process_group(0)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            println!("killtree: spawn failed: {e}");
            return 2;
        }
    };
    let pid = child.id();
    std::thread::sleep(Duration::from_millis(1500));
    let before = survivors(marker);
    println!("killtree: child pid={pid}; processes matching marker before kill: {}", before.len());
    for (p, c) in &before {
        println!("  before: pid={p} cmd={c}");
    }
    let pidfd = unsafe { syscall(SYS_PIDFD_OPEN, pid as c_int, 0 as c_int) };
    if pidfd < 0 {
        println!("killtree: pidfd_open failed: {}", errno_str());
        return 2;
    }
    let r = unsafe {
        syscall(SYS_PIDFD_SEND_SIGNAL, pidfd as c_int, SIGKILL, std::ptr::null::<u8>(), 0 as c_int)
    };
    println!("killtree: pidfd_send_signal(SIGKILL) to direct child only -> {r}");
    let st = child.wait();
    println!("killtree: child wait -> {st:?}");
    unsafe { syscall(SYS_CLOSE, pidfd as c_int) };
    std::thread::sleep(Duration::from_millis(700));
    let after = survivors(marker);
    for (p, c) in &after {
        println!("  SURVIVOR: pid={p} cmd={c}");
    }
    println!("killtree: survivors_after={}", after.len());
    if before.len() >= 2 && after.is_empty() { 0 } else { 1 }
}

fn openat2_probe(root: &str, rel: &str) -> i32 {
    let croot = CString::new(root).unwrap();
    let dfd = unsafe {
        syscall(SYS_OPEN, croot.as_ptr(), (O_PATH | O_DIRECTORY | O_CLOEXEC) as c_int, 0 as c_int)
    };
    if dfd < 0 {
        println!("openat2: open root failed: {}", errno_str());
        return 2;
    }
    let crel = CString::new(rel).unwrap();
    let cases: [(&str, u64); 3] = [
        ("none", 0),
        ("RESOLVE_BENEATH", RESOLVE_BENEATH),
        (
            "RESOLVE_BENEATH|RESOLVE_NO_SYMLINKS|RESOLVE_NO_MAGICLINKS",
            RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS,
        ),
    ];
    for (name, resolve) in cases {
        let how = OpenHow { flags: O_RDONLY | O_CLOEXEC, mode: 0, resolve };
        let fd = unsafe {
            syscall(SYS_OPENAT2, dfd as c_int, crel.as_ptr(), &how as *const OpenHow, std::mem::size_of::<OpenHow>())
        };
        if fd < 0 {
            println!("openat2 rel={rel} resolve={name} -> DENIED {}", errno_str());
        } else {
            println!("openat2 rel={rel} resolve={name} -> OPENED fd={fd}");
            unsafe { syscall(SYS_CLOSE, fd as c_int) };
        }
    }
    0
}

fn landlock() -> i32 {
    // LANDLOCK_CREATE_RULESET_VERSION = 1
    let v = unsafe { syscall(SYS_LANDLOCK_CREATE_RULESET, std::ptr::null::<u8>(), 0usize, 1u32) };
    if v < 0 {
        println!("landlock: unavailable {}", errno_str());
        1
    } else {
        println!("landlock: abi_version={v}");
        0
    }
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let code = match a.get(1).map(String::as_str) {
        Some("killtree") if a.len() >= 4 => killtree(&a[2], &a[3], &a[4..]),
        Some("openat2") if a.len() == 4 => openat2_probe(&a[2], &a[3]),
        Some("landlock") => landlock(),
        _ => {
            eprintln!("usage: isolation-probe killtree <marker> <prog> [args..] | openat2 <root> <rel> | landlock");
            64
        }
    };
    std::process::exit(code);
}
