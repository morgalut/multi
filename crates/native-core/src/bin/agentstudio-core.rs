//! `agentstudio-core` — stage 01 FAKE native broker (ADR 0003).
//!
//! Protocol frames travel ONLY over the inherited fd 3 (a `SOCK_STREAM` Unix socket from the
//! runtime's socketpair). stdin is never read and stdout/stderr carry logs only; there is no
//! fallback to stdio. No privileged operations exist in this stage.
//!
//! Exit codes:
//! - 0  peer closed the transport cleanly after a successful handshake
//! - 2  protocol error (pre-handshake non-hello, validation failure, unexpected message,
//!   handshake timeout, close before handshake)
//! - 3  version mismatch (`hello_reject` sent first)
//! - 4  framing error (oversize header, invalid UTF-8/JSON, truncated frame)
//! - 5  transport I/O error
//! - 64 fd 3 missing or not a stream socket (EX_USAGE)
//! - 69 unsupported platform (EX_UNAVAILABLE)

use std::io::Write;
use std::process::ExitCode;

fn log(msg: std::fmt::Arguments<'_>) {
    // Logging must never panic (e.g. on a closed stderr), so errors are ignored.
    let _ = writeln!(std::io::stderr(), "agentstudio-core: {msg}");
}

#[cfg(not(unix))]
fn main() -> ExitCode {
    log(format_args!(
        "unsupported platform: the stage 01 core needs an inherited fd 3 socket (POSIX); no transport is available here"
    ));
    ExitCode::from(69)
}

#[cfg(unix)]
fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let safety = args.iter().any(|arg| arg == "--safety");
    let args: Vec<String> = args.into_iter().filter(|arg| arg != "--safety").collect();
    if let Err(e) = unix::seal_inherited_descriptors() {
        log(format_args!("{e}; refusing to start"));
        return ExitCode::from(69);
    }
    match unix::adopt_protocol_fd() {
        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        Ok(stream) if safety => {
            ExitCode::from(agentstudio_native_core::safety_server::serve(stream, &args))
        }
        #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
        Ok(_stream) if safety => {
            log(format_args!(
                "protocol v2 safety broker is unsupported on this platform"
            ));
            ExitCode::from(69)
        }
        Ok(stream) => ExitCode::from(unix::serve(stream)),
        Err(e) => {
            log(format_args!(
                "cannot use fd 3 as the protocol transport: {e}; refusing to start (no stdio fallback)"
            ));
            ExitCode::from(64)
        }
    }
}

#[cfg(unix)]
mod unix {
    use std::io::{ErrorKind, Write};
    use std::net::Shutdown;
    use std::os::fd::{BorrowedFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    use agentstudio_native_core::broker::Responder;
    use agentstudio_native_core::framing::{
        MAX_FRAME_BYTES, ReadFrameError, encode_frame, read_frame,
    };
    use agentstudio_native_core::protocol::{HANDSHAKE_TIMEOUT_MS, SUPPORTED_PROTOCOL_VERSIONS};
    use rustix::fs::FileType;
    use rustix::io::FdFlags;
    use rustix::net::SocketType;

    use super::log;

    const PROTOCOL_FD: RawFd = 3;

    /// Mark every inherited descriptor except stdio (0-2) and the protocol socket (3)
    /// close-on-exec. Parents such as the VS Code extension host leak non-CLOEXEC descriptors
    /// (log files, IPC sockets) through the runtime worker; Rust's `Command` does not close them,
    /// and Bubblewrap passes them into the sandboxed command. Sealing them here, before anything
    /// is spawned, keeps them out of every child. Fails closed if the table cannot be read.
    pub fn seal_inherited_descriptors() -> Result<(), String> {
        // Collect first so the directory's own descriptor is closed before any flag changes.
        let table = if cfg!(target_os = "linux") {
            "/proc/self/fd"
        } else {
            "/dev/fd"
        };
        let numbers: Vec<RawFd> = std::fs::read_dir(table)
            .map_err(|e| format!("cannot list inherited descriptors ({e})"))?
            .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
            .filter(|&fd: &RawFd| fd > PROTOCOL_FD)
            .collect();
        for fd in numbers {
            // SAFETY: single-threaded start of `main`, nothing else owns or closes descriptors
            // yet; the borrow is used only for fcntl, which reports EBADF itself (the listing
            // descriptor, already closed, is the only expected one).
            let borrowed = unsafe { BorrowedFd::borrow_raw(fd) };
            match rustix::io::fcntl_getfd(borrowed) {
                Ok(flags) if flags.contains(FdFlags::CLOEXEC) => {}
                Ok(flags) => rustix::io::fcntl_setfd(borrowed, flags | FdFlags::CLOEXEC)
                    .map_err(|e| format!("cannot seal inherited fd {fd} ({e})"))?,
                Err(rustix::io::Errno::BADF) => {}
                Err(e) => return Err(format!("cannot inspect inherited fd {fd} ({e})")),
            }
        }
        Ok(())
    }

    /// Validate fd 3 and take ownership of it.
    pub fn adopt_protocol_fd() -> Result<UnixStream, String> {
        // SAFETY: `borrow_raw` requires the fd to stay open while borrowed. This runs first in
        // `main`, single-threaded, and nothing in this process has opened, closed or adopted
        // fd 3; the borrow is used only for kernel probes (`fcntl`, `fstat`, `getsockopt`) that
        // report EBADF themselves if fd 3 is not open, which is how a missing fd is detected.
        let fd = unsafe { BorrowedFd::borrow_raw(PROTOCOL_FD) };
        let flags = rustix::io::fcntl_getfd(fd).map_err(|e| format!("fd 3 is not open ({e})"))?;
        let st = rustix::fs::fstat(fd).map_err(|e| format!("fstat(fd 3) failed ({e})"))?;
        if FileType::from_raw_mode(st.st_mode) != FileType::Socket {
            return Err("fd 3 is not a socket".to_owned());
        }
        match rustix::net::sockopt::socket_type(fd) {
            Ok(SocketType::STREAM) => {}
            Ok(_) => return Err("fd 3 is not a stream socket".to_owned()),
            Err(e) => return Err(format!("getsockopt(fd 3, SO_TYPE) failed ({e})")),
        }
        // Future children must never inherit the broker channel (ADR 0003 §1).
        rustix::io::fcntl_setfd(fd, flags | FdFlags::CLOEXEC)
            .map_err(|e| format!("cannot set CLOEXEC on fd 3 ({e})"))?;
        // SAFETY: fd 3 was verified open above and is a stream socket; no other owner exists in
        // this process, so transferring ownership to an `OwnedFd` cannot cause a double close.
        let owned = unsafe { OwnedFd::from_raw_fd(PROTOCOL_FD) };
        Ok(UnixStream::from(owned))
    }

    /// Run the responder until the transport closes. Returns the process exit code.
    pub fn serve(mut stream: UnixStream) -> u8 {
        let build = format!(
            "{}+{}",
            env!("CARGO_PKG_VERSION"),
            env!("AGENTSTUDIO_TARGET")
        );
        let mut responder = Responder::new(build, SUPPORTED_PROTOCOL_VERSIONS);
        if let Err(e) = stream.set_read_timeout(Some(Duration::from_millis(HANDSHAKE_TIMEOUT_MS))) {
            log(format_args!("cannot set handshake timeout: {e}"));
            return 5;
        }
        loop {
            let value = match read_frame(&mut stream, MAX_FRAME_BYTES) {
                Ok(Some(v)) => v,
                Ok(None) if responder.is_established() => {
                    log(format_args!("peer closed the transport"));
                    return 0;
                }
                Ok(None) => {
                    log(format_args!(
                        "peer closed the transport before the handshake"
                    ));
                    return 2;
                }
                Err(ReadFrameError::Io(e))
                    if !responder.is_established()
                        && matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
                {
                    log(format_args!(
                        "handshake timeout after {HANDSHAKE_TIMEOUT_MS} ms; closing"
                    ));
                    return close(&stream, 2);
                }
                Err(ReadFrameError::Io(e)) => {
                    log(format_args!("transport error: {e}"));
                    return close(&stream, 5);
                }
                Err(e) => {
                    log(format_args!("framing error: {e}; closing without resync"));
                    return close(&stream, 4);
                }
            };
            let was_established = responder.is_established();
            let step = responder.on_message(&value);
            if let Some(note) = &step.note {
                log(format_args!("{note}"));
            }
            if let Some(reply) = &step.reply {
                let written = encode_frame(reply, MAX_FRAME_BYTES)
                    .map_err(|e| e.to_string())
                    .and_then(|f| stream.write_all(&f).map_err(|e| e.to_string()));
                if let Err(e) = written {
                    log(format_args!("cannot send reply: {e}"));
                    return close(&stream, 5);
                }
            }
            if let Some(reason) = &step.close {
                log(format_args!(
                    "closing: {}",
                    format!("{reason:?}").escape_debug()
                ));
                return close(&stream, u8::try_from(reason.exit_code()).unwrap_or(2));
            }
            if !was_established && let Some(v) = responder.version() {
                log(format_args!("handshake complete: protocol version {v}"));
                if let Err(e) = stream.set_read_timeout(None) {
                    log(format_args!("cannot clear handshake timeout: {e}"));
                    return close(&stream, 5);
                }
            }
        }
    }

    fn close(stream: &UnixStream, code: u8) -> u8 {
        let _ = stream.shutdown(Shutdown::Both);
        code
    }
}
