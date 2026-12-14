//! Linux x86_64 v2 safety broker. This endpoint is reachable only over the inherited private fd 3.
//! Stage 01 remains the default protocol path; v2 is selected explicitly at process startup.

use crate::authorization::{
    ActionRequest, Authority, Authorization, ExecutionPolicy, Mode, UserDecision,
};
use crate::framing::{MAX_FRAME_BYTES, ReadFrameError, encode_frame, read_frame};
use crate::protocol::{
    ErrorCode, HANDSHAKE_TIMEOUT_MS, PROTOCOL_NAME, RpcError, parse_handshake_message,
    parse_session_message,
};
use crate::sandbox::{Limits, LinuxBwrapSandbox, RunResult, RunTermination};
use crate::workspace::WorkspaceSnapshot;
use rustix::fs::{
    FlockOperation, Mode as FsMode, OFlags, ResolveFlags, flock, fstat, fstatfs, open, openat2,
};
use rustix::io::Errno;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::File;
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

mod harness;
mod mcp;
mod mcp_stdio;
mod patch;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bootstrap {
    workspace: PathBuf,
    scratch_parent: PathBuf,
    shim: PathBuf,
    shim_digest: String,
    workspace_id: String,
    session_id: String,
    mode: Mode,
    policy: ExecutionPolicy,
    policy_version: u64,
    trusted: bool,
}

#[derive(Default)]
struct Execution {
    last_action: Option<String>,
    scratch_digest: Option<String>,
    request_digest: Option<String>,
    active: bool,
    complete: Option<Result<RunResult, String>>,
    cancel: Option<Arc<AtomicBool>>,
    thread: Option<JoinHandle<()>>,
}

fn run_command_job(
    job: impl FnOnce() -> Result<RunResult, String> + std::panic::UnwindSafe,
) -> Result<RunResult, String> {
    mcp_stdio::guard_worker_job(job).unwrap_or_else(|fixed| Err(fixed.to_owned()))
}
fn finish_command_execution(owner: &Mutex<Execution>, result: Result<RunResult, String>) {
    if let Ok(mut execution) = owner.lock() {
        execution.active = false;
        execution.complete = Some(result);
    }
}

/// Broker-owned append-only evidence stream: length-prefixed JSON plus SHA-256 checksum.
/// Startup verifies every prior record before this broker can accept an approval.
struct EvidenceJournal {
    file: File,
    anchor: File,
    parent: File,
    sequence: u64,
    bytes: Vec<u8>,
    failed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct JournalAnchor {
    version: u8,
    sequence: u64,
    length: u64,
    sha256: String,
}

impl EvidenceJournal {
    const MAX_BYTES: u64 = 16 * 1024 * 1024;
    const MAX_RECORD: usize = 64 * 1024;

    fn open(parent: &Path, workspace_id: &str) -> Result<Self, RpcError> {
        let relative = parent
            .strip_prefix("/")
            .map_err(|_| unsupported_journal())?;
        if relative.as_os_str().is_empty()
            || relative
                .components()
                .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            return Err(unsupported_journal());
        }
        let root = open(
            "/",
            OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
            FsMode::empty(),
        )
        .map_err(|_| unsupported_journal())?;
        let parent_fd = openat2(
            root,
            relative,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            FsMode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
        )
        .map_err(|_| unsupported_journal())?;
        let info = fstat(&parent_fd).map_err(|_| unsupported_journal())?;
        if info.st_uid != rustix::process::geteuid().as_raw() || info.st_mode & 0o077 != 0 {
            return Err(unsupported_journal());
        }
        let fs_type = fstatfs(&parent_fd)
            .map_err(|_| unsupported_journal())?
            .f_type as u64;
        if !matches!(
            fs_type,
            0xef53 | 0x58465342 | 0x9123683e | 0x01021994 | 0x794c7630
        ) {
            return Err(unsupported_journal());
        }
        let parent = File::from(parent_fd);
        let workspace_hash = format!("{:x}", Sha256::digest(workspace_id.as_bytes()));
        let name = format!("agent-studio-evidence-{workspace_hash}.bin");
        let (fd, journal_created) = open_journal_file(&parent, &name)?;
        let file_info = fstat(&fd).map_err(|_| unsupported_journal())?;
        if !rustix::fs::FileType::from_raw_mode(file_info.st_mode).is_file()
            || file_info.st_uid != rustix::process::geteuid().as_raw()
            || file_info.st_mode & 0o077 != 0
            || file_info.st_nlink != 1
            || u64::try_from(file_info.st_size).unwrap_or(u64::MAX) > Self::MAX_BYTES
        {
            return Err(unsupported_journal());
        }
        let mut file = File::from(fd);
        flock(&file, FlockOperation::NonBlockingLockExclusive).map_err(|_| {
            RpcError::new(
                ErrorCode::Conflict,
                "another native broker owns this workspace evidence journal",
            )
        })?;
        let anchor_name = format!("{name}.head");
        let (anchor_fd, anchor_created) = open_anchor_file(&parent, &anchor_name)?;
        let anchor_info = fstat(&anchor_fd).map_err(|_| unsupported_journal())?;
        if !rustix::fs::FileType::from_raw_mode(anchor_info.st_mode).is_file()
            || anchor_info.st_uid != rustix::process::geteuid().as_raw()
            || anchor_info.st_mode & 0o077 != 0
            || anchor_info.st_nlink != 1
            || u64::try_from(anchor_info.st_size).unwrap_or(u64::MAX) > 1024
        {
            return Err(unsupported_journal());
        }
        let mut anchor = File::from(anchor_fd);
        if journal_created != anchor_created {
            return Err(unsupported_journal());
        }
        let mut verify = file.try_clone().map_err(|_| unsupported_journal())?;
        verify
            .seek(SeekFrom::Start(0))
            .map_err(|_| unsupported_journal())?;
        let mut bytes = Vec::new();
        verify
            .take(Self::MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| unsupported_journal())?;
        if bytes.len() as u64 > Self::MAX_BYTES {
            return Err(unsupported_journal());
        }
        let sequence = Self::verify_records(&bytes)?;
        if journal_created {
            if !bytes.is_empty() {
                return Err(unsupported_journal());
            }
            Self::write_anchor(&mut anchor, 0, &bytes)?;
            rustix::fs::fsync(&parent).map_err(|_| unsupported_journal())?;
        } else {
            let checkpoint = Self::read_anchor(&mut anchor)?;
            if checkpoint.version != 1
                || checkpoint.sequence != sequence
                || checkpoint.length != bytes.len() as u64
                || checkpoint.sha256 != format!("{:x}", Sha256::digest(&bytes))
            {
                return Err(unsupported_journal());
            }
        }
        file.seek(SeekFrom::End(0))
            .map_err(|_| unsupported_journal())?;
        Ok(Self {
            file,
            anchor,
            parent,
            sequence,
            bytes,
            failed: false,
        })
    }

    fn read_anchor(anchor: &mut File) -> Result<JournalAnchor, RpcError> {
        anchor
            .seek(SeekFrom::Start(0))
            .map_err(|_| unsupported_journal())?;
        let mut body = String::new();
        anchor
            .take(1025)
            .read_to_string(&mut body)
            .map_err(|_| unsupported_journal())?;
        if body.len() > 1024 {
            return Err(unsupported_journal());
        }
        serde_json::from_str(&body).map_err(|_| unsupported_journal())
    }

    fn write_anchor(anchor: &mut File, sequence: u64, bytes: &[u8]) -> Result<(), RpcError> {
        let body = serde_json::to_vec(&json!({
            "version": 1,
            "sequence": sequence,
            "length": bytes.len(),
            "sha256": format!("{:x}", Sha256::digest(bytes)),
        }))
        .map_err(|_| unsupported_journal())?;
        anchor.set_len(0).map_err(|_| unsupported_journal())?;
        anchor
            .seek(SeekFrom::Start(0))
            .and_then(|_| anchor.write_all(&body))
            .and_then(|_| anchor.sync_all())
            .map_err(|_| unsupported_journal())
    }

    fn verify_records(bytes: &[u8]) -> Result<u64, RpcError> {
        let mut offset = 0usize;
        let mut sequence = 0u64;
        while offset < bytes.len() {
            if bytes.len() - offset < 4 {
                return Err(unsupported_journal());
            }
            let len = u32::from_be_bytes(
                bytes[offset..offset + 4]
                    .try_into()
                    .map_err(|_| unsupported_journal())?,
            ) as usize;
            offset += 4;
            if len == 0 || len > Self::MAX_RECORD || bytes.len() - offset < len + 32 {
                return Err(unsupported_journal());
            }
            let body = &bytes[offset..offset + len];
            offset += len;
            let checksum = &bytes[offset..offset + 32];
            offset += 32;
            if Sha256::digest(body).as_slice() != checksum {
                return Err(unsupported_journal());
            }
            let record: Value = serde_json::from_slice(body).map_err(|_| unsupported_journal())?;
            sequence += 1;
            if record["sequence"].as_u64() != Some(sequence) {
                return Err(unsupported_journal());
            }
        }
        Ok(sequence)
    }

    fn append(&mut self, mut record: Value) -> Result<(), RpcError> {
        if self.failed {
            return Err(unsupported_journal());
        }
        let result = self.append_record(&mut record);
        if result.is_err() {
            self.failed = true;
        }
        result
    }

    fn append_record(&mut self, record: &mut Value) -> Result<(), RpcError> {
        let object = record.as_object_mut().ok_or_else(unsupported_journal)?;
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or_else(unsupported_journal)?;
        object.insert("sequence".into(), Value::from(self.sequence));
        object.insert("timeUnixMs".into(), Value::from(now_ms()));
        let body = serde_json::to_vec(&record).map_err(|_| unsupported_journal())?;
        if body.is_empty() || body.len() > Self::MAX_RECORD {
            return Err(unsupported_journal());
        }
        let current = self
            .file
            .metadata()
            .map_err(|_| unsupported_journal())?
            .len();
        let record_size = 4u64 + body.len() as u64 + 32;
        if current
            .checked_add(record_size)
            .is_none_or(|size| size > Self::MAX_BYTES)
        {
            return Err(unsupported_journal());
        }
        self.file
            .write_all(&(body.len() as u32).to_be_bytes())
            .map_err(|_| unsupported_journal())?;
        self.file
            .write_all(&body)
            .map_err(|_| unsupported_journal())?;
        self.file
            .write_all(&Sha256::digest(&body))
            .map_err(|_| unsupported_journal())?;
        self.file.sync_all().map_err(|_| unsupported_journal())?;
        self.bytes
            .extend_from_slice(&(body.len() as u32).to_be_bytes());
        self.bytes.extend_from_slice(&body);
        self.bytes.extend_from_slice(&Sha256::digest(&body));
        Self::write_anchor(&mut self.anchor, self.sequence, &self.bytes)?;
        rustix::fs::fsync(&self.parent).map_err(|_| unsupported_journal())?;
        Ok(())
    }
}

fn open_journal_file(parent: &File, name: &str) -> Result<(rustix::fd::OwnedFd, bool), RpcError> {
    let flags = ResolveFlags::BENEATH
        | ResolveFlags::NO_SYMLINKS
        | ResolveFlags::NO_MAGICLINKS
        | ResolveFlags::NO_XDEV;
    match openat2(
        parent,
        name,
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::APPEND | OFlags::CLOEXEC,
        FsMode::RUSR.union(FsMode::WUSR),
        flags,
    ) {
        Ok(fd) => Ok((fd, true)),
        Err(Errno::EXIST) => openat2(
            parent,
            name,
            OFlags::RDWR | OFlags::APPEND | OFlags::CLOEXEC,
            FsMode::empty(),
            flags,
        )
        .map(|fd| (fd, false))
        .map_err(|_| unsupported_journal()),
        Err(_) => Err(unsupported_journal()),
    }
}

fn open_anchor_file(parent: &File, name: &str) -> Result<(rustix::fd::OwnedFd, bool), RpcError> {
    let flags = ResolveFlags::BENEATH
        | ResolveFlags::NO_SYMLINKS
        | ResolveFlags::NO_MAGICLINKS
        | ResolveFlags::NO_XDEV;
    match openat2(
        parent,
        name,
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
        FsMode::RUSR.union(FsMode::WUSR),
        flags,
    ) {
        Ok(fd) => Ok((fd, true)),
        Err(Errno::EXIST) => openat2(
            parent,
            name,
            OFlags::RDWR | OFlags::CLOEXEC,
            FsMode::empty(),
            flags,
        )
        .map(|fd| (fd, false))
        .map_err(|_| unsupported_journal()),
        Err(_) => Err(unsupported_journal()),
    }
}

fn unsupported_journal() -> RpcError {
    RpcError::new(
        ErrorCode::UnsupportedIsolation,
        "private native evidence journal is unavailable or corrupt",
    )
}

struct State {
    snapshot: Option<Arc<WorkspaceSnapshot>>,
    init_error: Option<RpcError>,
    workspace_id: String,
    auth: Mutex<Option<Authorization>>,
    sandbox: LinuxBwrapSandbox,
    identity: Value,
    strict: bool,
    aggregate_limits: bool,
    reason: String,
    journal: Mutex<Option<EvidenceJournal>>,
    execution: Mutex<Execution>,
    patch_store: Mutex<Option<crate::patch::PatchStore>>,
    local_servers: Mutex<std::collections::HashMap<String, mcp_stdio::LocalServer>>,
    harness_contexts:
        Mutex<std::collections::HashMap<String, Arc<crate::workspace::ScopedContext>>>,
}

impl State {
    fn initialization_error(&self) -> RpcError {
        self.init_error.clone().unwrap_or_else(|| {
            RpcError::new(
                ErrorCode::UnsupportedIsolation,
                "workspace snapshot is unavailable",
            )
        })
    }
}

pub fn serve(mut stream: UnixStream, args: &[String]) -> u8 {
    match bootstrap(args).and_then(|config| run(&mut stream, config)) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

fn bootstrap(args: &[String]) -> Result<Bootstrap, u8> {
    let mut values = serde_json::Map::new();
    let mut seen = BTreeSet::new();
    let mut index = 0;
    while index < args.len() {
        let Some(flag) = args.get(index).and_then(|s| s.strip_prefix("--")) else {
            return Err(64);
        };
        if args[index] == "--trusted" {
            if !seen.insert("trusted") {
                return Err(64);
            }
            values.insert("trusted".into(), Value::Bool(true));
            index += 1;
            continue;
        }
        let Some(value) = args.get(index + 1) else {
            return Err(64);
        };
        if !matches!(
            flag,
            "workspace"
                | "scratch-parent"
                | "shim"
                | "shim-digest"
                | "workspace-id"
                | "session-id"
                | "mode"
                | "policy"
                | "policy-version"
        ) || !seen.insert(flag)
        {
            return Err(64);
        }
        if flag == "policy-version" {
            let Ok(version) = value.parse::<u64>() else {
                return Err(64);
            };
            values.insert("policy_version".into(), Value::Number(version.into()));
        } else {
            values.insert(flag.replace('-', "_"), Value::String(value.clone()));
        }
        index += 2;
    }
    let config: Bootstrap = serde_json::from_value(Value::Object(values)).map_err(|_| 64)?;
    if !config.trusted
        || !config.workspace.is_absolute()
        || !config.scratch_parent.is_absolute()
        || !config.shim.is_absolute()
        || config.shim_digest.len() != 64
        || !config
            .shim_digest
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(64);
    }
    let bytes = std::fs::read(&config.shim).map_err(|_| 69)?;
    if format!("{:x}", Sha256::digest(bytes)) != config.shim_digest {
        return Err(69);
    }
    Ok(config)
}

fn run(stream: &mut UnixStream, config: Bootstrap) -> Result<(), u8> {
    stream
        .set_read_timeout(Some(Duration::from_millis(HANDSHAKE_TIMEOUT_MS)))
        .map_err(|_| 5)?;
    let hello = read_frame(stream, MAX_FRAME_BYTES)
        .map_err(frame_code)?
        .ok_or(2)?;
    let hello = parse_handshake_message(&hello).map_err(|_| 2)?;
    if hello.protocol != PROTOCOL_NAME || !hello.versions.iter().any(|v| v.get() == 2) {
        let reply = json!({"type":"hello_reject","protocol":PROTOCOL_NAME,"reason":"safety broker requires protocol v2"});
        write_value(stream, &reply).map_err(|_| 5)?;
        return Err(3);
    }
    let exe = std::env::current_exe().map_err(|_| 69)?;
    let core_hash = format!("{:x}", Sha256::digest(std::fs::read(&exe).map_err(|_| 69)?));
    let identity = json!({"target": env!("AGENTSTUDIO_TARGET"), "sha256": core_hash});
    write_value(
        stream,
        &json!({"type":"hello_ack","protocol":PROTOCOL_NAME,"version":2,"identity":identity}),
    )
    .map_err(|_| 5)?;
    stream.set_read_timeout(None).map_err(|_| 5)?;

    let workspace_id = config.workspace_id.clone();
    let mut snapshot = None;
    let mut auth = None;
    let mut init_error = None;
    let mut strict = false;
    let mut aggregate_limits = false;
    let mut reason = String::new();
    // Recovery needs the same protected journal even when a partial prior apply makes the
    // original tree dirty and a new execution snapshot must be refused.
    let mut journal = match EvidenceJournal::open(&config.scratch_parent, &workspace_id) {
        Ok(journal) => Some(journal),
        Err(error) => {
            init_error = Some(error);
            None
        }
    };
    // One sandbox instance: its first probe fixes whether aggregate limits are enforced.
    let sandbox = LinuxBwrapSandbox::new(config.shim.clone());
    match WorkspaceSnapshot::create(&config.workspace, &config.scratch_parent) {
        Err(error) => {
            let rpc = workspace_rpc(error);
            init_error = Some(rpc);
        }
        Ok(value) => {
            let value = Arc::new(value);
            let authority = Authority {
                workspace_id: config.workspace_id.clone(),
                session_id: config.session_id.clone(),
                user_id: rustix::process::geteuid().as_raw().to_string(),
                workspace_trusted: config.trusted,
                mode: config.mode,
                policy: config.policy,
                policy_version: config.policy_version,
                snapshot_digest: value.manifest_digest().to_owned(),
            };
            match Authorization::new(authority) {
                Err(error) => {
                    init_error = Some(error);
                }
                Ok(value_auth) => {
                    match journal
                        .take()
                        .ok_or_else(|| init_error.clone().unwrap_or_else(unsupported_journal))
                    {
                        Err(error) => {
                            init_error = Some(error);
                        }
                        Ok(mut evidence) => {
                            if let Err(error) = evidence.append(json!({
                                "event":"snapshot_prepared", "workspaceId":workspace_id,
                                "sessionId":config.session_id, "userId":rustix::process::geteuid().as_raw().to_string(),
                                "snapshotDigest":value.manifest_digest(), "baseCommit":value.base_commit(),
                            })) {
                                init_error = Some(error);
                            } else {
                                match sandbox.probe(value.root(), value.original_root()) {
                                    Ok(capabilities) => {
                                        // Only the broker-verified static BusyBox and exact
                                        // dynamic loader libraries are mounted; host /usr
                                        // directories are never bind-mounted wholesale.
                                        aggregate_limits = capabilities.aggregate_limits;
                                        strict = true;
                                        reason = if aggregate_limits {
                                            "Scoped runtime: static BusyBox applets and workspace files only; host /usr contents are hidden. Per-process limits, aggregate cgroup limits (memory, tasks, CPU) and a verified seccomp syscall filter are active."
                                        } else {
                                            "Scoped runtime: static BusyBox applets and workspace files only; host /usr contents are hidden. Per-process limits and a verified seccomp syscall filter are active; aggregate cgroup limits are unavailable."
                                        }
                                        .to_owned();
                                    }
                                    Err(error) => reason = error.to_string().chars().take(1024).collect(),
                                }
                                match evidence.append(json!({
                                    "event":"sandbox_profile", "workspaceId":workspace_id,
                                    "sessionId":config.session_id, "strictExecution":strict,
                                    // A strict profile exists only after the probe verified the seccomp filter.
                                    "aggregateLimits":aggregate_limits, "seccomp":strict,
                                    "reason":reason,
                                })) {
                                    Err(error) => {
                                        init_error = Some(error);
                                    }
                                    Ok(()) => {
                                        journal = Some(evidence);
                                        auth = Some(value_auth);
                                        snapshot = Some(value);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if auth.is_none() && journal.is_some() {
        auth = Authorization::new(Authority {
            workspace_id: config.workspace_id.clone(),
            session_id: config.session_id.clone(),
            user_id: rustix::process::geteuid().as_raw().to_string(),
            workspace_trusted: config.trusted,
            mode: config.mode,
            policy: config.policy,
            policy_version: config.policy_version,
            snapshot_digest: "0".repeat(64),
        })
        .ok();
    }
    let patch_store = if journal.is_some() {
        crate::patch::PatchStore::open(
            &config.scratch_parent,
            &config.workspace,
            &config.workspace_id,
        )
        .ok()
    } else {
        None
    };
    let state = Arc::new(State {
        snapshot,
        init_error,
        workspace_id,
        auth: Mutex::new(auth),
        sandbox,
        identity,
        strict,
        aggregate_limits,
        reason,
        journal: Mutex::new(journal),
        execution: Mutex::new(Execution::default()),
        patch_store: Mutex::new(patch_store),
        local_servers: Mutex::new(std::collections::HashMap::new()),
        harness_contexts: Mutex::new(std::collections::HashMap::new()),
    });
    let mut highwater = 0_u64;
    loop {
        let value = match read_frame(stream, MAX_FRAME_BYTES) {
            Ok(Some(value)) => value,
            Ok(None) => {
                cancel_and_join(&state);
                return Ok(());
            }
            Err(error) => {
                cancel_and_join(&state);
                return Err(frame_code(error));
            }
        };
        let message = match parse_session_message(&value) {
            Ok(message) => message,
            Err(_) => {
                cancel_and_join(&state);
                return Err(5);
            }
        };
        let crate::protocol::SessionMessage::Request(request) = message else {
            cancel_and_join(&state);
            return Err(5);
        };
        if request.id.get() <= highwater {
            cancel_and_join(&state);
            return Err(5);
        }
        highwater = request.id.get();
        let response = match dispatch(&state, &request.method, request.params) {
            Ok(result) => json!({"type":"response","id":request.id,"result":result}),
            Err(error) => json!({"type":"response","id":request.id,"error":error}),
        };
        if write_value(stream, &response).is_err() {
            cancel_and_join(&state);
            return Err(5);
        }
    }
}

fn dispatch(state: &Arc<State>, method: &str, params: Value) -> Result<Value, RpcError> {
    if method.starts_with("harness.") {
        return harness::dispatch(state, method, params);
    }
    if method.starts_with("patch.") {
        return patch::dispatch(state, method, params);
    }
    if method.starts_with("mcp.launch.") || method.starts_with("mcp.stdio.") {
        return mcp_stdio::dispatch(state, method, params);
    }
    if method.starts_with("mcp.") {
        return mcp::dispatch(state, method, params);
    }
    match method {
        "snapshot.create" if params.as_object().is_some_and(|o| o.is_empty()) => {
            let Some(snapshot) = &state.snapshot else {
                return Err(state.initialization_error());
            };
            Ok(
                json!({"snapshotDigest":snapshot.manifest_digest(),"workspaceId":state.workspace_id,"baseCommit":snapshot.base_commit(),"strictExecution":state.strict,"reason":state.reason,"identity":state.identity}),
            )
        }
        "broker.assess" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: ActionRequest,
            }
            let p: P = parse_params(params)?;
            let mut auth = state.auth.lock().map_err(internal)?;
            let auth = auth.as_mut().ok_or_else(|| state.initialization_error())?;
            match auth.assess(&p.request, now_ms()) {
                Ok(()) => {}
                Err(error) if error.code == ErrorCode::ApprovalRequired => {}
                Err(error) => return Err(error),
            }
            Ok(json!({"requestDigest":p.request.digest()?,"requiresApproval":true}))
        }
        "broker.decide" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: ActionRequest,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            let mut auth = state.auth.lock().map_err(internal)?;
            let auth = auth.as_mut().ok_or_else(|| state.initialization_error())?;
            let digest = p.request.digest()?;
            let receipt = auth.decide(&p.request, &p.shown_digest, p.decision, now_ms())?;
            state
                .journal
                .lock()
                .map_err(internal)?
                .as_mut()
                .ok_or_else(unsupported_journal)?
                .append(json!({
                    "event":"approval_decided", "workspaceId":p.request.workspace_id,
                    "sessionId":p.request.session_id, "actionId":p.request.id,
                    "taskId":p.request.task_id, "agentId":p.request.agent_id,
                    "modelId":p.request.model_id, "policyVersion":p.request.policy_version,
                    "requestDigest":digest, "decision":p.decision,
                    "receiptExpiresAt":p.request.expires_at,
                }))?;
            Ok(json!({"receipt":receipt}))
        }
        "process.start" => start(state, params),
        "process.poll" if params.as_object().is_some_and(|o| o.is_empty()) => poll(state),
        "process.cancel" if params.as_object().is_some_and(|o| o.is_empty()) => {
            let execution = state.execution.lock().map_err(internal)?;
            let cancelled = execution.active;
            if let Some(token) = &execution.cancel {
                token.store(true, Ordering::Release);
            }
            Ok(json!({"cancelled":cancelled}))
        }
        _ => Err(RpcError::new(
            ErrorCode::InvalidMessage,
            "unknown or malformed safety method",
        )),
    }
}

fn start(state: &Arc<State>, params: Value) -> Result<Value, RpcError> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct P {
        request: ActionRequest,
        token: String,
    }
    let p: P = parse_params(params)?;
    if !state.strict {
        return Err(RpcError::new(
            ErrorCode::UnsupportedIsolation,
            "strict sandbox profile is unavailable",
        ));
    }
    let snapshot = state
        .snapshot
        .as_ref()
        .ok_or_else(|| state.initialization_error())?;
    if p.request.cwd != "." || p.request.max_output_bytes > 8192 {
        return Err(RpcError::new(
            ErrorCode::PolicyDenied,
            "only the workspace root and bounded output are supported",
        ));
    }
    snapshot
        .verify_original_unchanged()
        .map_err(workspace_rpc)?;
    let mut auth = state.auth.lock().map_err(internal)?;
    let now = now_ms();
    let previous = state
        .execution
        .lock()
        .map_err(internal)?
        .last_action
        .clone();
    let autonomous_continuation = auth
        .as_ref()
        .ok_or_else(|| state.initialization_error())?
        .can_continue_autonomy(&p.request, previous.as_deref(), now);
    auth.as_mut()
        .ok_or_else(|| state.initialization_error())?
        .consume(&p.request, &p.token, now)?;
    drop(auth);
    let digest = p.request.digest()?;
    state
        .journal
        .lock()
        .map_err(internal)?
        .as_mut()
        .ok_or_else(unsupported_journal)?
        .append(json!({
            "event":"approval_consumed", "workspaceId":p.request.workspace_id,
            "sessionId":p.request.session_id, "actionId":p.request.id,
            "taskId":p.request.task_id, "agentId":p.request.agent_id,
            "modelId":p.request.model_id, "policyVersion":p.request.policy_version,
            "requestDigest":digest,
        }))?;
    let mut execution = state.execution.lock().map_err(internal)?;
    if execution.active || (execution.complete.is_some() && !autonomous_continuation) {
        return Err(RpcError::new(
            ErrorCode::Conflict,
            "this broker already accepted its single command",
        ));
    }
    if autonomous_continuation {
        state.journal.lock().map_err(internal)?.as_mut().ok_or_else(unsupported_journal)?.append(json!({"event":"autonomy.execution_continuing","grantId":p.request.task_id,"previousActionId":execution.last_action,"actionId":p.request.id,"requestDigest":digest}))?;
        if let Some(thread) = execution.thread.take() {
            thread.join().map_err(|_| {
                RpcError::new(ErrorCode::Internal, "prior native worker join failed")
            })?;
        }
        execution.complete = None;
    }
    execution.last_action = Some(p.request.id.clone());
    execution.request_digest = Some(digest.clone());
    execution.scratch_digest = crate::patch::PatchStore::scratch_digest(snapshot).ok();
    execution.active = true;
    let cancel = Arc::new(AtomicBool::new(false));
    execution.cancel = Some(cancel.clone());
    let scratch = snapshot.root().to_path_buf();
    let original = snapshot.original_root().to_path_buf();
    let snapshot = snapshot.clone();
    let sandbox = LinuxBwrapSandbox::new(state.sandbox.shim_path().to_path_buf());
    let argv = p.request.argv;
    let limits = Limits {
        timeout: Duration::from_millis(p.request.timeout_ms),
        output_bytes: p.request.max_output_bytes as usize,
    };
    let trace = json!({
        "workspaceId":p.request.workspace_id, "sessionId":p.request.session_id,
        "actionId":p.request.id, "taskId":p.request.task_id, "agentId":p.request.agent_id,
        "modelId":p.request.model_id, "policyVersion":p.request.policy_version,
        "requestDigest":digest,
    });
    let shared = state.clone();
    execution.thread = Some(std::thread::spawn(move || {
        let result = run_command_job(|| {
            sandbox
                .run(&scratch, &original, &argv, limits, &cancel)
                .map_err(|_| "isolated execution failed".to_owned())
        });
        let result = match result {
            Ok(value) => {
                if snapshot.verify_original_unchanged().is_err() {
                    Err("original workspace changed during execution".to_owned())
                } else {
                    Ok(value)
                }
            }
            Err(error) => Err(error),
        };
        let evidence = match &result {
            Ok(run) => json!({
                "event":"execution_finished", "workspaceId":trace["workspaceId"],
                "sessionId":trace["sessionId"], "actionId":trace["actionId"],
                "taskId":trace["taskId"], "agentId":trace["agentId"], "modelId":trace["modelId"],
                "policyVersion":trace["policyVersion"], "requestDigest":trace["requestDigest"],
                "exitCode":run.exit_code, "signal":run.signal,
                "cancelled":run.termination == RunTermination::Cancelled,
                "timedOut":run.termination == RunTermination::TimedOut,
                "outputExceeded":run.termination == RunTermination::OutputLimit,
                "aggregateLimits":shared.aggregate_limits, "seccomp":shared.strict,
                "stdoutBytes":run.stdout.len(), "stderrBytes":run.stderr.len(),
            }),
            Err(_) => json!({
                "event":"execution_failed", "workspaceId":trace["workspaceId"],
                "sessionId":trace["sessionId"], "actionId":trace["actionId"],
                "taskId":trace["taskId"], "agentId":trace["agentId"], "modelId":trace["modelId"],
                "policyVersion":trace["policyVersion"], "requestDigest":trace["requestDigest"],
            }),
        };
        let evidence_result = shared
            .journal
            .lock()
            .map_err(|_| unsupported_journal())
            .and_then(|mut journal| {
                journal
                    .as_mut()
                    .ok_or_else(unsupported_journal)?
                    .append(evidence)
            });
        let result = if evidence_result.is_ok() {
            result
        } else {
            Err("execution evidence could not be persisted".to_owned())
        };
        finish_command_execution(&shared.execution, result);
    }));
    Ok(json!({"state":"running"}))
}

fn poll(state: &Arc<State>) -> Result<Value, RpcError> {
    let execution = state.execution.lock().map_err(internal)?;
    if execution.active {
        return Ok(
            json!({"state":"running","stdout":"","stderr":"","exitCode":null,"cancelled":false,"timedOut":false,"outputExceeded":false,"error":null}),
        );
    }
    let Some(result) = &execution.complete else {
        return Ok(
            json!({"state":"idle","stdout":"","stderr":"","exitCode":null,"cancelled":false,"timedOut":false,"outputExceeded":false,"error":null}),
        );
    };
    match result {
        Err(error) => Ok(
            json!({"state":"failed","stdout":"","stderr":"","exitCode":null,"cancelled":false,"timedOut":false,"outputExceeded":false,"error":error}),
        ),
        Ok(result) => Ok(run_json(result)),
    }
}

fn run_json(result: &RunResult) -> Value {
    let (cancelled, timed_out, output_exceeded) = match result.termination {
        RunTermination::Cancelled => (true, false, false),
        RunTermination::TimedOut => (false, true, false),
        RunTermination::OutputLimit => (false, false, true),
        RunTermination::Exited => (false, false, false),
    };
    json!({"state":"finished","stdout":String::from_utf8_lossy(&result.stdout),"stderr":String::from_utf8_lossy(&result.stderr),"exitCode":result.exit_code,"cancelled":cancelled,"timedOut":timed_out,"outputExceeded":output_exceeded,"error":null})
}

fn parse_params<T: for<'de> Deserialize<'de>>(value: Value) -> Result<T, RpcError> {
    serde_json::from_value(value)
        .map_err(|_| RpcError::new(ErrorCode::InvalidMessage, "invalid safety parameters"))
}
fn internal(_: std::sync::PoisonError<impl Sized>) -> RpcError {
    RpcError::new(ErrorCode::Internal, "native safety state unavailable")
}
fn workspace_rpc(error: crate::workspace::WorkspaceError) -> RpcError {
    let code = match error.code {
        "STALE_BASE" => ErrorCode::StaleBase,
        "POLICY_DENIED" => ErrorCode::PolicyDenied,
        "BUDGET_EXCEEDED" => ErrorCode::BudgetExceeded,
        _ => ErrorCode::UnsupportedIsolation,
    };
    RpcError::new(code, error.to_string())
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}
fn write_value(stream: &mut UnixStream, value: &Value) -> std::io::Result<()> {
    stream.write_all(
        &encode_frame(value, MAX_FRAME_BYTES)
            .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?,
    )
}
fn frame_code(error: ReadFrameError) -> u8 {
    match error {
        ReadFrameError::Io(e)
            if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) =>
        {
            4
        }
        ReadFrameError::Io(_) => 5,
        _ => 6,
    }
}
fn cancel_and_join(state: &Arc<State>) {
    mcp_stdio::close_all(state);
    if let Ok(mut execution) = state.execution.lock() {
        if let Some(token) = &execution.cancel {
            token.store(true, Ordering::Release);
        }
        if let Some(thread) = execution.thread.take() {
            drop(execution);
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod command_tests {
    use super::*;
    #[test]
    fn command_worker_panic_cannot_leave_execution_running() {
        let execution = Arc::new(Mutex::new(Execution {
            active: true,
            ..Execution::default()
        }));
        let worker = execution.clone();
        let thread = std::thread::spawn(move || {
            let result = run_command_job(|| panic!("private command worker fixture"));
            finish_command_execution(&worker, result);
        });
        assert!(thread.join().is_ok());
        let state = execution.lock().unwrap();
        assert!(!state.active);
        let error = state.complete.as_ref().unwrap().as_ref().unwrap_err();
        assert!(!error.contains("private"));
    }
}
