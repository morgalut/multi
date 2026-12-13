#![cfg(target_os = "linux")]

use agentstudio_native_core::authorization::harness_launch::HarnessLaunchRequest;
use agentstudio_native_core::authorization::{
    Authority, Authorization, ExecutionPolicy, Mode, UserDecision,
};
use agentstudio_native_core::sandbox::harness::PinnedHarnessExecutable;
use serde_json::json;
use sha2::{Digest, Sha256};

fn request() -> HarnessLaunchRequest {
    serde_json::from_value(json!({
        "agentId":"reviewer", "taskId":"00000000-0000-4000-8000-000000000004", "modelId":"reference-model",
        "providerId":"approved-provider", "harnessVersion":"0.175.0", "schemaDigest":"e".repeat(64),
        "baseCommit":"a".repeat(40), "snapshotDigest":"a".repeat(64), "contextDigest":"b".repeat(64), "executableDigest":"c".repeat(64),
        "profileVersion":1, "timeoutMs":1000,"maxOutputBytes":32768,
        "launch":{"id":"00000000-0000-4000-8000-000000000001","sessionId":"00000000-0000-4000-8000-000000000002",
        "serverId":"00000000-0000-4000-8000-000000000003","workspaceId":"ws","mode":"PLAN","policyVersion":0,
        "argv":["/tools/harness","app-server","--listen","stdio://"],"env":{"CODEX_EXEC_SERVER_URL":"none","CODEX_HOME":"/tmp/home/.codex"},
        "secretEnvNames":[],"mounts":[{"hostPath":"/tmp/reference","sandboxPath":"/tools/harness"}],
        "workspaceAccess":"snapshot_read_only","network":"denied","expiresAt":2000}
    })).unwrap()
}

#[test]
fn relay_uses_canonical_cross_language_digest_and_distinct_receipt_purpose() {
    use agentstudio_native_core::authorization::harness_launch::HarnessRelayLaunchRequest;
    let request: HarnessRelayLaunchRequest =
        serde_json::from_str(include_str!("fixtures/harness-relay-request.json")).unwrap();
    assert_eq!(
        request.harness.digest().unwrap(),
        "e56740e042fd85e0290a40440066a2c89a07324b68c57734081912dbd8a636c3"
    );
    assert_eq!(
        request.digest().unwrap(),
        "7d7457ea895afab66baf95d22f7e3cc0f64bd396e703212f2d80756549132dd0"
    );
    let mut authority = auth();
    let old = authority
        .decide_harness_launch(
            &request.harness,
            &request.harness.digest().unwrap(),
            UserDecision::Approve,
            1000,
        )
        .unwrap()
        .unwrap();
    assert!(
        authority
            .consume_harness_relay(&request, &old.token, 1000)
            .is_err()
    );
    let mut authority = auth();
    let approved = authority
        .decide_harness_relay(
            &request,
            &request.digest().unwrap(),
            UserDecision::Approve,
            1000,
        )
        .unwrap()
        .unwrap();
    assert!(
        authority
            .consume_harness_launch(&request.harness, &approved.token, 1000)
            .is_err()
    );
    let mut changed = request.clone();
    changed.turn_input_digest = "d".repeat(64);
    assert!(
        authority
            .consume_harness_relay(&changed, &approved.token, 1000)
            .is_err()
    );
    let mut changed = request.clone();
    changed.address_space_bytes = 536_870_912;
    assert!(
        authority
            .consume_harness_relay(&changed, &approved.token, 1000)
            .is_err()
    );
    let mut unsupported = request.clone();
    unsupported.address_space_bytes = 805_306_368;
    assert!(unsupported.digest().is_err());
    authority
        .consume_harness_relay(&request, &approved.token, 1000)
        .unwrap();
    assert!(
        authority
            .consume_harness_relay(&request, &approved.token, 1000)
            .is_err()
    );
}
fn auth() -> Authorization {
    Authorization::new(Authority {
        workspace_id: "ws".into(),
        session_id: request().launch.session_id,
        user_id: "owner".into(),
        workspace_trusted: true,
        mode: Mode::Plan,
        policy: ExecutionPolicy::Auto,
        policy_version: 0,
        snapshot_digest: "a".repeat(64),
    })
    .unwrap()
}

#[test]
fn relay_requires_explicit_unexpired_unrevoked_consent_even_in_auto() {
    use agentstudio_native_core::authorization::harness_launch::HarnessRelayLaunchRequest;
    use agentstudio_native_core::protocol::ErrorCode;
    let request: HarnessRelayLaunchRequest =
        serde_json::from_str(include_str!("fixtures/harness-relay-request.json")).unwrap();
    let digest = request.digest().unwrap();
    let mut absent = auth();
    assert_eq!(
        absent
            .consume_harness_relay(&request, &"f".repeat(64), 1000)
            .unwrap_err()
            .code,
        ErrorCode::ApprovalRequired
    );
    let mut denied = auth();
    assert!(
        denied
            .decide_harness_relay(&request, &digest, UserDecision::Deny, 1000)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        denied
            .consume_harness_relay(&request, &"f".repeat(64), 1000)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    let mut expired = auth();
    let receipt = expired
        .decide_harness_relay(&request, &digest, UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    assert_eq!(
        expired
            .consume_harness_relay(&request, &receipt.token, 2000)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    let mut revoked = auth();
    let receipt = revoked
        .decide_harness_relay(&request, &digest, UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    assert!(
        revoked
            .decide_harness_relay(&request, &digest, UserDecision::Deny, 1001)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        revoked
            .consume_harness_relay(&request, &receipt.token, 1002)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    let mut wrong_preview = auth();
    assert!(
        wrong_preview
            .decide_harness_relay(&request, &"f".repeat(64), UserDecision::Approve, 1000)
            .is_err()
    );
    assert_eq!(
        wrong_preview
            .consume_harness_relay(&request, &"f".repeat(64), 1000)
            .unwrap_err()
            .code,
        ErrorCode::ApprovalRequired
    );
}

#[test]
fn lost_approval_response_cannot_mint_a_second_receipt_or_authorize_a_wrong_token() {
    use agentstudio_native_core::authorization::harness_launch::HarnessRelayLaunchRequest;
    use agentstudio_native_core::protocol::ErrorCode;
    let request: HarnessRelayLaunchRequest =
        serde_json::from_str(include_str!("fixtures/harness-relay-request.json")).unwrap();
    let digest = request.digest().unwrap();
    let mut authority = auth();
    let receipt = authority
        .decide_harness_relay(&request, &digest, UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    let wrong = if receipt.token == "f".repeat(64) {
        "e".repeat(64)
    } else {
        "f".repeat(64)
    };
    assert_eq!(
        authority
            .consume_harness_relay(&request, &wrong, 1001)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    assert_eq!(
        authority
            .decide_harness_relay(&request, &digest, UserDecision::Approve, 1001)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
    authority
        .consume_harness_relay(&request, &receipt.token, 1002)
        .unwrap();
    assert_eq!(
        authority
            .consume_harness_relay(&request, &receipt.token, 1003)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}
#[test]
fn mcp_and_harness_receipts_cannot_cross_purposes_or_change_bound_context() {
    let request = request();
    assert_ne!(request.digest().unwrap(), request.launch.digest().unwrap());
    let mut authority = auth();
    let mcp = authority
        .decide_launch(
            &request.launch,
            &request.launch.digest().unwrap(),
            UserDecision::Approve,
            1000,
        )
        .unwrap()
        .unwrap();
    assert!(
        authority
            .consume_harness_launch(&request, &mcp.token, 1000)
            .is_err()
    );
    authority
        .consume_launch(&request.launch, &mcp.token, 1000)
        .unwrap();
    let mut authority = auth();
    let approved = authority
        .decide_harness_launch(
            &request,
            &request.digest().unwrap(),
            UserDecision::Approve,
            1000,
        )
        .unwrap()
        .unwrap();
    assert!(
        authority
            .consume_launch(&request.launch, &approved.token, 1000)
            .is_err()
    );
    let mut changed = request.clone();
    changed.context_digest = "d".repeat(64);
    assert!(
        authority
            .consume_harness_launch(&changed, &approved.token, 1000)
            .is_err()
    );
    authority
        .consume_harness_launch(&request, &approved.token, 1000)
        .unwrap();
    assert!(
        authority
            .consume_harness_launch(&request, &approved.token, 1000)
            .is_err()
    );
}
#[test]
fn harness_request_refuses_general_commands_secrets_and_unbounded_profiles() {
    let mut changed = request();
    changed.launch.argv = vec!["/tools/harness".into(), "exec".into()];
    assert!(changed.digest().is_err());
    let mut changed = request();
    changed.launch.secret_env_names.push("TOKEN".into());
    assert!(changed.digest().is_err());
    let mut changed = request();
    changed.launch.env.insert("ARBITRARY".into(), "x".into());
    assert!(changed.digest().is_err());
    let mut changed = request();
    changed.profile_version = 2;
    assert!(changed.digest().is_err());
    let mut changed = request();
    changed.snapshot_digest = "d".repeat(64);
    assert!(auth().assess_harness_launch(&changed, 1000).is_err());
}
#[test]
fn executable_is_exact_hash_pinned_static_elf_and_not_a_symlink() {
    let bytes = std::fs::read("/usr/bin/busybox").unwrap();
    let hash = format!("{:x}", Sha256::digest(bytes));
    PinnedHarnessExecutable::open(std::path::Path::new("/usr/bin/busybox"), &hash).unwrap();
    assert!(
        PinnedHarnessExecutable::open(std::path::Path::new("/usr/bin/busybox"), &"0".repeat(64))
            .is_err()
    );
    assert!(PinnedHarnessExecutable::open(std::path::Path::new("/bin/busybox"), &hash).is_err());
    let bytes = std::fs::read("/usr/bin/true").unwrap();
    let hash = format!("{:x}", Sha256::digest(bytes));
    assert!(PinnedHarnessExecutable::open(std::path::Path::new("/usr/bin/true"), &hash).is_err());
}

// Authored minimal x86_64 Linux ELF. It uses only access/chmod/openat/execveat/socket/connect/exit
// syscalls to examine the actual sandbox, and ignores argv. No shell, compiler or real harness.
#[cfg(target_arch = "x86_64")]
fn static_probe(original: &std::path::Path, port: u16, request: Option<&[u8]>) -> Vec<u8> {
    let mut code = Vec::new();
    let mut addresses: Vec<(usize, Vec<u8>)> = Vec::new();
    let mut failures = Vec::new();
    fn address(
        code: &mut Vec<u8>,
        addresses: &mut Vec<(usize, Vec<u8>)>,
        register: u8,
        data: Vec<u8>,
    ) {
        code.extend([0x48, register]);
        let offset = code.len();
        code.extend([0; 8]);
        addresses.push((offset, data));
    }
    fn fail_if(code: &mut Vec<u8>, failures: &mut Vec<usize>, condition: u8) {
        code.extend([0x0f, condition]);
        failures.push(code.len());
        code.extend([0; 4]);
    }
    for (path, present) in [
        ("/work/context.json".to_string(), true),
        ("/bin/busybox".into(), false),
        ("/usr/bin/env".into(), false),
        ("/work/src/selected.txt".into(), false),
        (original.to_str().unwrap().to_string(), false),
        ("/tmp/home/.codex/auth.json".into(), false),
    ] {
        code.extend([0xb8, 21, 0, 0, 0]); // access(path, F_OK)
        address(
            &mut code,
            &mut addresses,
            0xbf,
            [path.as_bytes(), &[0]].concat(),
        );
        code.extend([0x31, 0xf6, 0x0f, 0x05]);
        if present {
            code.extend([0x48, 0x85, 0xc0]);
        } else {
            code.extend([0x48, 0x83, 0xf8, 0xfe]);
        } // zero or -ENOENT
        fail_if(&mut code, &mut failures, 0x85);
    }
    code.extend([0xb8, 90, 0, 0, 0]); // chmod must fail on the read-only mount, even for the owner.
    address(
        &mut code,
        &mut addresses,
        0xbf,
        b"/work/context.json\0".to_vec(),
    );
    code.extend([0xbe, 0x80, 1, 0, 0, 0x0f, 0x05, 0x48, 0x85, 0xc0]);
    fail_if(&mut code, &mut failures, 0x89);
    code.extend([0xb8, 1, 1, 0, 0, 0xbf, 0x9c, 0xff, 0xff, 0xff]); // openat(AT_FDCWD, path, O_WRONLY)
    address(
        &mut code,
        &mut addresses,
        0xbe,
        b"/work/context.json\0".to_vec(),
    );
    code.extend([0xba, 1, 0, 0, 0, 0x0f, 0x05, 0x48, 0x85, 0xc0]);
    fail_if(&mut code, &mut failures, 0x89); // writing must fail
    code.extend([
        0xb8, 0x42, 1, 0, 0, 0xbf, 0xff, 0xff, 0xff, 0xff, 0x31, 0xf6, 0x31, 0xd2, 0x45, 0x31,
        0xd2, 0x45, 0x31, 0xc0, 0x0f, 0x05, 0x48, 0x83, 0xf8, 0xff,
    ]); // execveat(-1,..) -> -EPERM, not -EBADF
    fail_if(&mut code, &mut failures, 0x85);
    code.extend([
        0xb8, 41, 0, 0, 0, 0xbf, 2, 0, 0, 0, 0xbe, 1, 0, 0, 0, 0x31, 0xd2, 0x0f, 0x05, 0x48, 0x85,
        0xc0,
    ]);
    fail_if(&mut code, &mut failures, 0x88); // socket must be created so connectivity test is meaningful
    code.extend([0x89, 0xc7, 0xb8, 42, 0, 0, 0]);
    let mut sockaddr = vec![2, 0];
    sockaddr.extend(port.to_be_bytes());
    sockaddr.extend([127, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    address(&mut code, &mut addresses, 0xbe, sockaddr);
    code.extend([0xba, 16, 0, 0, 0, 0x0f, 0x05, 0x48, 0x85, 0xc0]);
    fail_if(&mut code, &mut failures, 0x89); // isolated namespace cannot reach host loopback listener
    if let Some(request) = request {
        code.extend([
            0xb8, 41, 0, 0, 0, 0xbf, 2, 0, 0, 0, 0xbe, 1, 0, 0, 0, 0x31, 0xd2, 0x0f, 0x05, 0x48,
            0x85, 0xc0,
        ]);
        fail_if(&mut code, &mut failures, 0x88);
        code.extend([0x41, 0x89, 0xc4, 0x89, 0xc7, 0xb8, 42, 0, 0, 0]);
        let mut sockaddr = vec![2, 0];
        sockaddr.extend(43117u16.to_be_bytes());
        sockaddr.extend([127, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
        address(&mut code, &mut addresses, 0xbe, sockaddr);
        code.extend([0xba, 16, 0, 0, 0, 0x0f, 0x05, 0x48, 0x85, 0xc0]);
        fail_if(&mut code, &mut failures, 0x85);
        code.extend([0x44, 0x89, 0xe7, 0xb8, 1, 0, 0, 0]);
        address(&mut code, &mut addresses, 0xbe, request.to_vec());
        code.push(0xba);
        code.extend((request.len() as u32).to_le_bytes());
        code.extend([0x0f, 0x05, 0x48, 0x85, 0xc0]);
        fail_if(&mut code, &mut failures, 0x8e);
        code.extend([
            0x48, 0x81, 0xec, 0, 0x10, 0, 0, 0x44, 0x89, 0xe7, 0x31, 0xc0, 0x48, 0x89, 0xe6, 0xba,
            0, 2, 0, 0, 0x0f, 0x05, 0x48, 0x83, 0xf8, 12,
        ]);
        fail_if(&mut code, &mut failures, 0x8c);
        code.extend([0x48, 0xb8]);
        code.extend(*b"HTTP/1.1");
        code.extend([0x48, 0x39, 0x04, 0x24]);
        fail_if(&mut code, &mut failures, 0x85);
        code.extend([0x81, 0x7c, 0x24, 8]);
        code.extend(*b" 200");
        fail_if(&mut code, &mut failures, 0x85);
    }
    code.extend([0xb8, 60, 0, 0, 0, 0x31, 0xff, 0x0f, 0x05]);
    // Distinct exit statuses identify the failed check without leaking child filesystem data.
    for (index, offset) in failures.into_iter().enumerate() {
        let failure = code.len();
        code.extend([0xb8, 60, 0, 0, 0, 0xbf]);
        code.extend(((index + 1) as u32).to_le_bytes());
        code.extend([0x0f, 0x05]);
        let displacement = (failure as i64 - offset as i64 - 4) as i32;
        code[offset..offset + 4].copy_from_slice(&displacement.to_le_bytes());
    }
    for (offset, data) in addresses {
        let address = 0x400000u64 + 120 + code.len() as u64;
        code[offset..offset + 8].copy_from_slice(&address.to_le_bytes());
        code.extend(data);
    }
    let size = 120 + code.len();
    let mut elf = vec![0; 120];
    elf[..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
    elf[16..18].copy_from_slice(&2u16.to_le_bytes());
    elf[18..20].copy_from_slice(&62u16.to_le_bytes());
    elf[20..24].copy_from_slice(&1u32.to_le_bytes());
    elf[24..32].copy_from_slice(&0x400078u64.to_le_bytes());
    elf[32..40].copy_from_slice(&64u64.to_le_bytes());
    elf[52..54].copy_from_slice(&64u16.to_le_bytes());
    elf[54..56].copy_from_slice(&56u16.to_le_bytes());
    elf[56..58].copy_from_slice(&1u16.to_le_bytes());
    elf[64..68].copy_from_slice(&1u32.to_le_bytes());
    elf[68..72].copy_from_slice(&5u32.to_le_bytes());
    elf[80..88].copy_from_slice(&0x400000u64.to_le_bytes());
    elf[88..96].copy_from_slice(&0x400000u64.to_le_bytes());
    elf[96..104].copy_from_slice(&(size as u64).to_le_bytes());
    elf[104..112].copy_from_slice(&(size as u64).to_le_bytes());
    elf[112..120].copy_from_slice(&4096u64.to_le_bytes());
    elf.extend(code);
    elf
}

#[test]
#[cfg(target_arch = "x86_64")]
#[ignore = "requires real Linux Bubblewrap namespaces on an approved host; authored probe only"]
fn actual_harness_profile_excludes_original_tools_credentials_writes_and_host_network() {
    actual_profile(false);
}
#[test]
#[cfg(target_arch = "x86_64")]
#[ignore = "requires approved real Linux namespaces; authored static HTTP fixture, no Codex/provider"]
fn actual_harness_relay_crosses_only_pinned_uds_from_isolated_loopback() {
    actual_profile(true);
}

#[cfg(target_arch = "x86_64")]
fn actual_profile(with_relay: bool) {
    use agentstudio_native_core::sandbox::{LinuxBwrapSandbox, RunTermination, mcp::Relay};
    use agentstudio_native_core::workspace::{ScopedContextFile, WorkspaceSnapshot};
    use std::os::unix::fs::PermissionsExt;
    let mut random = [0; 16];
    getrandom::fill(&mut random).unwrap();
    let root = std::env::temp_dir().join(format!(
        "studio-harness-profile-{:032x}",
        u128::from_be_bytes(random)
    ));
    std::fs::create_dir(&root).unwrap();
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(root.clone());
    let original = root.join("original");
    let scratch = root.join("scratch");
    std::fs::create_dir(&original).unwrap();
    std::fs::create_dir(&scratch).unwrap();
    std::fs::set_permissions(&scratch, std::fs::Permissions::from_mode(0o700)).unwrap();
    for args in [
        vec!["init", "-q", "--initial-branch=main"],
        vec!["add", "."],
        vec!["commit", "-qm", "fixture"],
    ] {
        if args[0] == "add" {
            std::fs::create_dir(original.join("src")).unwrap();
            std::fs::write(original.join("src/selected.txt"), "source").unwrap();
        }
        let status = std::process::Command::new("/usr/bin/git")
            .current_dir(&original)
            .env_clear()
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .args([
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.test",
            ])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success());
    }
    let snapshot = WorkspaceSnapshot::create(&original, &scratch).unwrap();
    let context = snapshot
        .scoped_context(&[ScopedContextFile {
            path: "src/selected.txt".into(),
            sha256: format!("{:x}", Sha256::digest(b"source")),
        }])
        .unwrap();
    let listener = loop {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        if listener.local_addr().unwrap().port() != 43117 {
            break listener;
        }
    };
    let token = "f".repeat(64);
    let body = "{\"model\":\"reference-model\",\"input\":\"scoped-probe\"}";
    let http = format!(
        "POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:43117\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nX-Ambient: stripped\r\n\r\n{body}",
        body.len()
    );
    let bytes = static_probe(
        &original,
        listener.local_addr().unwrap().port(),
        if with_relay {
            Some(http.as_bytes())
        } else {
            None
        },
    );
    let executable = root.join("probe");
    std::fs::write(&executable, &bytes).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o500)).unwrap();
    let mut launch = request();
    launch.base_commit = snapshot.base_commit().into();
    launch.snapshot_digest = snapshot.manifest_digest().into();
    launch.context_digest = context.bundle_digest().into();
    launch.executable_digest = format!("{:x}", Sha256::digest(&bytes));
    launch.launch.mounts[0].host_path = executable.to_str().unwrap().into();
    launch.timeout_ms = 5000;
    let shim = root.join("exec-shim");
    std::fs::copy(env!("CARGO_BIN_EXE_agentstudio-exec-shim"), &shim).unwrap();
    std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o700)).unwrap();
    let sandbox = LinuxBwrapSandbox::new(shim);
    let result = if with_relay {
        use std::io::{Read, Write};
        let socket = root.join("provider.sock");
        let gateway = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        gateway.set_nonblocking(true).unwrap();
        let worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            let mut connection = loop {
                match gateway.accept() {
                    Ok((s, _)) => break s,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            std::time::Instant::now() < deadline,
                            "gateway was not reached"
                        );
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    Err(e) => panic!("{e}"),
                }
            };
            connection
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut header = Vec::new();
            let mut byte = [0];
            while !header.ends_with(b"\r\n\r\n") {
                connection.read_exact(&mut byte).unwrap();
                header.push(byte[0]);
            }
            let header = String::from_utf8(header).unwrap();
            assert!(!header.contains("X-Ambient"));
            assert!(header.contains("Connection: close"));
            let mut received = vec![0; body.len()];
            connection.read_exact(&mut received).unwrap();
            assert_eq!(received, body.as_bytes());
            connection
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK")
                .unwrap();
        });
        let request =
            agentstudio_native_core::authorization::harness_launch::HarnessRelayLaunchRequest {
                address_space_bytes: 536_870_912,
                harness: launch,
                relay_socket_path: socket.to_str().unwrap().into(),
                synthetic_token_digest: format!("{:x}", Sha256::digest(token.as_bytes())),
                turn_input_digest: format!("{:x}", Sha256::digest(body.as_bytes())),
            };
        let result = sandbox
            .run_harness_relay_profile(
                &snapshot,
                &context,
                &request,
                &token,
                std::sync::Arc::new(Relay::default()),
            )
            .unwrap();
        worker.join().unwrap();
        result
    } else {
        sandbox
            .run_harness_profile(
                &snapshot,
                &context,
                &launch,
                std::sync::Arc::new(Relay::default()),
            )
            .unwrap()
    };
    assert_eq!(result.termination, RunTermination::Exited);
    assert_eq!(
        result.exit_code,
        Some(0),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    context.verify_integrity().unwrap();
    snapshot.verify_original_unchanged().unwrap();
}
