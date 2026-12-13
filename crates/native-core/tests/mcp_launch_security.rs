use agentstudio_native_core::authorization::mcp_launch::McpLaunchRequest;
use agentstudio_native_core::authorization::{
    Authority, Authorization, ExecutionPolicy, Mode, UserDecision,
};
use agentstudio_native_core::protocol::ErrorCode;
use serde_json::json;
fn request() -> McpLaunchRequest {
    serde_json::from_value(json!({"id":"00000000-0000-4000-8000-000000000001", "sessionId":"00000000-0000-4000-8000-000000000002", "serverId":"00000000-0000-4000-8000-000000000003", "workspaceId":"ws", "mode":"PLAN", "policyVersion":0, "argv":["/tools/server"], "env":{}, "secretEnvNames":["TOKEN"], "mounts":[{"hostPath":"/tmp/server", "sandboxPath":"/tools/server"}], "workspaceAccess":"none", "network":"denied", "expiresAt":2000})).unwrap()
}
fn auth() -> Authorization {
    Authorization::new(Authority {
        workspace_id: "ws".into(),
        session_id: request().session_id,
        user_id: "user".into(),
        workspace_trusted: true,
        mode: Mode::Plan,
        policy: ExecutionPolicy::Auto,
        policy_version: 0,
        snapshot_digest: "a".repeat(64),
    })
    .unwrap()
}
#[test]
fn local_server_always_requires_exact_single_use_approval() {
    let mut auth = auth();
    let request = request();
    let digest = request.digest().unwrap();
    assert_eq!(
        auth.consume_launch(&request, &"f".repeat(64), 1000)
            .unwrap_err()
            .code,
        ErrorCode::ApprovalRequired
    );
    let receipt = auth
        .decide_launch(&request, &digest, UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    let mut changed = request.clone();
    changed.argv.push("changed".into());
    assert!(auth.consume_launch(&changed, &receipt.token, 1000).is_err());
    auth.consume_launch(&request, &receipt.token, 1000).unwrap();
    assert_eq!(
        auth.consume_launch(&request, &receipt.token, 1000)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}
#[test]
fn launch_rejects_loader_env_protected_mounts_expiry_and_scope_changes() {
    let mut auth = auth();
    for env in [
        json!({"LD_PRELOAD":"x"}),
        json!({"NODE_OPTIONS":"x"}),
        json!({"PATH":"/tmp"}),
    ] {
        let mut r = request();
        r.env = serde_json::from_value(env).unwrap();
        assert!(r.digest().is_err());
    }
    let mut r = request();
    r.mounts[0].sandbox_path = "/proc/secret".into();
    assert!(r.digest().is_err());
    let mut r = request();
    r.workspace_id = "other".into();
    assert!(
        auth.decide_launch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
            .is_err()
    );
    let r = request();
    assert!(
        auth.decide_launch(&r, &r.digest().unwrap(), UserDecision::Approve, 2000)
            .is_err()
    );
}
