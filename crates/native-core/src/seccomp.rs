//! Hand-assembled classic-BPF seccomp filter for the strict Linux x86_64 sandbox.
//!
//! Bubblewrap reads this program (an array of `struct sock_filter`) from `--seccomp FD` and
//! installs it with `NO_NEW_PRIVS` immediately before it executes the trusted exec shim, so the
//! shim, the approved command and all descendants inherit it. No crate dependency is used: the
//! program is small, fixed, and covered by an interpreter-based unit test below.
//!
//! Policy: default allow, plus a deny list. The namespace, capability, rlimit and filesystem
//! profile remain the primary boundary; this filter removes kernel attack surface that an
//! unprivileged process inside that boundary could still reach, and escape primitives that are
//! otherwise blocked only by missing capabilities or the userns limit (defense in depth):
//!
//! - Non-x86_64 audit architectures and x32 syscall numbers (`nr >= 0x4000_0000`) kill the
//!   process, so the per-number deny list cannot be bypassed through another ABI.
//! - Process inspection and memory access across processes: `ptrace`, `process_vm_readv`,
//!   `process_vm_writev`, `pidfd_getfd`, `process_madvise`, `kcmp`.
//! - Kernel code loading and replacement: `kexec_load`, `kexec_file_load`, `init_module`,
//!   `finit_module`, `delete_module`, `uselib`.
//! - Large, historically exploit-prone kernel subsystems not needed by approved commands: `bpf`,
//!   `perf_event_open`, `userfaultfd`, `io_uring_setup`, `io_uring_enter`, `io_uring_register`,
//!   and the kernel keyring (`keyctl`, `add_key`, `request_key`).
//! - Mount and namespace manipulation: `mount`, `umount2`, `pivot_root`, `move_mount`,
//!   `open_tree`, `open_tree_attr`, `fsopen`, `fsconfig`, `fsmount`, `fspick`, `mount_setattr`,
//!   `unshare`, `setns`, and `clone` whose flags request any new namespace.
//! - `clone3` returns `ENOSYS`, not `EPERM`: its flags live in user memory that cBPF cannot
//!   inspect, and glibc falls back to `clone` (whose flags are checked) only on `ENOSYS`.
//! - Host-global state and devices: `swapon`, `swapoff`, `reboot`, `acct`, `settimeofday`,
//!   `clock_settime`, `clock_adjtime`, `adjtimex`, `iopl`, `ioperm`, `syslog`, `vhangup`,
//!   `quotactl`, `quotactl_fd`, `nfsservctl`, `lookup_dcookie`, `_sysctl`.
//! - File-handle opening that bypasses path checks: `name_to_handle_at`, `open_by_handle_at`.
//! - Terminal input injection: `ioctl` with `TIOCSTI` or `TIOCLINUX`.
//! - Execution-domain changes: `personality` other than `PER_LINUX` (0) or the query value
//!   `0xffff_ffff`, e.g. `READ_IMPLIES_EXEC` or `ADDR_NO_RANDOMIZE`.
//!
//! Argument checks compare the low 32 bits only. The kernel truncates `clone` flags
//! (`lower_32_bits`), `ioctl` commands and `personality` values to 32 bits, so high bits cannot be
//! used to slip past an exact comparison.

use std::io::{self, PipeReader, Write};

/// `AUDIT_ARCH_X86_64` from `<linux/audit.h>`.
pub const AUDIT_ARCH_X86_64: u32 = 0xC000_003E;
/// Syscall numbers at or above this bit belong to the x32 ABI.
pub const X32_SYSCALL_BIT: u32 = 0x4000_0000;
pub const RET_KILL_PROCESS: u32 = 0x8000_0000;
pub const RET_ERRNO: u32 = 0x0005_0000;
pub const RET_ALLOW: u32 = 0x7FFF_0000;
pub const EPERM: u32 = 1;
pub const ENOSYS: u32 = 38;
/// Kernel limit `BPF_MAXINSNS`.
pub const MAX_INSTRUCTIONS: usize = 4096;

pub const NR_IOCTL: u32 = 16;
pub const NR_CLONE: u32 = 56;
pub const NR_PERSONALITY: u32 = 135;
pub const NR_CLONE3: u32 = 435;

/// Syscalls that always fail with `EPERM` (x86_64 numbers from `asm/unistd_64.h`).
pub const DENIED_SYSCALLS: [(&str, u32); 53] = [
    ("ptrace", 101),
    ("syslog", 103),
    ("uselib", 134),
    ("vhangup", 153),
    ("pivot_root", 155),
    ("_sysctl", 156),
    ("adjtimex", 159),
    ("acct", 163),
    ("settimeofday", 164),
    ("mount", 165),
    ("umount2", 166),
    ("swapon", 167),
    ("swapoff", 168),
    ("reboot", 169),
    ("iopl", 172),
    ("ioperm", 173),
    ("init_module", 175),
    ("delete_module", 176),
    ("quotactl", 179),
    ("nfsservctl", 180),
    ("lookup_dcookie", 212),
    ("clock_settime", 227),
    ("kexec_load", 246),
    ("add_key", 248),
    ("request_key", 249),
    ("keyctl", 250),
    ("unshare", 272),
    ("perf_event_open", 298),
    ("name_to_handle_at", 303),
    ("open_by_handle_at", 304),
    ("clock_adjtime", 305),
    ("setns", 308),
    ("process_vm_readv", 310),
    ("process_vm_writev", 311),
    ("kcmp", 312),
    ("finit_module", 313),
    ("kexec_file_load", 320),
    ("bpf", 321),
    ("userfaultfd", 323),
    ("io_uring_setup", 425),
    ("io_uring_enter", 426),
    ("io_uring_register", 427),
    ("open_tree", 428),
    ("move_mount", 429),
    ("fsopen", 430),
    ("fsconfig", 431),
    ("fsmount", 432),
    ("fspick", 433),
    ("pidfd_getfd", 438),
    ("process_madvise", 440),
    ("mount_setattr", 442),
    ("quotactl_fd", 443),
    ("open_tree_attr", 467),
];

/// `CLONE_NEWNS | CLONE_NEWCGROUP | CLONE_NEWUTS | CLONE_NEWIPC | CLONE_NEWUSER | CLONE_NEWPID |
/// CLONE_NEWNET`. (`CLONE_NEWTIME` is only accepted by `unshare`/`clone3`, both denied.)
pub const CLONE_NAMESPACE_FLAGS: u32 = 0x7E02_0000;
pub const TIOCSTI: u32 = 0x5412;
pub const TIOCLINUX: u32 = 0x541C;
pub const PER_LINUX: u32 = 0;
pub const PERSONALITY_QUERY: u32 = 0xFFFF_FFFF;

const LD_W_ABS: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS
const JEQ_K: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const JGE_K: u16 = 0x35; // BPF_JMP | BPF_JGE | BPF_K
const JSET_K: u16 = 0x45; // BPF_JMP | BPF_JSET | BPF_K
const RET_K: u16 = 0x06; // BPF_RET | BPF_K

// Offsets into `struct seccomp_data` (little-endian x86_64).
const OFFSET_NR: u32 = 0;
const OFFSET_ARCH: u32 = 4;
const fn offset_arg_low(index: u32) -> u32 {
    16 + 8 * index
}

/// One `struct sock_filter`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SockFilter {
    pub code: u16,
    pub jt: u8,
    pub jf: u8,
    pub k: u32,
}

const fn stmt(code: u16, k: u32) -> SockFilter {
    SockFilter {
        code,
        jt: 0,
        jf: 0,
        k,
    }
}

const fn jump(code: u16, k: u32, jt: u8, jf: u8) -> SockFilter {
    SockFilter { code, jt, jf, k }
}

/// Assemble the filter.
pub fn program() -> Vec<SockFilter> {
    let deny = RET_ERRNO | EPERM;
    let mut p = vec![
        stmt(LD_W_ABS, OFFSET_ARCH),
        jump(JEQ_K, AUDIT_ARCH_X86_64, 1, 0),
        stmt(RET_K, RET_KILL_PROCESS),
        stmt(LD_W_ABS, OFFSET_NR),
        jump(JGE_K, X32_SYSCALL_BIT, 0, 1),
        stmt(RET_K, RET_KILL_PROCESS),
    ];
    for (_, nr) in DENIED_SYSCALLS.iter() {
        p.extend([jump(JEQ_K, *nr, 0, 1), stmt(RET_K, deny)]);
    }
    p.extend([
        jump(JEQ_K, NR_CLONE3, 0, 1),
        stmt(RET_K, RET_ERRNO | ENOSYS),
        // clone(flags, ...): deny any namespace flag.
        jump(JEQ_K, NR_CLONE, 0, 4),
        stmt(LD_W_ABS, offset_arg_low(0)),
        jump(JSET_K, CLONE_NAMESPACE_FLAGS, 0, 1),
        stmt(RET_K, deny),
        stmt(RET_K, RET_ALLOW),
        // ioctl(fd, cmd, ...): deny terminal input injection.
        jump(JEQ_K, NR_IOCTL, 0, 5),
        stmt(LD_W_ABS, offset_arg_low(1)),
        jump(JEQ_K, TIOCSTI, 2, 0),
        jump(JEQ_K, TIOCLINUX, 1, 0),
        stmt(RET_K, RET_ALLOW),
        stmt(RET_K, deny),
        // personality(persona): allow only PER_LINUX and the query value.
        jump(JEQ_K, NR_PERSONALITY, 0, 5),
        stmt(LD_W_ABS, offset_arg_low(0)),
        jump(JEQ_K, PER_LINUX, 2, 0),
        jump(JEQ_K, PERSONALITY_QUERY, 1, 0),
        stmt(RET_K, deny),
        stmt(RET_K, RET_ALLOW),
        stmt(RET_K, RET_ALLOW),
    ]);
    debug_assert!(p.len() <= MAX_INSTRUCTIONS);
    p
}

/// The program in the in-memory layout the kernel expects (8 bytes per instruction).
pub fn program_bytes() -> Vec<u8> {
    program()
        .iter()
        .flat_map(|insn| {
            let mut bytes = [0; 8];
            bytes[..2].copy_from_slice(&insn.code.to_ne_bytes());
            bytes[2] = insn.jt;
            bytes[3] = insn.jf;
            bytes[4..].copy_from_slice(&insn.k.to_ne_bytes());
            bytes
        })
        .collect()
}

/// A close-on-exec pipe whose write end is already closed and whose buffer holds the program.
pub(crate) fn program_pipe() -> io::Result<PipeReader> {
    let bytes = program_bytes();
    bytes_pipe(&bytes)
}

/// Defense in depth for the experimental harness: forbid execveat, retaining the original
/// execve needed by the trusted shim. This does NOT claim to prevent self-execution.
pub(crate) fn harness_program_pipe() -> io::Result<PipeReader> {
    let program = harness_program();
    let bytes: Vec<u8> = program
        .iter()
        .flat_map(|i| {
            let mut bytes = [0; 8];
            bytes[..2].copy_from_slice(&i.code.to_ne_bytes());
            bytes[2] = i.jt;
            bytes[3] = i.jf;
            bytes[4..].copy_from_slice(&i.k.to_ne_bytes());
            bytes
        })
        .collect();
    bytes_pipe(&bytes)
}
fn harness_program() -> Vec<SockFilter> {
    let mut program = program();
    // Insert after ABI verification, while the syscall number is still in the accumulator.
    program.splice(
        6..6,
        [jump(JEQ_K, 322, 0, 1), stmt(RET_K, RET_ERRNO | EPERM)],
    );
    program
}
fn bytes_pipe(bytes: &[u8]) -> io::Result<PipeReader> {
    // The program must fit in the pipe buffer so writing cannot block before bwrap reads it.
    if bytes.len() > 4096 {
        return Err(io::Error::other("seccomp program exceeds the pipe buffer"));
    }
    let (reader, mut writer) = io::pipe()?;
    writer.write_all(bytes)?;
    drop(writer);
    Ok(reader)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn harness_adds_execveat_denial_without_claiming_execve_mediation() {
        let p = harness_program();
        assert_eq!(run(&p, AUDIT_ARCH_X86_64, 322, [0; 6]), RET_ERRNO | EPERM);
        assert_eq!(run(&p, AUDIT_ARCH_X86_64, 59, [0; 6]), RET_ALLOW);
        assert_eq!(run(&p, 0x40000003, 59, [0; 6]), RET_KILL_PROCESS);
        assert_eq!(
            run(&p, AUDIT_ARCH_X86_64, X32_SYSCALL_BIT | 322, [0; 6]),
            RET_KILL_PROCESS
        );
        for (_, nr) in DENIED_SYSCALLS {
            assert_eq!(run(&p, AUDIT_ARCH_X86_64, nr, [0; 6]), RET_ERRNO | EPERM);
        }
    }

    /// Minimal cBPF interpreter for the opcodes this module emits. Panics on anything else,
    /// on out-of-range jumps and on falling off the end, so it also validates the program shape.
    fn run(program: &[SockFilter], arch: u32, nr: u32, args: [u64; 6]) -> u32 {
        let mut data = Vec::with_capacity(64);
        data.extend_from_slice(&nr.to_le_bytes());
        data.extend_from_slice(&arch.to_le_bytes());
        data.extend_from_slice(&0_u64.to_le_bytes());
        for arg in args {
            data.extend_from_slice(&arg.to_le_bytes());
        }
        let mut a = 0_u32;
        let mut pc = 0_usize;
        loop {
            let insn = program[pc];
            let target = |taken: bool| pc + 1 + usize::from(if taken { insn.jt } else { insn.jf });
            pc = match insn.code {
                LD_W_ABS => {
                    let k = insn.k as usize;
                    assert!(k.is_multiple_of(4) && k + 4 <= data.len());
                    a = u32::from_le_bytes(data[k..k + 4].try_into().unwrap());
                    pc + 1
                }
                JEQ_K => target(a == insn.k),
                JGE_K => target(a >= insn.k),
                JSET_K => target(a & insn.k != 0),
                RET_K => return insn.k,
                code => panic!("unexpected opcode {code:#x}"),
            };
            assert!(pc < program.len(), "jump past end of program");
        }
    }

    fn eval(nr: u32, args: [u64; 6]) -> u32 {
        run(&program(), AUDIT_ARCH_X86_64, nr, args)
    }

    const EPERM_RET: u32 = RET_ERRNO | EPERM;

    #[test]
    fn program_is_bounded_and_encoded_as_sock_filter_array() {
        let program = program();
        assert_eq!(program.len(), 6 + 2 * DENIED_SYSCALLS.len() + 20);
        assert!(program.len() <= MAX_INSTRUCTIONS);
        assert_eq!(program.last(), Some(&stmt(RET_K, RET_ALLOW)));
        let bytes = program_bytes();
        assert_eq!(bytes.len(), program.len() * 8);
        // ld [4]; jeq #AUDIT_ARCH_X86_64, 1, 0
        assert_eq!(
            &bytes[..16],
            &[0x20, 0, 0, 0, 4, 0, 0, 0, 0x15, 0, 1, 0, 0x3E, 0, 0, 0xC0]
        );
        // Every jump offset stays inside the program; only jumps carry offsets.
        for (index, insn) in program.iter().enumerate() {
            if ![JEQ_K, JGE_K, JSET_K].contains(&insn.code) {
                assert_eq!((insn.jt, insn.jf), (0, 0));
                continue;
            }
            let end = index + 1 + usize::from(insn.jt.max(insn.jf));
            assert!(
                end < program.len(),
                "instruction {index} jumps out of range"
            );
        }
    }

    #[test]
    fn deny_table_is_sorted_unique_and_excludes_argument_checked_syscalls() {
        let numbers: Vec<_> = DENIED_SYSCALLS.iter().map(|(_, nr)| *nr).collect();
        assert!(numbers.windows(2).all(|pair| pair[0] < pair[1]));
        for nr in [NR_IOCTL, NR_CLONE, NR_PERSONALITY, NR_CLONE3] {
            assert!(!numbers.contains(&nr));
        }
    }

    #[test]
    fn foreign_architectures_and_x32_are_killed() {
        let program = program();
        for arch in [0x4000_0003_u32, 0xC000_00B7, 0x4000_003E, 0] {
            assert_eq!(run(&program, arch, 0, [0; 6]), RET_KILL_PROCESS);
        }
        for nr in [X32_SYSCALL_BIT, X32_SYSCALL_BIT | 101, u32::MAX] {
            assert_eq!(eval(nr, [0; 6]), RET_KILL_PROCESS);
        }
    }

    #[test]
    fn every_listed_syscall_is_denied_with_eperm() {
        let names: Vec<_> = DENIED_SYSCALLS.iter().map(|(name, _)| *name).collect();
        for required in [
            "ptrace",
            "process_vm_readv",
            "process_vm_writev",
            "kexec_load",
            "kexec_file_load",
            "init_module",
            "finit_module",
            "delete_module",
            "bpf",
            "perf_event_open",
            "userfaultfd",
            "keyctl",
            "add_key",
            "request_key",
            "mount",
            "umount2",
            "pivot_root",
            "move_mount",
            "open_tree",
            "fsopen",
            "fsconfig",
            "fsmount",
            "fspick",
            "mount_setattr",
            "unshare",
            "setns",
            "swapon",
            "swapoff",
            "reboot",
            "acct",
            "settimeofday",
            "clock_settime",
            "adjtimex",
            "iopl",
            "ioperm",
            "name_to_handle_at",
            "open_by_handle_at",
            "lookup_dcookie",
            "quotactl",
            "nfsservctl",
            "vhangup",
            "syslog",
            "io_uring_setup",
        ] {
            assert!(names.contains(&required), "{required} is not denied");
        }
        for (name, nr) in DENIED_SYSCALLS.iter() {
            assert_eq!(eval(*nr, [0; 6]), EPERM_RET, "{name}");
        }
        assert_eq!(eval(NR_CLONE3, [0; 6]), RET_ERRNO | ENOSYS);
    }

    #[test]
    fn ordinary_syscalls_are_allowed() {
        // read, write, open, close, mmap, execve, exit_group, openat, wait4, prlimit64, getpid
        for nr in [0, 1, 2, 3, 9, 59, 231, 257, 61, 302, 39] {
            assert_eq!(eval(nr, [0; 6]), RET_ALLOW, "syscall {nr}");
        }
    }

    #[test]
    fn clone_with_namespace_flags_is_denied() {
        // fork-like and thread-like clone flags.
        for flags in [0x11_u64, 0x003D_0F00, 0x0120_0011, 0xFFFF_FFFF_0000_0011] {
            assert_eq!(
                eval(NR_CLONE, [flags, 0, 0, 0, 0, 0]),
                RET_ALLOW,
                "{flags:#x}"
            );
        }
        for flag in [
            0x2_0000_u64,
            0x0200_0000,
            0x0400_0000,
            0x0800_0000,
            0x1000_0000,
            0x2000_0000,
            0x4000_0000,
        ] {
            assert_eq!(
                eval(NR_CLONE, [flag | 0x11, 0, 0, 0, 0, 0]),
                EPERM_RET,
                "{flag:#x}"
            );
        }
    }

    #[test]
    fn terminal_injection_ioctls_are_denied() {
        for cmd in [TIOCSTI, TIOCLINUX] {
            assert_eq!(eval(NR_IOCTL, [0, u64::from(cmd), 0, 0, 0, 0]), EPERM_RET);
            // The kernel truncates the command to 32 bits; high bits must not bypass the check.
            assert_eq!(
                eval(NR_IOCTL, [0, (1 << 32) | u64::from(cmd), 0, 0, 0, 0]),
                EPERM_RET
            );
        }
        // TCGETS and FIONREAD remain available.
        for cmd in [0x5401_u64, 0x541B] {
            assert_eq!(eval(NR_IOCTL, [0, cmd, 0, 0, 0, 0]), RET_ALLOW);
        }
    }

    #[test]
    fn only_default_personality_is_allowed() {
        for persona in [PER_LINUX, PERSONALITY_QUERY] {
            assert_eq!(
                eval(NR_PERSONALITY, [u64::from(persona), 0, 0, 0, 0, 0]),
                RET_ALLOW
            );
        }
        // PER_LINUX32, ADDR_NO_RANDOMIZE, READ_IMPLIES_EXEC
        for persona in [0x8_u64, 0x0004_0000, 0x0040_0000] {
            assert_eq!(eval(NR_PERSONALITY, [persona, 0, 0, 0, 0, 0]), EPERM_RET);
        }
    }

    #[test]
    fn pipe_holds_the_complete_program() {
        use std::io::Read;
        let mut bytes = Vec::new();
        program_pipe().unwrap().read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, program_bytes());
    }
}
