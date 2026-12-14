//! Integration tests: spawn the real `agentstudio-core` binary with one end of a
//! `UnixStream::pair` mapped to fd 3 and speak the wire protocol to it.
#![cfg(unix)]

use sha2::Digest;
use std::io::{self, Read, Write};
use std::mem::ManuallyDrop;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use agentstudio_native_core::broker::{CORE_PEER_NAME, FAKE_REASON};
use agentstudio_native_core::framing::{MAX_FRAME_BYTES, encode_frame, read_frame};
use agentstudio_native_core::protocol::PROTOCOL_NAME;
use serde_json::{Value, json};

const TIMEOUT: Duration = Duration::from_secs(10);

/// Runs in the forked child between fork and exec: make `src` (if any) the child's fd 3, or
/// make sure fd 3 is closed. Only raw syscalls via rustix (no allocation, no locks).
fn map_fd3(src: Option<RawFd>) -> io::Result<()> {
    match src {
        // dup2(3, 3) is a no-op that would keep CLOEXEC set; clear the flag instead.
        Some(3) => {
            // SAFETY: fd 3 is the socket we were given and is open in the child.
            let fd = unsafe { BorrowedFd::borrow_raw(3) };
            rustix::io::fcntl_setfd(fd, rustix::io::FdFlags::empty())?;
        }
        Some(src) => {
            // SAFETY: `src` is the child end of the socketpair, open in the parent at fork time
            // and therefore open in the child.
            let src = unsafe { BorrowedFd::borrow_raw(src) };
            // SAFETY: the `OwnedFd` only names the dup2 target; ManuallyDrop guarantees it is
            // never closed by us, so whatever fd 3 referred to before is replaced atomically.
            let mut target = ManuallyDrop::new(unsafe { OwnedFd::from_raw_fd(3) });
            rustix::io::dup2(src, &mut target)?; // dup2 clears CLOEXEC on the new fd
        }
        None => {
            // Ensure no inherited fd 3 (e.g. a cargo jobserver pipe) leaks into the child.
            // SAFETY: closing a possibly-unused fd number in the child; EBADF is harmless and
            // nothing else in the child refers to fd 3 before exec.
            unsafe { rustix::io::close(3) };
        }
    }
    Ok(())
}

fn spawn_core(fd3: Option<BorrowedFd<'_>>, args: &[String]) -> Child {
    let src = fd3.map(|f| f.as_raw_fd());
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentstudio-core"));
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear();
    cmd.args(args);
    // SAFETY: `pre_exec` runs after fork in the child. `map_fd3` only issues async-signal-safe
    // syscalls (fcntl/dup2/close) through rustix and does not allocate or take locks. This
    // unsafe block exists in test code only: the product binary never forks in stage 01.
    unsafe {
        cmd.pre_exec(move || map_fd3(src));
    }
    cmd.spawn().expect("spawn agentstudio-core")
}

/// Spawn the core on a fresh socketpair; returns the parent end.
fn start() -> (Child, UnixStream) {
    let (parent, child_end) = UnixStream::pair().expect("socketpair");
    let child = spawn_core(Some(child_end.as_fd()), &[]);
    drop(child_end); // the parent must not keep the child's end open, or EOF is never seen
    parent.set_read_timeout(Some(TIMEOUT)).expect("timeout");
    (child, parent)
}

fn start_safety(root: &std::path::Path) -> (Child, UnixStream) {
    let (parent, child_end) = UnixStream::pair().expect("socketpair");
    let source_shim = std::path::Path::new(env!("CARGO_BIN_EXE_agentstudio-exec-shim"));
    let shim = root.join("agentstudio-exec-shim");
    std::fs::copy(source_shim, &shim).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let digest = format!("{:x}", sha2::Sha256::digest(std::fs::read(&shim).unwrap()));
    let workspace = root.join("workspace");
    let scratch = root.join("scratch-parent");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::create_dir_all(&scratch).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&scratch, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let args = vec![
        "--safety".to_owned(),
        "--workspace".to_owned(),
        workspace.to_string_lossy().into_owned(),
        "--scratch-parent".to_owned(),
        scratch.to_string_lossy().into_owned(),
        "--shim".to_owned(),
        shim.to_string_lossy().into_owned(),
        "--shim-digest".to_owned(),
        digest,
        "--workspace-id".to_owned(),
        "workspace-test".to_owned(),
        "--session-id".to_owned(),
        "00000000-0000-4000-8000-000000000001".to_owned(),
        "--mode".to_owned(),
        "CODE".to_owned(),
        "--policy".to_owned(),
        "MANUAL".to_owned(),
        "--policy-version".to_owned(),
        "0".to_owned(),
        "--trusted".to_owned(),
    ];
    let child = spawn_core(Some(child_end.as_fd()), &args);
    drop(child_end);
    parent.set_read_timeout(Some(TIMEOUT)).expect("timeout");
    (child, parent)
}

fn assert_safety_prepare_refused(root: &std::path::Path) {
    let (child, mut stream) = start_safety(root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    send(
        &mut stream,
        &json!({"type":"request","id":1,"method":"snapshot.create","params":{}}),
    );
    assert_eq!(
        recv(&mut stream).unwrap()["error"]["code"],
        "UNSUPPORTED_ISOLATION"
    );
    drop(stream);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "stderr: {stderr}");
}

fn send(s: &mut UnixStream, v: &Value) {
    s.write_all(&encode_frame(v, MAX_FRAME_BYTES).expect("encode"))
        .expect("write");
}

fn recv(s: &mut UnixStream) -> Option<Value> {
    read_frame(s, MAX_FRAME_BYTES).expect("read frame")
}

fn wait(mut child: Child) -> (ExitStatus, String) {
    let status = wait_status(&mut child);
    let mut stderr = String::new();
    child
        .stderr
        .take()
        .expect("stderr")
        .read_to_string(&mut stderr)
        .expect("read stderr");
    let mut stdout = String::new();
    child
        .stdout
        .take()
        .expect("stdout")
        .read_to_string(&mut stdout)
        .expect("read stdout");
    (status, stderr)
}

fn hello(versions: Value) -> Value {
    json!({"type": "hello", "protocol": PROTOCOL_NAME, "versions": versions, "peer": {"name": "test-runtime", "build": "test"}})
}

#[test]
fn handshake_capabilities_denied_method_and_clean_close() {
    let (child, mut s) = start();
    send(&mut s, &hello(json!([1])));
    let ack = recv(&mut s).expect("hello_ack");
    assert_eq!(ack["type"], "hello_ack");
    assert_eq!(ack["protocol"], PROTOCOL_NAME);
    assert_eq!(ack["version"], 1);
    assert_eq!(ack["peer"]["name"], CORE_PEER_NAME);
    let build = ack["peer"]["build"].as_str().expect("build");
    assert!(
        build.starts_with(concat!(env!("CARGO_PKG_VERSION"), "+")),
        "{build}"
    );
    assert_eq!(
        ack.as_object().expect("object").len(),
        4,
        "no extra fields: {ack}"
    );

    send(
        &mut s,
        &json!({"type": "request", "id": 1, "method": "broker.capabilities", "params": {}}),
    );
    assert_eq!(
        recv(&mut s).expect("response"),
        json!({"type": "response", "id": 1, "result": {"fake": true, "strictExecution": false, "reason": FAKE_REASON}})
    );

    send(
        &mut s,
        &json!({"type": "request", "id": 2, "method": "process.spawn", "params": {"argv": ["/bin/sh"]}}),
    );
    let denied = recv(&mut s).expect("response");
    assert_eq!(denied["id"], 2);
    assert_eq!(denied["error"]["code"], "POLICY_DENIED");

    s.shutdown(std::net::Shutdown::Write).expect("shutdown");
    assert_eq!(recv(&mut s), None, "core closes after peer EOF");
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "stderr: {stderr}");
}

#[test]
fn version_mismatch_rejects_then_exits() {
    let (child, mut s) = start();
    send(&mut s, &hello(json!([7])));
    let rej = recv(&mut s).expect("hello_reject");
    assert_eq!(rej["type"], "hello_reject");
    assert_eq!(rej["protocol"], PROTOCOL_NAME);
    assert!(rej["reason"].is_string());
    assert_eq!(recv(&mut s), None, "transport closed after hello_reject");
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(3), "stderr: {stderr}");
}

#[test]
fn safety_endpoint_negotiates_v2_only_and_returns_typed_snapshot_refusal() {
    let root =
        std::env::temp_dir().join(format!("agentstudio-safety-process-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir(&root).unwrap();
    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    let ack = recv(&mut stream).expect("v2 handshake");
    assert_eq!(ack["version"], 2);
    assert_eq!(ack["identity"]["target"], env!("AGENTSTUDIO_TARGET"));
    send(
        &mut stream,
        &json!({"type":"request","id":1,"method":"snapshot.create","params":{}}),
    );
    let refusal = recv(&mut stream).expect("typed snapshot refusal");
    assert_eq!(refusal["error"]["code"], "UNSUPPORTED_ISOLATION");
    assert!(
        refusal["error"]["message"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
    );
    drop(stream);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "stderr: {stderr}");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "requires a local Git repository and real Linux Bubblewrap namespaces"]
fn patch_workspace_rechecks_original_before_plan_approval() {
    use std::process::Command;
    let root = std::env::temp_dir().join(format!("agentstudio-plan-base-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let workspace = root.join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let source = workspace.join("base.txt");
    std::fs::write(&source, "original\n").unwrap();
    for args in [
        vec!["init", "--quiet"],
        vec!["add", "base.txt"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "-m",
            "base",
        ],
    ] {
        assert!(
            Command::new("/usr/bin/git")
                .arg("-C")
                .arg(&workspace)
                .args(args)
                .env_clear()
                .status()
                .unwrap()
                .success()
        );
    }
    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    send(
        &mut stream,
        &json!({"type":"request","id":1,"method":"patch.workspace","params":{}}),
    );
    let clean = recv(&mut stream).unwrap();
    assert_eq!(clean["result"]["strictExecution"], true, "{clean}");
    std::fs::write(&source, "external edit\n").unwrap();
    send(
        &mut stream,
        &json!({"type":"request","id":2,"method":"patch.workspace","params":{}}),
    );
    let stale = recv(&mut stream).unwrap();
    drop(stream);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "{stderr}");
    assert_eq!(std::fs::read_to_string(&source).unwrap(), "external edit\n");
    std::fs::remove_dir_all(root).unwrap();
    assert_eq!(
        stale["error"]["code"], "STALE_BASE",
        "cached snapshot cannot authorize a plan: {stale}"
    );
}

#[test]
#[ignore = "requires a local Git repository and real Linux Bubblewrap namespaces"]
fn safety_v2_runs_only_after_digest_bound_approval_and_detects_journal_loss() {
    use std::process::Command;
    use std::thread;
    use std::time::SystemTime;

    let root = std::env::temp_dir().join(format!("agentstudio-safety-e2e-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir(&root).unwrap();
    let workspace = root.join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    std::fs::write(workspace.join("base.txt"), "unchanged\n").unwrap();
    let git = |args: &[&str]| {
        let status = Command::new("/usr/bin/git")
            .arg("-C")
            .arg(&workspace)
            .args(args)
            .env_clear()
            .status()
            .expect("trusted test Git");
        assert!(status.success(), "git {args:?} failed: {status}");
    };
    git(&["init", "--quiet"]);
    git(&["add", "base.txt"]);
    git(&[
        "-c",
        "user.name=Agent Studio Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--quiet",
        "-m",
        "base",
    ]);

    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    send(
        &mut stream,
        &json!({"type":"request","id":1,"method":"snapshot.create","params":{}}),
    );
    let prepared = recv(&mut stream).unwrap();
    assert_eq!(prepared["id"], 1);
    assert!(
        prepared["result"].is_object(),
        "snapshot prepare response: {prepared}"
    );
    assert_eq!(prepared["result"]["strictExecution"], true);
    let expires_at = SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 60_000;
    let request = json!({
        "agentId":"command-palette", "argv":["/bin/busybox", "printf", "broker-ok"], "cwd":".", "expiresAt":expires_at,
        "id":"00000000-0000-4000-8000-000000000010", "maxOutputBytes":4096, "mode":"CODE", "modelId":"human",
        "network":"denied", "policyVersion":0, "sessionId":"00000000-0000-4000-8000-000000000001",
        "snapshotDigest":prepared["result"]["snapshotDigest"], "taskId":"00000000-0000-4000-8000-000000000011", "timeoutMs":5000, "workspaceId":"workspace-test"
    });
    let action: agentstudio_native_core::authorization::ActionRequest =
        serde_json::from_value(request.clone()).unwrap();
    let digest = action.digest().unwrap();
    send(
        &mut stream,
        &json!({"type":"request","id":2,"method":"broker.assess","params":{"request":request}}),
    );
    let assessed = recv(&mut stream).unwrap();
    assert_eq!(
        assessed["result"]["requestDigest"], digest,
        "assessment: {assessed}"
    );
    assert_eq!(assessed["result"]["requiresApproval"], true);
    send(
        &mut stream,
        &json!({"type":"request","id":3,"method":"broker.decide","params":{"request":request,"shownDigest":digest,"decision":"approve"}}),
    );
    let receipt = recv(&mut stream).unwrap()["result"]["receipt"].clone();
    let token = receipt["token"].as_str().unwrap();
    send(
        &mut stream,
        &json!({"type":"request","id":4,"method":"process.start","params":{"request":request,"token":token}}),
    );
    assert_eq!(recv(&mut stream).unwrap()["result"]["state"], "running");
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    let mut terminal = None;
    let mut request_id = 5;
    while std::time::Instant::now() < deadline {
        send(
            &mut stream,
            &json!({"type":"request","id":request_id,"method":"process.poll","params":{}}),
        );
        request_id += 1;
        let response = recv(&mut stream).unwrap();
        if response["result"]["state"] != "running" {
            terminal = Some(response["result"].clone());
            break;
        }
        thread::sleep(Duration::from_millis(30));
    }
    let terminal = terminal.expect("isolated command terminates");
    assert_eq!(terminal["state"], "finished");
    assert_eq!(terminal["exitCode"], 0);
    assert_eq!(terminal["stdout"], "broker-ok");
    assert_eq!(
        std::fs::read_to_string(workspace.join("base.txt")).unwrap(),
        "unchanged\n"
    );
    assert!(!workspace.join("outside.txt").exists());
    send(
        &mut stream,
        &json!({"type":"request","id":request_id,"method":"process.start","params":{"request":request,"token":token}}),
    );
    assert_eq!(recv(&mut stream).unwrap()["error"]["code"], "CONFLICT");
    drop(stream);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "stderr: {stderr}");
    let workspace_hash = format!("{:x}", sha2::Sha256::digest(b"workspace-test"));
    let journal_path = root
        .join("scratch-parent")
        .join(format!("agent-studio-evidence-{workspace_hash}.bin"));
    let mut journal = std::fs::read(&journal_path).unwrap();
    let mut offset = 0;
    let mut sequence = 0_u64;
    let mut kinds = Vec::new();
    while offset < journal.len() {
        let size = u32::from_be_bytes(journal[offset..offset + 4].try_into().unwrap()) as usize;
        offset += 4;
        let body = &journal[offset..offset + size];
        offset += size;
        let checksum = &journal[offset..offset + 32];
        offset += 32;
        assert_eq!(sha2::Sha256::digest(body).as_slice(), checksum);
        let record: Value = serde_json::from_slice(body).unwrap();
        sequence += 1;
        assert_eq!(record["sequence"], sequence);
        kinds.push(record["event"].as_str().unwrap().to_owned());
    }
    assert_eq!(
        kinds,
        [
            "snapshot_prepared",
            "sandbox_profile",
            "approval_decided",
            "approval_consumed",
            "execution_finished"
        ]
    );
    let valid_journal = journal.clone();
    journal[4] ^= 1;
    std::fs::write(&journal_path, journal).unwrap();
    assert_safety_prepare_refused(&root);

    std::fs::write(&journal_path, &valid_journal).unwrap();
    let first_len = u32::from_be_bytes(valid_journal[..4].try_into().unwrap()) as usize;
    let first_record_end = 4 + first_len + 32;
    std::fs::write(&journal_path, &valid_journal[..first_record_end]).unwrap();
    assert_safety_prepare_refused(&root);

    std::fs::write(&journal_path, &valid_journal).unwrap();
    std::fs::remove_file(&journal_path).unwrap();
    assert_safety_prepare_refused(&root);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "requires a clean Git fixture and real Linux Bubblewrap profile probe"]
fn mcp_dispatch_is_journaled_before_permission_and_rejects_replay_and_schema_drift() {
    let mut random = [0_u8; 16];
    getrandom::fill(&mut random).unwrap();
    let root = std::env::temp_dir().join(format!(
        "studio-mcp-broker-{:032x}",
        u128::from_ne_bytes(random)
    ));
    std::fs::create_dir(&root).unwrap();
    let workspace = root.join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    std::fs::write(workspace.join("base.txt"), "unchanged\n").unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["add", "base.txt"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "fixture",
        ],
    ] {
        let result = Command::new("/usr/bin/git")
            .arg("-C")
            .arg(&workspace)
            .args(args)
            .env_clear()
            .output()
            .unwrap();
        assert!(result.status.success(), "Git fixture failed");
    }
    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    let mut id = 0;
    let mut call = |method: &str, params: Value| -> Value {
        id += 1;
        send(
            &mut stream,
            &json!({"type":"request", "id":id, "method":method, "params":params}),
        );
        let result = recv(&mut stream).expect("native response");
        assert_eq!(result["id"], id);
        result
    };
    let prepared = call("snapshot.create", json!({}));
    assert_eq!(prepared["result"]["strictExecution"], true, "{prepared}");
    let server = "00000000-0000-4000-8000-000000000004";
    let tool = "mcp__fake__echo";
    let scope = json!({"serverId":server, "namespacedToolId":tool, "schemaHash":"c".repeat(64)});
    assert_eq!(
        call("mcp.tool.register", scope.clone())["result"]["recorded"],
        true
    );
    let expires = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 60_000;
    let mut request = json!({
        "argumentsDigest":"d".repeat(64), "classification":"unknown", "expiresAt":expires,
        "id":"00000000-0000-4000-8000-000000000010", "mode":"CODE", "namespacedToolId":tool,
        "policyVersion":0, "runId":"00000000-0000-4000-8000-000000000003", "schemaHash":"c".repeat(64),
        "serverId":server, "sessionId":"00000000-0000-4000-8000-000000000001"
    });
    let assessment = call("mcp.assess", json!({"request":request}));
    assert_eq!(assessment["result"]["decision"], "approval_required");
    assert_eq!(
        call("mcp.dispatch", json!({"request":request,"token":null}))["error"]["code"],
        "APPROVAL_REQUIRED"
    );
    let approved = call(
        "mcp.decide",
        json!({"request":request,"shownDigest":assessment["result"]["requestDigest"],"decision":"approve"}),
    );
    let token = approved["result"]["receipt"]["token"]
        .as_str()
        .expect("receipt")
        .to_owned();
    assert_eq!(
        call("mcp.dispatch", json!({"request":request,"token":token}))["result"]["authorized"],
        true
    );
    let hash = format!("{:x}", sha2::Sha256::digest(b"workspace-test"));
    let journal_path = root
        .join("scratch-parent")
        .join(format!("agent-studio-evidence-{hash}.bin"));
    let journal = std::fs::read(&journal_path).unwrap();
    let text = String::from_utf8_lossy(&journal);
    assert!(
        text.contains("mcp.dispatch"),
        "permission returned before durable dispatch evidence"
    );
    assert!(!text.contains(&token), "receipt token leaked to journal");
    assert_eq!(
        call("mcp.dispatch", json!({"request":request,"token":token}))["error"]["code"],
        "CONFLICT"
    );
    assert_eq!(
        call("mcp.server.remove", json!({"serverId":server}))["result"]["recorded"],
        true
    );
    assert_eq!(
        call(
            "mcp.outcome",
            json!({"request":request,"outcome":"unknown"})
        )["result"]["recorded"],
        true
    );
    assert_eq!(
        call("mcp.outcome", json!({"request":request,"outcome":"ok"}))["error"]["code"],
        "CONFLICT"
    );
    assert_eq!(
        call("mcp.tool.register", scope.clone())["result"]["recorded"],
        true
    );
    request["id"] = json!("00000000-0000-4000-8000-000000000011");
    let assessment = call("mcp.assess", json!({"request":request}));
    let approved = call(
        "mcp.decide",
        json!({"request":request,"shownDigest":assessment["result"]["requestDigest"],"decision":"approve"}),
    );
    let mut changed = scope;
    changed["schemaHash"] = json!("b".repeat(64));
    assert_eq!(
        call("mcp.tool.register", changed)["result"]["recorded"],
        true
    );
    assert_eq!(
        call(
            "mcp.dispatch",
            json!({"request":request,"token":approved["result"]["receipt"]["token"]})
        )["error"]["code"],
        "STALE_BASE"
    );
    drop(call);
    drop(stream);
    assert_eq!(wait(child).0.code(), Some(0));
    assert_eq!(
        std::fs::read_to_string(workspace.join("base.txt")).unwrap(),
        "unchanged\n"
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "requires approved local Git and Linux namespaces; strict private-wire negative chain"]
fn malformed_action_with_valid_receipt_never_executes_or_records_false_consumption() {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).unwrap();
    let root = std::env::temp_dir().join(format!(
        "agentstudio-contract-chain-{:032x}",
        u128::from_be_bytes(random)
    ));
    std::fs::create_dir(&root).unwrap();
    let workspace = root.join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    std::fs::write(workspace.join("base.txt"), "unchanged\n").unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["add", "base.txt"],
        vec![
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-qm",
            "base",
        ],
    ] {
        assert!(
            Command::new("/usr/bin/git")
                .arg("-C")
                .arg(&workspace)
                .args(args)
                .env_clear()
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .status()
                .unwrap()
                .success()
        );
    }
    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    let mut id = 0;
    let mut call = |method: &str, params: Value| {
        id += 1;
        send(
            &mut stream,
            &json!({"type":"request","id":id,"method":method,"params":params}),
        );
        let response = recv(&mut stream).expect("bounded private response");
        assert_eq!(response["id"], id);
        response
    };
    let snapshot = call("snapshot.create", json!({}));
    assert_eq!(snapshot["result"]["strictExecution"], true);
    let expires = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 60000;
    let request = json!({"agentId":"contract-fixture","argv":["/bin/busybox","printf","chain-approved-only"],"cwd":".","expiresAt":expires,"id":"00000000-0000-4000-8000-000000000050","maxOutputBytes":4096,"mode":"CODE","modelId":"fixture","network":"denied","policyVersion":0,"sessionId":"00000000-0000-4000-8000-000000000001","snapshotDigest":snapshot["result"]["snapshotDigest"],"taskId":"00000000-0000-4000-8000-000000000051","timeoutMs":5000,"workspaceId":"workspace-test"});
    let assessment = call("broker.assess", json!({"request":request}));
    let receipt=call("broker.decide",json!({"request":request,"shownDigest":assessment["result"]["requestDigest"],"decision":"approve"}))["result"]["receipt"].clone();
    let token = receipt["token"].as_str().unwrap();
    let journal_path = root.join("scratch-parent").join(format!(
        "agent-studio-evidence-{:x}.bin",
        sha2::Sha256::digest(b"workspace-test")
    ));
    let journal_events = || {
        let bytes = std::fs::read(&journal_path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains(token));
        let mut offset = 0;
        let mut kinds = Vec::new();
        while offset < bytes.len() {
            let size = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
            offset += 4;
            let body = &bytes[offset..offset + size];
            offset += size;
            assert_eq!(
                sha2::Sha256::digest(body).as_slice(),
                &bytes[offset..offset + 32]
            );
            offset += 32;
            let record: Value = serde_json::from_slice(body).unwrap();
            assert_eq!(record["sequence"], kinds.len() + 1);
            kinds.push(record["event"].as_str().unwrap().to_owned());
        }
        kinds
    };
    let before = journal_events();
    let mut malformed = request.clone();
    malformed["approval"] = json!(true);
    assert_eq!(
        call("process.start", json!({"request":malformed,"token":token}))["error"]["code"],
        "INVALID_MESSAGE"
    );
    assert_eq!(call("process.poll", json!({}))["result"]["state"], "idle");
    assert_eq!(journal_events(), before);
    assert!(!before.iter().any(|kind| {
        [
            "approval_consumed",
            "execution_finished",
            "execution_failed",
        ]
        .contains(&kind.as_str())
    }));
    assert_eq!(
        std::fs::read_to_string(workspace.join("base.txt")).unwrap(),
        "unchanged\n"
    );
    // A known parsing rejection did not consume consent. Dispatch the exact approved request once.
    assert_eq!(
        call("process.start", json!({"request":request,"token":token}))["result"]["state"],
        "running"
    );
    let deadline = Instant::now() + Duration::from_secs(15);
    let terminal = loop {
        let response = call("process.poll", json!({}));
        if response["result"]["state"] != "running" {
            break response["result"].clone();
        }
        assert!(
            Instant::now() < deadline,
            "approved control did not terminate"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(terminal["state"], "finished");
    assert_eq!(terminal["exitCode"], 0);
    assert_eq!(terminal["stdout"], "chain-approved-only");
    assert_eq!(
        call("process.start", json!({"request":request,"token":token}))["error"]["code"],
        "CONFLICT"
    );
    let after = journal_events();
    for kind in ["approval_consumed", "execution_finished"] {
        assert_eq!(
            after.iter().filter(|event| event.as_str() == kind).count(),
            1
        );
    }
    assert!(!after.iter().any(|kind| kind == "execution_failed"));
    assert_eq!(
        std::fs::read_to_string(workspace.join("base.txt")).unwrap(),
        "unchanged\n"
    );
    drop(call);
    drop(stream);
    assert_eq!(wait(child).0.code(), Some(0));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn oversize_header_closes_without_reading_body() {
    let (child, mut s) = start();
    // Announce 65537 bytes but never send a body: a reader that waited for the body would hit
    // the 5 s handshake timeout (exit 2) instead of rejecting on the header (exit 4).
    s.write_all(&((MAX_FRAME_BYTES as u32) + 1).to_be_bytes())
        .expect("write header");
    let started = Instant::now();
    assert_eq!(recv(&mut s), None, "no reply, connection closed");
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(4), "stderr: {stderr}");
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "closed on header, not on timeout"
    );
    assert!(stderr.contains("OVERSIZE"), "stderr: {stderr}");
}

#[test]
fn request_before_handshake_closes() {
    let (child, mut s) = start();
    send(
        &mut s,
        &json!({"type": "request", "id": 1, "method": "broker.capabilities", "params": {}}),
    );
    assert_eq!(recv(&mut s), None);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(2), "stderr: {stderr}");
}

#[test]
fn invalid_json_after_handshake_closes() {
    let (child, mut s) = start();
    send(&mut s, &hello(json!([1])));
    assert_eq!(recv(&mut s).expect("ack")["type"], "hello_ack");
    s.write_all(&[0, 0, 0, 5, b'{', b'"', b'a', b'"', b':'])
        .expect("write");
    assert_eq!(recv(&mut s), None);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(4), "stderr: {stderr}");
}

#[test]
fn notification_with_id_after_handshake_closes() {
    let (child, mut s) = start();
    send(&mut s, &hello(json!([1])));
    assert_eq!(recv(&mut s).expect("ack")["type"], "hello_ack");
    send(
        &mut s,
        &json!({"type": "notification", "id": 3, "method": "event.appended", "params": {}}),
    );
    assert_eq!(recv(&mut s), None);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(2), "stderr: {stderr}");
}

#[test]
fn missing_fd3_exits_64_without_stdio_fallback() {
    let mut child = spawn_core(None, &[]);
    // Anything on stdin must be ignored: stdin is /dev/null here, and stdout must stay empty.
    let (status, stderr) = {
        let st = wait_status(&mut child);
        let mut err = String::new();
        child
            .stderr
            .take()
            .expect("stderr")
            .read_to_string(&mut err)
            .expect("stderr");
        let mut out = String::new();
        child
            .stdout
            .take()
            .expect("stdout")
            .read_to_string(&mut out)
            .expect("stdout");
        assert!(
            out.is_empty(),
            "stdout must carry no protocol output: {out:?}"
        );
        (st, err)
    };
    assert_eq!(status.code(), Some(64));
    assert!(stderr.contains("fd 3"), "stderr: {stderr}");
}

#[test]
fn non_socket_fd3_exits_64() {
    let devnull = std::fs::File::open("/dev/null").expect("open /dev/null");
    let child = spawn_core(Some(devnull.as_fd()), &[]);
    drop(devnull);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(64), "stderr: {stderr}");
    assert!(stderr.contains("not a socket"), "stderr: {stderr}");
}

fn wait_status(child: &mut Child) -> ExitStatus {
    let deadline = Instant::now() + TIMEOUT;
    loop {
        if let Some(st) = child.try_wait().expect("try_wait") {
            return st;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("agentstudio-core did not exit within {TIMEOUT:?}");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Regression: VS Code's extension host leaks non-CLOEXEC descriptors (log files, IPC sockets)
/// into the runtime worker and from there into the core. The core must mark every inherited
/// descriptor other than stdio and the protocol socket close-on-exec before it serves, so nothing
/// reaches Bubblewrap or a sandboxed command.
#[test]
fn inherited_descriptors_are_sealed_before_serving() {
    let (parent, child_end) = UnixStream::pair().expect("socketpair");
    let (leak_read, _leak_write) = UnixStream::pair().expect("leak socketpair");
    let src = child_end.as_raw_fd();
    // Reserve an unused descriptor before spawn. A fixed dup2 target could overwrite the
    // protocol socket when parallel tests happened to allocate that socket at fd 9.
    let leaked_fd = rustix::io::fcntl_dupfd_cloexec(&leak_read, 64).expect("reserve leak fd");
    let leaked = leaked_fd.as_raw_fd();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentstudio-core"));
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_clear();
    // SAFETY: runs between fork and exec; only async-signal-safe rustix syscalls. dup2 clears
    // CLOEXEC on the target, reproducing a descriptor inherited from a careless parent.
    unsafe {
        cmd.pre_exec(move || {
            rustix::io::fcntl_setfd(BorrowedFd::borrow_raw(leaked), rustix::io::FdFlags::empty())?;
            map_fd3(Some(src))
        });
    }
    let child = cmd.spawn().expect("spawn agentstudio-core");
    drop(leaked_fd);
    drop(child_end);
    let mut s = parent;
    s.set_read_timeout(Some(TIMEOUT)).expect("timeout");
    send(&mut s, &hello(json!([1])));
    assert_eq!(recv(&mut s).expect("hello_ack")["type"], "hello_ack");
    let fdinfo = std::fs::read_to_string(format!("/proc/{}/fdinfo/{leaked}", child.id()))
        .expect("leaked descriptor is still open in the core");
    let flags = fdinfo
        .lines()
        .find_map(|line| line.strip_prefix("flags:"))
        .map(|value| u32::from_str_radix(value.trim(), 8).expect("octal flags"))
        .expect("flags line");
    const O_CLOEXEC: u32 = 0o2_000_000;
    assert_ne!(flags & O_CLOEXEC, 0, "fd {leaked} is inheritable: {fdinfo}");
    drop(s);
    let (status, _) = wait(child);
    assert!(status.success() || status.code().is_some());
}

#[test]
#[cfg(target_os = "linux")]
fn patch_workspace_preserves_missing_git_refusal_reason() {
    let root = std::env::temp_dir().join(format!("agentstudio-no-git-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join("workspace")).unwrap();
    std::fs::write(root.join("workspace/source.txt"), "keep these bytes\n").unwrap();
    let (child, mut stream) = start_safety(&root);
    send(&mut stream, &hello(json!([2])));
    assert_eq!(recv(&mut stream).unwrap()["version"], 2);
    send(
        &mut stream,
        &json!({"type":"request","id":1,"method":"patch.workspace","params":{}}),
    );
    let result = recv(&mut stream).unwrap();
    drop(stream);
    let (status, stderr) = wait(child);
    assert_eq!(status.code(), Some(0), "{stderr}");
    assert_eq!(
        std::fs::read_to_string(root.join("workspace/source.txt")).unwrap(),
        "keep these bytes\n"
    );
    assert_eq!(result["error"]["code"], "UNSUPPORTED_ISOLATION", "{result}");
    assert!(
        result["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Git repository"),
        "{result}"
    );
    std::fs::remove_dir_all(root).unwrap();
}
