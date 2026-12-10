use agentstudio_native_core::authorization::{
    ActionRequest, Authority, Authorization, ExecutionPolicy, Mode, UserDecision,
};
use agentstudio_native_core::protocol::ErrorCode;
use serde_json::json;

const NOW: u64 = 1000;

fn action() -> ActionRequest {
    serde_json::from_value(json!({
        "id": "00000000-0000-4000-8000-000000000001",
        "sessionId": "00000000-0000-4000-8000-000000000002",
        "taskId": "00000000-0000-4000-8000-000000000003",
        "agentId": "agent", "modelId": "fake/test", "mode": "CODE", "policyVersion": 7,
        "workspaceId": "workspace", "snapshotDigest": "a".repeat(64),
        "argv": ["/usr/bin/printf", "%s", "é🙂", ""], "cwd": "src", "network": "denied",
        "timeoutMs": 1000, "maxOutputBytes": 4096, "expiresAt": 1100
    }))
    .expect("valid wire action")
}

fn authority() -> Authority {
    Authority {
        workspace_id: "workspace".to_owned(),
        session_id: "00000000-0000-4000-8000-000000000002".to_owned(),
        user_id: "host:1000".to_owned(),
        workspace_trusted: true,
        mode: Mode::Code,
        policy: ExecutionPolicy::Manual,
        policy_version: 7,
        snapshot_digest: "a".repeat(64),
    }
}

fn broker() -> Authorization {
    Authorization::new(authority()).expect("valid authority")
}

#[test]
fn exact_action_requires_approval_then_consumes_once() {
    let request = action();
    let digest = request.digest().expect("hash");
    assert_eq!(
        digest,
        "75d91612b67994e117f1a6c45f2d5d94918b13f8433f3b83654a434fde654516"
    );
    let mut broker = broker();
    assert_eq!(
        broker.assess(&request, NOW).unwrap_err().code,
        ErrorCode::ApprovalRequired
    );
    let receipt = broker
        .decide(&request, &digest, UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(receipt.token.len(), 64);
    assert_eq!(receipt.request_digest, digest);
    assert_eq!(receipt.expires_at, request.expires_at);
    assert!(receipt.single_use);
    assert_eq!(
        broker
            .consume(&request, &"f".repeat(64), NOW)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    broker.consume(&request, &receipt.token, NOW).unwrap();
    assert_eq!(
        broker
            .consume(&request, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
    assert_eq!(
        broker
            .decide(&request, &digest, UserDecision::Approve, NOW)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}

#[test]
fn approvals_do_not_broaden_mode_trust_or_snapshot_authority() {
    let request = action();
    for mode in [Mode::Plan, Mode::Reviewer] {
        let authority = Authority {
            mode,
            policy: ExecutionPolicy::Auto,
            ..authority()
        };
        let broker = Authorization::new(authority).unwrap();
        let mut action = request.clone();
        action.mode = mode;
        assert_eq!(
            broker.assess(&action, NOW).unwrap_err().code,
            ErrorCode::PolicyDenied
        );
        assert_eq!(
            broker.assess(&request, NOW).unwrap_err().code,
            ErrorCode::PolicyDenied
        );
    }
    let untrusted = Authorization::new(Authority {
        workspace_trusted: false,
        ..authority()
    })
    .unwrap();
    assert_eq!(
        untrusted.assess(&request, NOW).unwrap_err().code,
        ErrorCode::PolicyDenied
    );
    let auto = Authorization::new(Authority {
        policy: ExecutionPolicy::Auto,
        ..authority()
    })
    .unwrap();
    assert_eq!(
        auto.assess(&request, NOW).unwrap_err().code,
        ErrorCode::ApprovalRequired
    );

    let mut changed = request.clone();
    changed.snapshot_digest = "b".repeat(64);
    assert_eq!(
        auto.assess(&changed, NOW).unwrap_err().code,
        ErrorCode::StaleBase
    );
    changed = request.clone();
    changed.policy_version += 1;
    assert_eq!(
        auto.assess(&changed, NOW).unwrap_err().code,
        ErrorCode::PolicyDenied
    );
    changed.workspace_id = "another-workspace".to_owned();
    assert_eq!(
        auto.assess(&changed, NOW).unwrap_err().code,
        ErrorCode::PolicyDenied
    );
}

#[test]
fn mutation_of_approved_arguments_or_bootstrap_user_cannot_consume() {
    let request = action();
    let digest = request.digest().unwrap();
    let mut changed = request.clone();
    changed.argv[2].push('!');
    let mut broker = broker();
    assert_eq!(
        broker
            .decide(&changed, &digest, UserDecision::Approve, NOW)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    let receipt = broker
        .decide(&request, &digest, UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        broker
            .consume(&changed, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    let mut other = Authorization::new(Authority {
        user_id: "host:1001".to_owned(),
        ..authority()
    })
    .unwrap();
    assert_eq!(
        other
            .consume(&request, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::ApprovalRequired
    );
    let mut restarted = Authorization::new(authority()).unwrap();
    assert_eq!(
        restarted
            .consume(&request, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::ApprovalRequired
    );
    broker.consume(&request, &receipt.token, NOW).unwrap();
}

#[test]
fn denied_and_expired_receipts_are_terminal_for_dispatch() {
    let request = action();
    let digest = request.digest().unwrap();
    let mut expired = broker();
    let receipt = expired
        .decide(&request, &digest, UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    assert_eq!(
        expired
            .consume(&request, &receipt.token, request.expires_at)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );

    let mut denied = broker();
    let receipt = denied
        .decide(&request, &digest, UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    assert!(
        denied
            .decide(&request, &digest, UserDecision::Deny, NOW)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        denied
            .consume(&request, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::PolicyDenied
    );
    assert_eq!(
        denied
            .decide(&request, &digest, UserDecision::Approve, NOW)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}

#[test]
fn validation_caps_bytes_and_rejects_noncanonical_scope() {
    let request = action();
    assert!(request.canonical_bytes().is_ok());
    for invalid in [
        "/original",
        "../original",
        "src//tests",
        "src/./tests",
        "src\\tests",
    ] {
        let mut request = request.clone();
        request.cwd = invalid.to_owned();
        assert_eq!(
            request.digest().unwrap_err().code,
            ErrorCode::InvalidMessage
        );
    }
    let mut request = request.clone();
    request.argv.extend((0..9).map(|_| "\\".repeat(4096)));
    assert_eq!(
        request.digest().unwrap_err().code,
        ErrorCode::InvalidMessage
    );
}

#[test]
fn decision_capacity_does_not_evict_consumed_approval() {
    let request = action();
    let digest = request.digest().unwrap();
    let mut broker = broker();
    let receipt = broker
        .decide(&request, &digest, UserDecision::Approve, NOW)
        .unwrap()
        .unwrap();
    broker.consume(&request, &receipt.token, NOW).unwrap();
    let mut other = request.clone();
    for sequence in 2..=4096 {
        other.id = format!("00000000-0000-4000-8000-{sequence:012x}");
        let digest = other.digest().unwrap();
        assert!(
            broker
                .decide(&other, &digest, UserDecision::Deny, NOW)
                .unwrap()
                .is_none()
        );
    }
    other.id = "00000000-0000-4000-8000-000000001001".to_owned();
    assert_eq!(
        broker
            .decide(&other, &other.digest().unwrap(), UserDecision::Approve, NOW)
            .unwrap_err()
            .code,
        ErrorCode::BudgetExceeded
    );
    assert_eq!(
        broker
            .consume(&request, &receipt.token, NOW)
            .unwrap_err()
            .code,
        ErrorCode::Conflict
    );
}
