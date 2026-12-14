use agentstudio_native_core::authorization::autonomy::AutonomyGrant;
use agentstudio_native_core::authorization::{
    ActionRequest, Authority, Authorization, ExecutionPolicy, Mode, NetworkScope, UserDecision,
};
fn auth(policy: ExecutionPolicy, mode: Mode) -> Authorization {
    Authorization::new(Authority {
        workspace_id: "fixture".into(),
        session_id: "00000000-0000-4000-8000-000000000001".into(),
        user_id: "human".into(),
        workspace_trusted: true,
        mode,
        policy,
        policy_version: 1,
        snapshot_digest: "a".repeat(64),
    })
    .unwrap()
}
fn grant(a: &Authorization) -> AutonomyGrant {
    AutonomyGrant {
        id: "00000000-0000-4000-8000-000000000002".into(),
        session_id: "00000000-0000-4000-8000-000000000001".into(),
        workspace_id: "fixture".into(),
        mode: Mode::Code,
        policy_version: 1,
        snapshot_digest: "a".repeat(64),
        broker_nonce: a.autonomy_nonce().to_owned(),
        model_id: "b".repeat(64),
        scope: vec!["main.txt".into()],
        argv: vec!["/bin/cat".into(), "/work/main.txt".into()],
        max_attempts: 2,
        max_output_tokens: 4096,
        max_context_bytes: 32768,
        expires_at: 200_000,
    }
}
fn action(g: &AutonomyGrant, id: &str) -> ActionRequest {
    ActionRequest {
        id: id.into(),
        session_id: g.session_id.clone(),
        task_id: g.id.clone(),
        agent_id: format!("patch-test:{}", "c".repeat(64)),
        model_id: g.model_id.clone(),
        workspace_id: g.workspace_id.clone(),
        mode: g.mode,
        policy_version: g.policy_version,
        snapshot_digest: g.snapshot_digest.clone(),
        argv: g.argv.clone(),
        cwd: ".".into(),
        network: NetworkScope::Denied,
        timeout_ms: 30_000,
        max_output_bytes: 8192,
        expires_at: 120_000,
    }
}
#[test]
fn grant_requires_auto_writer_and_exact_displayed_digest() {
    for (policy, mode) in [
        (ExecutionPolicy::Manual, Mode::Code),
        (ExecutionPolicy::Auto, Mode::Plan),
    ] {
        let mut a = auth(policy, mode);
        let g = grant(&a);
        assert!(
            a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
                .is_err()
        );
    }
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    let h = g.digest().unwrap();
    assert!(
        a.decide_autonomy(&g, &"d".repeat(64), UserDecision::Approve, 1000)
            .is_err()
    );
    a.decide_autonomy(&g, &h, UserDecision::Deny, 1000).unwrap();
    assert!(
        a.decide_autonomy(&g, &h, UserDecision::Approve, 1000)
            .is_err()
    );
}
#[test]
fn exact_command_scope_and_attempt_count_are_enforced() {
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap();
    let r = action(&g, "00000000-0000-4000-8000-000000000003");
    assert!(
        a.authorize_autonomy(&g.id, &r, &g.id, &["outside.txt".into()], 1000)
            .is_err()
    );
    let mut wrong = action(&g, "00000000-0000-4000-8000-000000000004");
    wrong.argv = vec!["/bin/true".into()];
    assert!(
        a.authorize_autonomy(&g.id, &wrong, &g.id, &g.scope, 1000)
            .is_err()
    );
    let receipt = a
        .authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
        .unwrap();
    assert!(receipt.single_use);
    assert!(
        a.authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
            .is_err()
    );
    let r2 = action(&g, "00000000-0000-4000-8000-000000000005");
    a.authorize_autonomy(&g.id, &r2, &g.id, &g.scope, 1000)
        .unwrap();
    let r3 = action(&g, "00000000-0000-4000-8000-000000000006");
    assert!(
        a.authorize_autonomy(&g.id, &r3, &g.id, &g.scope, 1000)
            .is_err()
    );
}
#[test]
fn revocation_expiry_restart_and_identity_changes_fail_closed() {
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    let r = action(&g, "00000000-0000-4000-8000-000000000003");
    assert!(
        a.authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
            .is_err()
    );
    a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap();
    let mut wrong = action(&g, "00000000-0000-4000-8000-000000000004");
    wrong.model_id = "e".repeat(64);
    assert!(
        a.authorize_autonomy(&g.id, &wrong, &g.id, &g.scope, 1000)
            .is_err()
    );
    assert!(
        a.authorize_autonomy(
            &g.id,
            &r,
            "00000000-0000-4000-8000-000000000007",
            &g.scope,
            1000
        )
        .is_err()
    );
    assert!(
        a.authorize_autonomy(&g.id, &r, &g.id, &g.scope, g.expires_at)
            .is_err()
    );
    a.revoke_autonomy(&g.id).unwrap();
    assert!(
        a.authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
            .is_err()
    );
    assert!(
        auth(ExecutionPolicy::Auto, Mode::Code)
            .authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
            .is_err()
    );
}

#[test]
fn revocation_invalidates_an_unconsumed_derived_receipt() {
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap();
    let r = action(&g, "00000000-0000-4000-8000-000000000003");
    let receipt = a
        .authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
        .unwrap();
    a.revoke_autonomy(&g.id).unwrap();
    assert!(a.consume(&r, &receipt.token, 1000).is_err());
}

#[test]
fn edit_reservations_are_finite_and_bound_to_budget_scope_and_model() {
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap();
    assert!(
        a.reserve_autonomy_edit(&g.id, &g.scope, &g.model_id, 8192, 32768, 1000)
            .is_err()
    );
    assert!(
        a.reserve_autonomy_edit(
            &g.id,
            &["outside.txt".into()],
            &g.model_id,
            4096,
            32768,
            1000
        )
        .is_err()
    );
    for _ in 0..2 {
        a.reserve_autonomy_edit(&g.id, &g.scope, &g.model_id, 4096, 32768, 1000)
            .unwrap();
    }
    assert!(
        a.reserve_autonomy_edit(&g.id, &g.scope, &g.model_id, 4096, 32768, 1000)
            .is_err()
    );
}

#[test]
fn grant_digest_matches_the_shared_typescript_fixture() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../fixtures/security/autonomy-grant-v16.json"
    ))
    .unwrap();
    let g: AutonomyGrant = serde_json::from_value(fixture["grant"].clone()).unwrap();
    assert_eq!(g.digest().unwrap(), fixture["digest"].as_str().unwrap());
}

#[test]
fn repeat_broker_execution_is_only_for_consumed_actions_in_the_same_live_grant() {
    let mut a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    a.decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
        .unwrap();
    let r = action(&g, "00000000-0000-4000-8000-000000000003");
    let receipt = a
        .authorize_autonomy(&g.id, &r, &g.id, &g.scope, 1000)
        .unwrap();
    a.consume(&r, &receipt.token, 1000).unwrap();
    let next = action(&g, "00000000-0000-4000-8000-000000000004");
    assert!(!a.can_continue_autonomy(&next, Some(&r.id), 1000));
    a.authorize_autonomy(&g.id, &next, &g.id, &g.scope, 1000)
        .unwrap();
    assert!(a.can_continue_autonomy(&next, Some(&r.id), 1000));
    assert!(!a.can_continue_autonomy(&next, Some(&next.id), 1000));
    assert!(!a.can_continue_autonomy(&next, Some("unknown"), 1000));
    a.revoke_autonomy(&g.id).unwrap();
    assert!(!a.can_continue_autonomy(&next, Some(&r.id), 1000));
}

#[test]
fn an_old_grant_decision_cannot_be_replayed_after_broker_restart() {
    let a = auth(ExecutionPolicy::Auto, Mode::Code);
    let g = grant(&a);
    let mut restarted = auth(ExecutionPolicy::Auto, Mode::Code);
    assert_ne!(a.autonomy_nonce(), restarted.autonomy_nonce());
    assert!(
        restarted
            .decide_autonomy(&g, &g.digest().unwrap(), UserDecision::Approve, 1000)
            .is_err()
    );
}
