//! Trusted patch endpoint: no original mutation occurs without a consumed exact-revision receipt.
use super::*;
use crate::authorization::patch::PatchActionRequest;
use crate::patch::{PatchRevision, PatchStore, PendingTransaction, TestOutcome};
fn unavailable() -> RpcError {
    RpcError::new(
        ErrorCode::UnsupportedIsolation,
        "native patch storage is unavailable",
    )
}
fn record(state: &State, event: &str, value: Value) -> Result<(), RpcError> {
    state
        .journal
        .lock()
        .map_err(internal)?
        .as_mut()
        .ok_or_else(unsupported_journal)?
        .append(json!({"event":event,"payload":value}))
}
fn validate(
    state: &State,
    store: &PatchStore,
    r: &PatchActionRequest,
) -> Result<PatchRevision, RpcError> {
    let revision = store.revision(&r.revision_id)?;
    if revision.digest()? != r.patch_digest
        || revision.base_manifest_hash != r.base_manifest_hash
        || revision.workspace_id != r.workspace_id
    {
        return Err(RpcError::new(
            ErrorCode::StaleBase,
            "patch approval does not match immutable revision",
        ));
    }
    match r.kind.as_str() {
        "apply" => {
            if !state.strict || state.snapshot.is_none() {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "verified patch workspace unavailable",
                ));
            }
            store.latest(&revision)?;
            if store.pending()?.is_some()
                || store.state(&revision.id)? != "review_pending"
                || revision.session_id != r.session_id
            {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "patch is stale, complete or requires recovery",
                ));
            }
            store.require_tests(&revision)?;
        }
        "rollback" | "finalize" => {
            let pending = store.pending()?.ok_or_else(|| {
                RpcError::new(ErrorCode::Conflict, "no pending patch transaction")
            })?;
            if r.transaction_id.as_deref() != Some(pending.id.as_str())
                || pending.revision.id != revision.id
                || store.status()?.observed_state_digest != r.observed_state_digest
            {
                return Err(RpcError::new(
                    ErrorCode::StaleBase,
                    "patch recovery state changed",
                ));
            }
        }
        _ => {
            return Err(RpcError::new(
                ErrorCode::InvalidMessage,
                "invalid patch operation",
            ));
        }
    }
    Ok(revision)
}
pub(super) fn dispatch(state: &Arc<State>, method: &str, params: Value) -> Result<Value, RpcError> {
    let owner = state.patch_store.lock().map_err(internal)?;
    let store = owner.as_ref().ok_or_else(|| state.initialization_error())?;
    let mut authority = state.auth.lock().map_err(internal)?;
    let auth = authority
        .as_mut()
        .ok_or_else(|| state.initialization_error())?;
    let context = auth.patch_context();
    match method {
        "patch.autonomy.challenge" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {}
            let _: P = parse_params(params)?;
            auth.require_patch_writer()?;
            if !state.strict {
                return Err(unavailable());
            }
            Ok(json!({"brokerNonce":auth.autonomy_nonce()}))
        }
        "patch.autonomy.decide" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                grant: crate::authorization::autonomy::AutonomyGrant,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            if !state.strict {
                return Err(unavailable());
            }
            record(
                state,
                "autonomy.grant_decision_requested",
                json!({"grant":p.grant,"shownDigest":p.shown_digest,"decision":p.decision}),
            )?;
            let accepted = auth.decide_autonomy(&p.grant, &p.shown_digest, p.decision, now_ms())?;
            record(
                state,
                "autonomy.grant_decided",
                json!({"grantId":p.grant.id,"accepted":accepted}),
            )?;
            Ok(json!({"accepted":accepted}))
        }
        "patch.autonomy.check" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                grant_id: String,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            auth.check_autonomy(&p.grant_id, now_ms())?;
            Ok(json!({"active":true}))
        }
        "patch.autonomy.reserve" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                grant_id: String,
                scope: Vec<String>,
                model_id: String,
                max_output_tokens: u64,
                max_context_bytes: u64,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            record(
                state,
                "autonomy.edit_reserving",
                json!({"grantId":p.grant_id,"scope":p.scope,"modelId":p.model_id,"maxOutputTokens":p.max_output_tokens,"maxContextBytes":p.max_context_bytes}),
            )?;
            auth.reserve_autonomy_edit(
                &p.grant_id,
                &p.scope,
                &p.model_id,
                p.max_output_tokens,
                p.max_context_bytes,
                now_ms(),
            )?;
            Ok(json!({"reserved":true,"expiresAt":auth.autonomy_deadline(&p.grant_id)?}))
        }
        "patch.autonomy.revoke" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                grant_id: String,
            }
            let p: P = parse_params(params)?;
            record(
                state,
                "autonomy.grant_revoking",
                json!({"grantId":p.grant_id}),
            )?;
            auth.revoke_autonomy(&p.grant_id)?;
            Ok(json!({"revoked":true}))
        }
        "patch.autonomy.authorize" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                grant_id: String,
                revision_id: String,
                request: ActionRequest,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            let revision = store.revision(&p.revision_id)?;
            store.latest(&revision)?;
            let snapshot = state.snapshot.as_ref().ok_or_else(unavailable)?;
            if !state.strict
                || !revision.required_tests.contains(&p.request.id)
                || p.request.agent_id != format!("patch-test:{}", revision.digest()?)
                || store.expected_scratch_digest(snapshot, &revision)?
                    != PatchStore::scratch_digest(snapshot)?
            {
                return Err(RpcError::new(
                    ErrorCode::StaleBase,
                    "autonomous command does not bind current candidate",
                ));
            }
            record(
                state,
                "autonomy.test_authorizing",
                json!({"grantId":p.grant_id,"revisionId":p.revision_id,"requestDigest":p.request.digest()?}),
            )?;
            let paths = revision
                .files
                .iter()
                .map(|f| f.path.clone())
                .collect::<Vec<_>>();
            let receipt = auth.authorize_autonomy(
                &p.grant_id,
                &p.request,
                &revision.patch_id,
                &paths,
                now_ms(),
            )?;
            record(
                state,
                "autonomy.test_authorized",
                json!({"grantId":p.grant_id,"revisionId":p.revision_id,"requestDigest":receipt.request_digest}),
            )?;
            Ok(json!({"receipt":receipt}))
        }
        "patch.workspace" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {}
            let _: P = parse_params(params)?;
            Ok(match &state.snapshot {
                None => return Err(state.initialization_error()),
                Some(snapshot) => {
                    snapshot.verify_original_unchanged().map_err(|_| {
                        RpcError::new(
                            ErrorCode::StaleBase,
                            "original workspace changed since snapshot capture",
                        )
                    })?;
                    json!({"snapshotDigest":snapshot.manifest_digest(),"workspaceId":state.workspace_id,"baseCommit":snapshot.base_commit(),"strictExecution":state.strict,"reason":state.reason,"identity":state.identity})
                }
            })
        }
        "patch.base.content" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                path: String,
            }
            let p: P = parse_params(params)?;
            Ok(
                json!({"text":PatchStore::base_content(state.snapshot.as_ref().ok_or_else(unavailable)?,&p.path)?}),
            )
        }
        "patch.test.poll" | "patch.test.cancel" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {}
            let _: P = parse_params(params)?;
            drop(authority);
            drop(owner);
            super::dispatch(
                state,
                if method == "patch.test.poll" {
                    "process.poll"
                } else {
                    "process.cancel"
                },
                json!({}),
            )
        }
        "patch.test.assess" | "patch.test.decide" | "patch.test.start" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                revision_id: String,
                request: ActionRequest,
                shown_digest: Option<String>,
                decision: Option<UserDecision>,
                token: Option<String>,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            let revision = store.revision(&p.revision_id)?;
            store.latest(&revision)?;
            let snapshot = state.snapshot.as_ref().ok_or_else(unavailable)?;
            if !revision.required_tests.contains(&p.request.id)
                || p.request.agent_id != format!("patch-test:{}", revision.digest()?)
            {
                return Err(RpcError::new(
                    ErrorCode::StaleBase,
                    "test command does not bind the current immutable revision",
                ));
            }
            if method == "patch.test.assess" {
                if state.execution.lock().map_err(internal)?.active
                    || !state.local_servers.lock().map_err(internal)?.is_empty()
                {
                    return Err(RpcError::new(
                        ErrorCode::Conflict,
                        "scratch is executing; wait or cancel before preparing verification",
                    ));
                }
                // Durable intent precedes the first private write; a journal failure leaves scratch untouched.
                if store.restore_test_candidate(snapshot, &revision, || {
                    record(
                        state,
                        "patch.test_candidate_restoring",
                        json!({"revisionId":revision.id,"patchDigest":revision.digest()?}),
                    )
                })? {
                    record(
                        state,
                        "patch.test_candidate_restored",
                        json!({"revisionId":revision.id,"patchDigest":revision.digest()?}),
                    )?;
                }
            }
            if store.expected_scratch_digest(snapshot, &revision)?
                != PatchStore::scratch_digest(snapshot)?
            {
                return Err(RpcError::new(
                    ErrorCode::StaleBase,
                    "test command does not bind the current immutable revision",
                ));
            }
            if method == "patch.test.start" {
                let token = p.token.ok_or_else(unavailable)?;
                drop(authority);
                drop(owner);
                return super::dispatch(
                    state,
                    "process.start",
                    json!({"request":p.request,"token":token}),
                );
            }
            let digest = p.request.digest()?;
            if method == "patch.test.assess" {
                match auth.assess(&p.request, now_ms()) {
                    Err(e) if e.code == ErrorCode::ApprovalRequired => (),
                    Err(e) => return Err(e),
                    Ok(()) => (),
                }
                return Ok(json!({"requestDigest":digest}));
            }
            let decision = p.decision.ok_or_else(unavailable)?;
            let receipt = auth.decide(
                &p.request,
                p.shown_digest.as_deref().ok_or_else(unavailable)?,
                decision,
                now_ms(),
            )?;
            record(
                state,
                "patch.test_decision",
                json!({"authority":context,"revisionId":revision.id,"patchDigest":revision.digest()?,"requestDigest":digest,"decision":decision}),
            )?;
            Ok(json!({"receipt":receipt}))
        }
        "patch.test.attach" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                revision_id: String,
                action_id: String,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            let execution = state.execution.lock().map_err(internal)?;
            if execution.active || execution.last_action.as_deref() != Some(p.action_id.as_str()) {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "test action is not the completed broker command",
                ));
            }
            let outcome = match execution.complete.as_ref().ok_or_else(unavailable)? {
                Ok(run) => TestOutcome {
                    passed: run.exit_code == Some(0) && run.termination == RunTermination::Exited,
                    exit_code: run.exit_code,
                },
                Err(_) => TestOutcome {
                    passed: false,
                    exit_code: None,
                },
            };
            let results = store.record_test(
                state.snapshot.as_ref().ok_or_else(unavailable)?,
                &p.revision_id,
                &p.action_id,
                execution
                    .scratch_digest
                    .as_deref()
                    .ok_or_else(unavailable)?,
                execution
                    .request_digest
                    .as_deref()
                    .ok_or_else(unavailable)?,
                outcome,
            )?;
            record(
                state,
                "patch.test_recorded",
                json!({"authority":context,"revisionId":p.revision_id,"actionId":p.action_id}),
            )?;
            Ok(json!(results))
        }
        "patch.status" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {}
            let _: P = parse_params(params)?;
            Ok(json!(store.status()?))
        }
        "patch.revisions" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {}
            let _: P = parse_params(params)?;
            let values=store.revisions()?.into_iter().map(|r|Ok(json!({"id":r.id,"patchId":r.patch_id,"sessionId":r.session_id,"revision":r.revision,"patchDigest":r.digest()?,"state":store.state(&r.id)?}))).collect::<Result<Vec<_>,RpcError>>()?;
            Ok(json!(values))
        }
        "patch.revision.get" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                revision_id: String,
            }
            let p: P = parse_params(params)?;
            let revision = store.revision(&p.revision_id)?;
            Ok(
                json!({"revision":revision,"patchDigest":revision.digest()?,"state":store.state(&p.revision_id)?,"tests":store.test_results(&revision)?}),
            )
        }
        "patch.content" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                revision_id: String,
                path: String,
                side: String,
            }
            let p: P = parse_params(params)?;
            Ok(json!({"text":store.content(&p.revision_id,&p.path,&p.side)?}))
        }
        "patch.scratch.edit" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                path: String,
                text: Option<String>,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            if state.execution.lock().map_err(internal)?.active
                || !state.local_servers.lock().map_err(internal)?.is_empty()
                || store.pending()?.is_some()
            {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "scratch is executing or a patch needs recovery",
                ));
            }
            let snapshot = state.snapshot.as_ref().ok_or_else(unavailable)?;
            PatchStore::edit_scratch(snapshot, &p.path, p.text.as_deref())?;
            record(
                state,
                "patch.scratch_edited",
                json!({"authority":context,"path":p.path}),
            )?;
            Ok(json!({"edited":true}))
        }
        "patch.capture" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                id: String,
                patch_id: String,
                scope: Vec<String>,
                required_tests: Vec<String>,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            if state.execution.lock().map_err(internal)?.active
                || !state.local_servers.lock().map_err(internal)?.is_empty()
            {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "stop execution before capturing a patch",
                ));
            }
            let snapshot = state.snapshot.as_ref().ok_or_else(unavailable)?;
            let session = context["sessionId"].as_str().ok_or_else(unavailable)?;
            let revision = store.capture(
                snapshot,
                &p.id,
                &p.patch_id,
                session,
                p.scope,
                p.required_tests,
            )?;
            record(
                state,
                "patch.revision_captured",
                json!({"authority":context,"revisionId":revision.id,"patchDigest":revision.digest()?}),
            )?;
            Ok(
                json!({"revision":revision,"patchDigest":revision.digest()?,"state":"review_pending","tests":store.test_results(&revision)?}),
            )
        }
        "patch.rollback.prepare" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                revision_id: String,
                transaction_id: String,
            }
            let p: P = parse_params(params)?;
            auth.require_patch_writer()?;
            let result = store.prepare_rollback(&p.revision_id, &p.transaction_id)?;
            record(
                state,
                "patch.rollback_prepared",
                json!({"authority":context,"revisionId":p.revision_id,"transactionId":p.transaction_id}),
            )?;
            Ok(json!(result))
        }
        "patch.assess" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: PatchActionRequest,
            }
            let p: P = parse_params(params)?;
            validate(state, store, &p.request)?;
            let digest = auth.assess_patch(&p.request, now_ms())?;
            Ok(json!({"requestDigest":digest}))
        }
        "patch.decide" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: PatchActionRequest,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            validate(state, store, &p.request)?;
            let receipt = auth.decide_patch(&p.request, &p.shown_digest, p.decision, now_ms())?;
            record(
                state,
                "patch.user_decision",
                json!({"authority":context,"request":p.request,"requestDigest":p.request.digest()?,"decision":p.decision}),
            )?;
            if p.decision == UserDecision::Deny
                && let Some(transaction_id) = &p.request.transaction_id
                && store.cancel_prepared_rollback(transaction_id)?
            {
                record(
                    state,
                    "patch.rollback_abandoned",
                    json!({"authority":context,"transactionId":transaction_id,"revisionId":p.request.revision_id}),
                )?;
            }
            Ok(json!({"receipt":receipt}))
        }
        "patch.execute" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: PatchActionRequest,
                token: String,
            }
            let p: P = parse_params(params)?;
            validate(state, store, &p.request)?;
            if state.execution.lock().map_err(internal)?.active
                || !state.local_servers.lock().map_err(internal)?.is_empty()
            {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "stop execution before applying or recovering a patch",
                ));
            }
            auth.consume_patch(&p.request, &p.token, now_ms())?;
            record(
                state,
                "patch.approval_consumed",
                json!({"authority":context,"request":p.request,"requestDigest":p.request.digest()?}),
            )?;
            let mut event = |kind: &str, transaction: &PendingTransaction, index: usize| {
                record(
                    state,
                    "patch.transaction",
                    json!({"authority":context,"operation":kind,"transactionId":transaction.id,"revisionId":transaction.revision.id,"patchDigest":transaction.revision.digest()?,"fileIndex":index,"requestDigest":p.request.digest()?}),
                )
            };
            let outcome = if p.request.kind == "apply" {
                store.apply(
                    state.snapshot.as_ref().ok_or_else(unavailable)?,
                    &p.request.revision_id,
                    &p.request.id,
                    &mut event,
                )
            } else {
                store.recover(
                    p.request
                        .transaction_id
                        .as_deref()
                        .ok_or_else(unavailable)?,
                    &p.request.observed_state_digest,
                    &p.request.kind,
                    &mut event,
                )
            };
            if let Err(error) = outcome {
                // Once a durable pending transaction exists, a failure cannot prove
                // that no per-file operation happened. Preserve all evidence and
                // require explicit reconciliation rather than retrying the receipt.
                return if store.pending().is_ok_and(|p| p.is_none()) {
                    Err(error)
                } else {
                    Err(RpcError::new(
                        ErrorCode::UnknownOutcome,
                        "patch transaction requires explicit recovery; preserve source and backups",
                    ))
                };
            }
            Ok(
                json!({"state":store.state(&p.request.revision_id)?,"revisionId":p.request.revision_id}),
            )
        }
        _ => Err(RpcError::new(
            ErrorCode::InvalidMessage,
            "unknown patch broker method",
        )),
    }
}
