//! Bounded bidirectional relay inside the same verified sandbox profile as commands.
use super::*;
use crate::authorization::mcp_launch::McpLaunchRequest;
use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub struct Relay {
    pub cancel: AtomicBool,
    pub input: Mutex<VecDeque<u8>>,
    pub output: Mutex<Vec<u8>>,
    pub complete: Mutex<Option<Result<RunResult, String>>>,
    pub failure_kind: Mutex<Option<super::harness::HarnessFailureKind>>,
}
pub(super) struct Profile<'a> {
    pub request: &'a McpLaunchRequest,
    pub env: BTreeMap<String, String>,
    pub relay: &'a Relay,
    pub harness: Option<&'a super::harness::PinnedHarnessExecutable>,
    pub relay_socket: Option<&'a OwnedFd>,
}
impl LinuxBwrapSandbox {
    pub fn run_mcp(
        &self,
        scratch: &Path,
        original: &Path,
        request: &McpLaunchRequest,
        secrets: BTreeMap<String, String>,
        relay: Arc<Relay>,
    ) -> Result<RunResult, SandboxError> {
        request
            .digest()
            .map_err(|_| SandboxError::InvalidRequest("invalid MCP launch".into()))?;
        if secrets.keys().collect::<Vec<_>>()
            != request
                .secret_env_names
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>()
            || secrets
                .values()
                .any(|v| v.is_empty() || v.len() > 4096 || v.contains('\0'))
        {
            return Err(SandboxError::InvalidRequest(
                "MCP secret environment mismatch".into(),
            ));
        }
        // Reject both source trees before opening exact-file descriptors for launch.
        for m in &request.mounts {
            if Path::new(&m.host_path).starts_with(original)
                || Path::new(&m.host_path).starts_with(scratch.parent().unwrap_or(scratch))
            {
                return Err(SandboxError::InvalidRequest(
                    "MCP mount overlaps a workspace".into(),
                ));
            }
        }
        let scratch_fd = self.preflight(scratch, original)?;
        if !self.select_runtime(&scratch_fd, original, &relay.cancel)? {
            return Ok(RunResult::new(RunTermination::Cancelled));
        }
        let mut env = request.env.clone();
        env.extend(secrets);
        let profile = Profile {
            request,
            env,
            relay: &relay,
            harness: None,
            relay_socket: None,
        };
        let mut args = vec![
            "stdio".into(),
            FILE_BYTES.to_string().into(),
            ADDRESS_BYTES.to_string().into(),
            "301".into(),
            OPEN_FILES.to_string().into(),
            PROCESSES.to_string().into(),
            "--".into(),
        ];
        args.extend(request.argv.iter().map(OsString::from));
        self.run_profile(
            scratch_fd,
            &args,
            Limits {
                timeout: MAX_TIMEOUT,
                output_bytes: MAX_OUTPUT_BYTES,
            },
            self.launcher(),
            &relay.cancel,
            Some(&profile),
        )
    }
}

pub(super) fn mounts(profile: &Profile<'_>) -> Result<Vec<(OwnedFd, String)>, SandboxError> {
    if let Some(executable) = profile.harness {
        let mut mounts = vec![(executable.fd.try_clone()?, "/tools/harness".into())];
        if let Some(socket) = profile.relay_socket {
            mounts.push((socket.try_clone()?, "/relay/provider.sock".into()));
        }
        return Ok(mounts);
    }
    let root = open(
        "/",
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    profile.request.mounts.iter().map(|m| {
        let path=Path::new(&m.host_path);
        if ["/proc","/sys","/dev"].iter().any(|p|path.starts_with(p)) {
            return Err(SandboxError::InvalidRequest("MCP host mount is outside the supported file profile".into()));
        }
        let fd=openat2(&root,path.strip_prefix("/").map_err(unsupported)?,OFlags::PATH|OFlags::CLOEXEC,Mode::empty(),ResolveFlags::BENEATH|ResolveFlags::NO_SYMLINKS|ResolveFlags::NO_MAGICLINKS)?;
        let info=fstat(&fd)?;
        if !rustix::fs::FileType::from_raw_mode(info.st_mode).is_file() || info.st_mode&0o6022!=0 {
            return Err(SandboxError::InvalidRequest("MCP mounts support only regular files without writable-group/world or set-id bits".into()));
        }
        Ok((fd,m.sandbox_path.clone()))
    }).collect()
}
