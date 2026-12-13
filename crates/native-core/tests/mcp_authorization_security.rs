use agentstudio_native_core::authorization::{
    Authority, Authorization, ExecutionPolicy, Mode, UserDecision,
    mcp::{McpOutcome, McpToolCallRequest, ToolClassification},
};
use agentstudio_native_core::protocol::ErrorCode;
use serde_json::json;

const NOW: u64 = 1000;
const SERVER: &str = "00000000-0000-4000-8000-000000000004";
const TOOL: &str = "mcp__fake__echo";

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

fn request(mode: Mode, classification: ToolClassification) -> McpToolCallRequest {
    let mut value = json!({
        "argumentsDigest": "d".repeat(64), "classification": "unknown", "expiresAt": 1100,
        "id": "00000000-0000-4000-8000-000000000001", "mode": "CODE",
        "namespacedToolId": TOOL, "policyVersion": 7,
        "runId": "00000000-0000-4000-8000-000000000003", "schemaHash": "c".repeat(64),
        "serverId": SERVER, "sessionId": "00000000-0000-4000-8000-000000000002"
    });
    value["mode"] = serde_json::to_value(mode).unwrap();
    value["classification"] = serde_json::to_value(classification).unwrap();
    serde_json::from_value(value).unwrap()
}

fn broker(mode: Mode, policy: ExecutionPolicy) -> Authorization {
    let mut broker = Authorization::new(authority(mode, policy)).unwrap();
    broker
        .register_mcp_tool(SERVER, TOOL, &"c".repeat(64))
        .unwrap();
    broker
}

#[test]
fn manual_approval_binds_exact_arguments_and_is_consumed_once() {
    let mut b = broker(Mode::Code, ExecutionPolicy::Manual);
    let req = request(Mode::Code, ToolClassification::Unknown);
    assert_eq!(
        b.assess_mcp(&req, NOW).unwrap_err().code,
        ErrorCode::ApprovalRequired
    );
    let receipt = b
        .decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    let mut forged = req.clone();
    forged.arguments_digest = "e".repeat(64);
    assert_eq!(
        b.consume_mcp(&forged, Some(&receipt.token), NOW)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    b.consume_mcp(&req, Some(&receipt.token), NOW).unwrap();
    assert_eq!(
        b.consume_mcp(&req, Some(&receipt.token), NOW)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}

#[test]
fn server_hints_or_request_classification_cannot_authorize_read_only_modes() {
    for mode in [Mode::Plan, Mode::Reviewer] {
        for policy in [ExecutionPolicy::Auto, ExecutionPolicy::Manual] {
            let mut b = broker(mode, policy);
            for classification in [
                ToolClassification::Unknown,
                ToolClassification::Mutating,
                ToolClassification::ReadOnly,
            ] {
                let req = request(mode, classification);
                assert!(b.assess_mcp(&req, NOW).is_err());
                assert!(
                    b.decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
                        .is_err()
                );
                assert!(b.consume_mcp(&req, None, NOW).is_err());
            }
            b.classify_mcp_tool(SERVER, TOOL, &"c".repeat(64), ToolClassification::ReadOnly)
                .unwrap();
            let req = request(mode, ToolClassification::ReadOnly);
            if policy == ExecutionPolicy::Auto {
                b.assess_mcp(&req, NOW).unwrap();
                b.consume_mcp(&req, None, NOW).unwrap();
                assert_eq!(
                    b.consume_mcp(&req, None, NOW).unwrap_err().code,
                    ErrorCode::Conflict
                );
            } else {
                assert_eq!(
                    b.assess_mcp(&req, NOW).unwrap_err().code,
                    ErrorCode::ApprovalRequired
                );
            }
        }
    }
}

#[test]
fn changed_schema_disconnect_or_reclassification_revokes_pending_receipts() {
    for change in 0..4 {
        let mut b = broker(Mode::Code, ExecutionPolicy::Manual);
        let req = request(Mode::Code, ToolClassification::Unknown);
        let receipt = b
            .decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
            .unwrap()
            .unwrap();
        match change {
            0 => {
                b.register_mcp_tool(SERVER, TOOL, &"b".repeat(64)).unwrap();
            }
            1 => {
                b.remove_mcp_server(SERVER).unwrap();
            }
            2 => {
                b.classify_mcp_tool(SERVER, TOOL, &"c".repeat(64), ToolClassification::ReadOnly)
                    .unwrap();
            }
            // An A -> B -> A schema change must never resurrect an old approval.
            _ => {
                b.register_mcp_tool(SERVER, TOOL, &"b".repeat(64)).unwrap();
                b.register_mcp_tool(SERVER, TOOL, &"c".repeat(64)).unwrap();
            }
        }
        assert!(b.consume_mcp(&req, Some(&receipt.token), NOW).is_err());
    }
}

#[test]
fn stale_user_classification_and_scope_forgery_are_rejected() {
    let mut b = broker(Mode::Code, ExecutionPolicy::Auto);
    assert_eq!(
        b.classify_mcp_tool(SERVER, TOOL, &"b".repeat(64), ToolClassification::ReadOnly)
            .unwrap_err()
            .code,
        ErrorCode::StaleBase
    );
    let base = request(Mode::Code, ToolClassification::Unknown);
    for change in 0..7 {
        let mut req = base.clone();
        match change {
            0 => req.session_id = "00000000-0000-4000-8000-000000000009".into(),
            1 => req.mode = Mode::Orchestrator,
            2 => req.policy_version += 1,
            3 => req.schema_hash = "e".repeat(64),
            4 => req.server_id = "00000000-0000-4000-8000-000000000009".into(),
            5 => req.expires_at = NOW,
            _ => req.expires_at = NOW + 300_001,
        }
        assert!(
            b.decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
                .is_err()
        );
    }
    let mut untrusted = authority(Mode::Code, ExecutionPolicy::Auto);
    untrusted.workspace_trusted = false;
    let mut b = Authorization::new(untrusted).unwrap();
    b.register_mcp_tool(SERVER, TOOL, &"c".repeat(64)).unwrap();
    assert_eq!(
        b.assess_mcp(&base, NOW).unwrap_err().code,
        ErrorCode::PolicyDenied
    );
}

#[test]
fn denial_expiry_and_receipts_from_other_brokers_never_dispatch() {
    let req = request(Mode::Code, ToolClassification::Unknown);
    let mut b = broker(Mode::Code, ExecutionPolicy::Manual);
    let receipt = b
        .decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    let mut other = broker(Mode::Code, ExecutionPolicy::Manual);
    assert!(other.consume_mcp(&req, Some(&receipt.token), NOW).is_err());
    assert!(
        b.consume_mcp(&req, Some(&receipt.token), req.expires_at)
            .is_err()
    );
    b.decide_mcp(&req, &req.digest().unwrap(), UserDecision::Deny, NOW)
        .unwrap();
    assert!(b.consume_mcp(&req, Some(&receipt.token), NOW).is_err());
    assert!(
        b.decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
            .is_err()
    );
}

#[test]
fn strict_wire_validation_and_canonical_digest_are_stable() {
    let req = request(Mode::Code, ToolClassification::Unknown);
    let bytes = req.canonical_bytes().unwrap();
    assert_eq!(
        req.digest().unwrap(),
        "5fbda31889b06e234f61f5965955c080a9160a2934ac49067ed0345e09997cba"
    );
    let value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let sorted = serde_json::to_vec(&value).unwrap();
    assert_eq!(bytes, sorted);
    for invalid in ["mcp__fake__", "echo", "mcp__FAKE__echo", "mcp__fake__é"] {
        let mut req = req.clone();
        req.namespaced_tool_id = invalid.into();
        assert_eq!(req.digest().unwrap_err().code, ErrorCode::InvalidMessage);
    }
    let mut value = value.clone();
    value["readOnlyHint"] = json!(true);
    assert!(serde_json::from_value::<McpToolCallRequest>(value).is_err());
}

#[test]
fn outcomes_are_single_use_and_survive_disconnection_after_dispatch() {
    let mut b = broker(Mode::Code, ExecutionPolicy::Manual);
    let req = request(Mode::Code, ToolClassification::Unknown);
    assert!(b.finish_mcp(&req, McpOutcome::Ok).is_err());
    let receipt = b
        .decide_mcp(&req, &req.digest().unwrap(), UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    assert!(b.finish_mcp(&req, McpOutcome::Ok).is_err());
    b.consume_mcp(&req, Some(&receipt.token), NOW).unwrap();
    b.remove_mcp_server(SERVER).unwrap();
    let mut forged = req.clone();
    forged.arguments_digest = "a".repeat(64);
    assert!(b.finish_mcp(&forged, McpOutcome::Ok).is_err());
    b.finish_mcp(&req, McpOutcome::Unknown).unwrap();
    assert_eq!(
        b.finish_mcp(&req, McpOutcome::Ok).unwrap_err().code,
        ErrorCode::Conflict
    );
}

#[test]
fn repeated_discovery_preserves_classification_but_never_resurrects_denials() {
    let mut b = broker(Mode::Code, ExecutionPolicy::Auto);
    b.classify_mcp_tool(SERVER, TOOL, &"c".repeat(64), ToolClassification::ReadOnly)
        .unwrap();
    let req = request(Mode::Code, ToolClassification::ReadOnly);
    b.register_mcp_tool(SERVER, TOOL, &"c".repeat(64)).unwrap();
    b.assess_mcp(&req, NOW).unwrap();
    b.decide_mcp(&req, &req.digest().unwrap(), UserDecision::Deny, NOW)
        .unwrap();
    assert!(b.consume_mcp(&req, None, NOW).is_err());
}
