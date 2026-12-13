#![cfg(all(target_os = "linux", target_arch = "x86_64"))]
use agentstudio_native_core::authorization::{
    Authority, Authorization, ExecutionPolicy, Mode, UserDecision, patch::PatchActionRequest,
};
use serde_json::json;

fn authority(mode: Mode, policy: ExecutionPolicy) -> Authority {
    Authority {
        workspace_id: "workspace".into(),
        session_id: "00000000-0000-4000-8000-000000000002".into(),
        user_id: "host:1000".into(),
        workspace_trusted: true,
        mode,
        policy,
        policy_version: 7,
        snapshot_digest: "a".repeat(64),
    }
}
fn request() -> PatchActionRequest {
    serde_json::from_value(json!({
        "id":"00000000-0000-4000-8000-000000000001",
        "sessionId":"00000000-0000-4000-8000-000000000002",
        "workspaceId":"workspace","taskId":"00000000-0000-4000-8000-000000000003",
        "agentId":"review-ui","modelId":"human","mode":"CODE","policyVersion":7,
        "revisionId":"00000000-0000-4000-8000-000000000004",
        "patchDigest":"b".repeat(64),"baseManifestHash":"a".repeat(64),
        "reviewDigest":"c".repeat(64),"editorDigest":"d".repeat(64),
        "kind":"apply","transactionId":null,"observedStateDigest":"e".repeat(64),"expiresAt":1100
    }))
    .unwrap()
}
#[test]
fn read_only_modes_and_untrusted_workspaces_cannot_approve_patch_even_in_auto() {
    for mode in [Mode::Plan, Mode::Reviewer] {
        let mut broker = Authorization::new(authority(mode, ExecutionPolicy::Auto)).unwrap();
        let mut r = request();
        r.mode = mode;
        assert!(broker.assess_patch(&r, 1000).is_err());
        assert!(
            broker
                .decide_patch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
                .is_err()
        );
    }
    let mut a = authority(Mode::Code, ExecutionPolicy::Auto);
    a.workspace_trusted = false;
    assert!(
        Authorization::new(a)
            .unwrap()
            .assess_patch(&request(), 1000)
            .is_err()
    );
}
#[test]
fn exact_patch_approval_remains_manual_single_use_expiring_and_connection_bound() {
    let r = request();
    let mut broker = Authorization::new(authority(Mode::Code, ExecutionPolicy::Auto)).unwrap();
    assert!(broker.consume_patch(&r, &"0".repeat(64), 1000).is_err());
    let receipt = broker
        .decide_patch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    assert!(broker.consume_patch(&r, &receipt.token, 1100).is_err());
    let mut restarted = Authorization::new(authority(Mode::Code, ExecutionPolicy::Auto)).unwrap();
    assert!(restarted.consume_patch(&r, &receipt.token, 1000).is_err());
    broker.consume_patch(&r, &receipt.token, 1000).unwrap();
    assert!(broker.consume_patch(&r, &receipt.token, 1000).is_err());
    assert!(
        broker
            .decide_patch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
            .is_err()
    );
}
#[test]
fn receipt_binds_revision_base_editor_review_recovery_and_authority_context() {
    let r = request();
    let mut broker = Authorization::new(authority(Mode::Code, ExecutionPolicy::Manual)).unwrap();
    let receipt = broker
        .decide_patch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap()
        .unwrap();
    for field in [
        "revisionId",
        "patchDigest",
        "baseManifestHash",
        "editorDigest",
        "reviewDigest",
        "observedStateDigest",
        "workspaceId",
        "sessionId",
        "policyVersion",
        "kind",
    ] {
        let mut value = serde_json::to_value(&r).unwrap();
        value[field] = match field {
            "revisionId" | "sessionId" => json!("00000000-0000-4000-8000-000000000099"),
            "workspaceId" => json!("other"),
            "policyVersion" => json!(8),
            "kind" => json!("rollback"),
            _ => json!("f".repeat(64)),
        };
        let changed: PatchActionRequest = serde_json::from_value(value).unwrap();
        assert!(
            broker
                .consume_patch(&changed, &receipt.token, 1000)
                .is_err(),
            "{field}"
        );
    }
    broker.consume_patch(&r, &receipt.token, 1000).unwrap();
}
#[test]
fn denied_decision_and_wrong_shown_digest_cannot_create_authority() {
    let r = request();
    let mut broker = Authorization::new(authority(Mode::Code, ExecutionPolicy::Manual)).unwrap();
    assert!(
        broker
            .decide_patch(&r, &"0".repeat(64), UserDecision::Approve, 1000)
            .is_err()
    );
    assert!(
        broker
            .decide_patch(&r, &r.digest().unwrap(), UserDecision::Deny, 1000)
            .unwrap()
            .is_none()
    );
    assert!(
        broker
            .decide_patch(&r, &r.digest().unwrap(), UserDecision::Approve, 1000)
            .is_err()
    );
    assert!(broker.consume_patch(&r, &"0".repeat(64), 1000).is_err());
}
