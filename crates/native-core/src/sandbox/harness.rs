//! Experimental, unregistered static harness containment. No provider relay or enablement.
//! This profile removes command applets, not execve/self-exec capability. A verified tool/startup
//! gate and inference-only relay remain mandatory before an executable provider route is wired.
use super::*;
use crate::authorization::harness_launch::HarnessLaunchRequest;
use crate::authorization::harness_launch::HarnessRelayLaunchRequest;
use crate::workspace::{ScopedContext, WorkspaceSnapshot};
use sha2::{Digest, Sha256};
use std::io::{Seek, SeekFrom};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HarnessFailureKind {
    AddressLimit,
    ThreadLimit,
    ConfigInvalid,
    ExecutionFailed,
    Timeout,
    OutputLimit,
    Unknown,
}
impl HarnessFailureKind {
    /// Diagnostic classification only; never permission evidence. No raw child output escapes.
    pub fn classify(result: &Result<RunResult, SandboxError>) -> Option<Self> {
        let result = match result {
            Ok(result) => result,
            Err(SandboxError::Io(error)) => {
                return Some(match error.raw_os_error() {
                    Some(12) => Self::AddressLimit,
                    Some(11) => Self::ThreadLimit,
                    _ => Self::Unknown,
                });
            }
            Err(_) => return Some(Self::ExecutionFailed),
        };
        match result.termination {
            RunTermination::TimedOut => return Some(Self::Timeout),
            RunTermination::OutputLimit => return Some(Self::OutputLimit),
            RunTermination::Cancelled => return None,
            RunTermination::Exited if result.exit_code == Some(0) => return None,
            RunTermination::Exited => {}
        }
        let bytes = &result.stderr[result.stderr.len().saturating_sub(8192)..];
        let text = String::from_utf8_lossy(bytes).to_ascii_lowercase();
        if [
            "memory allocation of",
            "out of memory",
            "cannot allocate memory",
            "failed to allocate",
            "allocation failed",
            "failed to map segment",
            "cannot map",
        ]
        .iter()
        .any(|pattern| text.contains(pattern))
        {
            Some(Self::AddressLimit)
        } else if [
            "failed to spawn thread",
            "resource temporarily unavailable",
            "os error 11",
        ]
        .iter()
        .any(|pattern| text.contains(pattern))
        {
            Some(Self::ThreadLimit)
        } else if [
            "error loading config",
            "error parsing config",
            "failed to load config",
            "invalid configuration",
            "unknown field",
            "unknown variant",
        ]
        .iter()
        .any(|pattern| text.contains(pattern))
        {
            Some(Self::ConfigInvalid)
        } else {
            Some(Self::ExecutionFailed)
        }
    }
}

#[cfg(test)]
mod diagnostic_tests {
    use super::*;
    #[test]
    fn harness_failure_diagnostics_are_bounded_fixed_classifications() {
        for (message, expected) in [
            (
                "private-token memory allocation of 1024 bytes failed",
                HarnessFailureKind::AddressLimit,
            ),
            (
                "failed to spawn thread: resource temporarily unavailable",
                HarnessFailureKind::ThreadLimit,
            ),
            (
                "error loading config: private-source",
                HarnessFailureKind::ConfigInvalid,
            ),
            (
                "arbitrary private source",
                HarnessFailureKind::ExecutionFailed,
            ),
        ] {
            let mut result = RunResult::new(RunTermination::Exited);
            result.exit_code = Some(1);
            result.stderr = message.as_bytes().into();
            let actual = HarnessFailureKind::classify(&Ok(result)).unwrap();
            assert_eq!(actual, expected);
            let wire = serde_json::to_string(&actual).unwrap();
            assert!(!wire.contains("private"));
        }
        let mut result = RunResult::new(RunTermination::Exited);
        result.exit_code = Some(1);
        result.stderr = b"out of memory".to_vec();
        result.stderr.extend(vec![b'x'; 8192]);
        assert_eq!(
            HarnessFailureKind::classify(&Ok(result)),
            Some(HarnessFailureKind::ExecutionFailed)
        );
        assert_eq!(
            HarnessFailureKind::classify(&Ok(RunResult::new(RunTermination::TimedOut))),
            Some(HarnessFailureKind::Timeout)
        );
        assert_eq!(
            HarnessFailureKind::classify(&Ok(RunResult::new(RunTermination::Cancelled))),
            None
        );
    }
}

pub struct PinnedHarnessExecutable {
    pub(super) fd: OwnedFd,
    state: rustix::fs::Stat,
}
impl PinnedHarnessExecutable {
    /// Exact regular static x86_64 ELF, opened without following symlinks. The expected hash
    /// must come from the trusted approved reference record, never a harness capability claim.
    pub fn open(path: &Path, expected: &str) -> Result<Self, SandboxError> {
        if expected.len() != 64
            || !expected
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(SandboxError::InvalidRequest(
                "invalid harness executable pin".into(),
            ));
        }
        let root = open(
            "/",
            OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        let relative = path.strip_prefix("/").map_err(unsupported)?;
        if !path.is_absolute()
            || path
                .components()
                .any(|p| !matches!(p, Component::RootDir | Component::Normal(_)))
            || ["/proc", "/sys", "/dev"]
                .iter()
                .any(|root| path.starts_with(root))
        {
            return Err(SandboxError::InvalidRequest(
                "harness executable path is not normalized".into(),
            ));
        }
        let fd = openat2(
            &root,
            relative,
            OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
        )?;
        let state = fstat(&fd)?;
        if !rustix::fs::FileType::from_raw_mode(state.st_mode).is_file()
            || state.st_mode & 0o6022 != 0
            || state.st_mode & 0o111 == 0
            || ![0, geteuid().as_raw()].contains(&state.st_uid)
            || !(64..=512 * 1024 * 1024).contains(&state.st_size)
            || state.st_nlink != 1
        {
            return Err(SandboxError::InvalidRequest(
                "unsupported harness executable metadata".into(),
            ));
        }
        let mut file = fs::File::from(fd);
        let mut hash = Sha256::new();
        let mut size = 0u64;
        let mut chunk = [0u8; 65536];
        loop {
            let count = file.read(&mut chunk)?;
            if count == 0 {
                break;
            }
            size += count as u64;
            if size > state.st_size as u64 {
                return Err(SandboxError::InvalidRequest(
                    "harness executable changed while hashing".into(),
                ));
            }
            hash.update(&chunk[..count]);
        }
        let digest = format!("{:x}", hash.finalize());
        if size != state.st_size as u64 || digest != expected || !same_state(&state, &fstat(&file)?)
        {
            return Err(SandboxError::InvalidRequest(
                "harness executable pin or identity changed".into(),
            ));
        }
        file.seek(SeekFrom::Start(0))?;
        let mut header = [0; 64];
        file.read_exact(&mut header)?;
        let u16le = |i| u16::from_le_bytes([header[i], header[i + 1]]);
        if &header[..7] != b"\x7fELF\x02\x01\x01"
            || ![2, 3].contains(&u16le(16))
            || u16le(18) != 62
            || u16le(52) != 64
            || u16le(54) != 56
            || !(1..=256).contains(&u16le(56))
        {
            return Err(SandboxError::InvalidRequest(
                "harness requires supported static x86_64 ELF".into(),
            ));
        }
        let offset = u64::from_le_bytes(header[32..40].try_into().expect("header range"));
        if offset
            .checked_add(u16le(56) as u64 * 56)
            .is_none_or(|end| end > size)
        {
            return Err(SandboxError::InvalidRequest(
                "invalid harness ELF program table".into(),
            ));
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut executable_load = false;
        for _ in 0..u16le(56) {
            let mut entry = [0; 56];
            file.read_exact(&mut entry)?;
            let kind = u32::from_le_bytes(entry[..4].try_into().expect("program header"));
            if kind == 3 {
                return Err(SandboxError::InvalidRequest(
                    "dynamic harness interpreter is unsupported".into(),
                ));
            }
            if kind == 1 && u32::from_le_bytes(entry[4..8].try_into().expect("flags")) & 1 != 0 {
                executable_load = true;
            }
        }
        if !executable_load {
            return Err(SandboxError::InvalidRequest(
                "harness ELF lacks executable load segment".into(),
            ));
        }
        Ok(Self {
            fd: file.into(),
            state,
        })
    }
    fn verify(&self) -> Result<(), SandboxError> {
        if !same_state(&self.state, &fstat(&self.fd)?) {
            return Err(SandboxError::InvalidRequest(
                "pinned harness executable changed".into(),
            ));
        }
        Ok(())
    }
}
fn same_state(a: &rustix::fs::Stat, b: &rustix::fs::Stat) -> bool {
    a.st_dev == b.st_dev
        && a.st_ino == b.st_ino
        && a.st_size == b.st_size
        && a.st_mode == b.st_mode
        && a.st_uid == b.st_uid
        && a.st_nlink == b.st_nlink
        && a.st_mtime == b.st_mtime
        && a.st_mtime_nsec == b.st_mtime_nsec
        && a.st_ctime == b.st_ctime
        && a.st_ctime_nsec == b.st_ctime_nsec
}
impl LinuxBwrapSandbox {
    /// Native containment only. The broker must consume a HarnessLaunchRequest-purpose receipt
    /// before dispatch. This is intentionally not registered by any RPC/provider route.
    pub fn run_harness_profile(
        &self,
        snapshot: &WorkspaceSnapshot,
        context: &ScopedContext,
        request: &HarnessLaunchRequest,
        relay: Arc<mcp::Relay>,
    ) -> Result<RunResult, SandboxError> {
        self.run_harness_inner(snapshot, context, request, relay, None)
    }
    pub fn run_harness_relay_profile(
        &self,
        snapshot: &WorkspaceSnapshot,
        context: &ScopedContext,
        request: &HarnessRelayLaunchRequest,
        token: &str,
        relay: Arc<mcp::Relay>,
    ) -> Result<RunResult, SandboxError> {
        request
            .digest()
            .map_err(|_| SandboxError::InvalidRequest("invalid harness relay binding".into()))?;
        if token.len() != 64
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || format!("{:x}", Sha256::digest(token.as_bytes())) != request.synthetic_token_digest
        {
            return Err(SandboxError::InvalidRequest(
                "invalid synthetic relay token".into(),
            ));
        }
        self.run_harness_inner(
            snapshot,
            context,
            &request.harness,
            relay,
            Some((request, token)),
        )
    }
    fn run_harness_inner(
        &self,
        snapshot: &WorkspaceSnapshot,
        context: &ScopedContext,
        request: &HarnessLaunchRequest,
        relay: Arc<mcp::Relay>,
        inference: Option<(&HarnessRelayLaunchRequest, &str)>,
    ) -> Result<RunResult, SandboxError> {
        request
            .digest()
            .map_err(|_| SandboxError::InvalidRequest("invalid harness profile binding".into()))?;
        snapshot.verify_original_unchanged().map_err(unsupported)?;
        context.verify_integrity().map_err(unsupported)?;
        if context.base_commit() != snapshot.base_commit()
            || context.manifest_digest() != snapshot.manifest_digest()
            || request.base_commit != snapshot.base_commit()
            || request.snapshot_digest != snapshot.manifest_digest()
            || request.context_digest != context.bundle_digest()
        {
            return Err(SandboxError::InvalidRequest(
                "harness context/base pin mismatch".into(),
            ));
        }
        let path = Path::new(&request.launch.mounts[0].host_path);
        if path.starts_with(snapshot.original_root())
            || path.starts_with(context.root().parent().unwrap_or(context.root()))
        {
            return Err(SandboxError::InvalidRequest(
                "harness executable overlaps workspace".into(),
            ));
        }
        let executable = PinnedHarnessExecutable::open(path, &request.executable_digest)?;
        let scratch = self.preflight(context.root(), snapshot.original_root())?;
        if !self.select_runtime(&scratch, snapshot.original_root(), &relay.cancel)? {
            return Ok(RunResult::new(RunTermination::Cancelled));
        }
        let address_bytes = inference.map_or(ADDRESS_BYTES, |(relay, _)| relay.address_space_bytes);
        require_address_envelope(address_bytes, self.launcher().is_some())?;
        executable.verify()?;
        context.verify_integrity().map_err(unsupported)?;
        snapshot.verify_original_unchanged().map_err(unsupported)?;
        let socket = inference
            .map(|(relay, _)| {
                let path = Path::new(&relay.relay_socket_path);
                if path.starts_with(snapshot.original_root())
                    || path.starts_with(context.root().parent().unwrap_or(context.root()))
                {
                    return Err(SandboxError::InvalidRequest(
                        "relay overlaps workspace".into(),
                    ));
                }
                let root = open(
                    "/",
                    OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
                    Mode::empty(),
                )?;
                let parent = openat2(
                    &root,
                    path.parent()
                        .ok_or_else(|| SandboxError::InvalidRequest("invalid relay parent".into()))?
                        .strip_prefix("/")
                        .map_err(unsupported)?,
                    OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
                    Mode::empty(),
                    ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
                )?;
                let parent_stat = fstat(&parent)?;
                let fd = openat2(
                    &parent,
                    Path::new(path.file_name().ok_or_else(|| {
                        SandboxError::InvalidRequest("invalid relay socket name".into())
                    })?),
                    OFlags::PATH | OFlags::CLOEXEC,
                    Mode::empty(),
                    ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
                )?;
                let info = fstat(&fd)?;
                if parent_stat.st_uid != geteuid().as_raw()
                    || parent_stat.st_mode & 0o7777 != 0o700
                    || info.st_uid != geteuid().as_raw()
                    || info.st_mode & 0o7777 != 0o600
                    || !rustix::fs::FileType::from_raw_mode(info.st_mode).is_socket()
                    || info.st_nlink != 1
                {
                    return Err(SandboxError::InvalidRequest(
                        "relay requires an owned0600 socket in an owned0700 directory".into(),
                    ));
                }
                Ok(fd)
            })
            .transpose()?;
        let mut env = request.launch.env.clone();
        if let Some((_, token)) = inference {
            env.insert("OPENAI_API_KEY".into(), token.into());
            env.insert("AGENTSTUDIO_RELAY_MODEL".into(), request.model_id.clone());
            env.insert(
                "AGENTSTUDIO_RELAY_TIMEOUT_MS".into(),
                request.timeout_ms.to_string(),
            );
        }
        let profile = mcp::Profile {
            request: &request.launch,
            env,
            relay: &relay,
            harness: Some(&executable),
            relay_socket: socket.as_ref(),
        };
        let mut args = vec![
            if inference.is_some() {
                "harness-relay".into()
            } else {
                "stdio".into()
            },
            FILE_BYTES.to_string().into(),
            address_bytes.to_string().into(),
            (request.timeout_ms / 1000 + 1).to_string().into(),
            OPEN_FILES.to_string().into(),
            PROCESSES.to_string().into(),
            "--".into(),
        ];
        args.extend(request.launch.argv.iter().map(OsString::from));
        self.run_profile(
            scratch,
            &args,
            Limits {
                timeout: Duration::from_millis(request.timeout_ms),
                output_bytes: request.max_output_bytes as usize,
            },
            self.launcher(),
            &relay.cancel,
            Some(&profile),
        )
    }
}

fn require_address_envelope(bytes: u64, aggregate: bool) -> Result<(), SandboxError> {
    if ![ADDRESS_BYTES, 1_073_741_824].contains(&bytes) {
        return Err(SandboxError::InvalidRequest(
            "unsupported address-space envelope".into(),
        ));
    }
    if bytes > ADDRESS_BYTES && !aggregate {
        return Err(SandboxError::UnsupportedIsolation("expanded harness virtual address envelope requires verified aggregate memory and task limits".into()));
    }
    Ok(())
}

#[cfg(test)]
mod address_tests {
    use super::*;
    #[test]
    fn expanded_virtual_space_never_uses_degraded_physical_enforcement() {
        assert!(require_address_envelope(ADDRESS_BYTES, false).is_ok());
        assert!(require_address_envelope(1_073_741_824, false).is_err());
        assert!(require_address_envelope(1_073_741_824, true).is_ok());
        assert!(require_address_envelope(2_147_483_648, true).is_err());
        assert!(require_address_envelope(805_306_368, true).is_err());
    }
}
