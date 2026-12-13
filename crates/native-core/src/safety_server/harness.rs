//! Private purpose-bound context/stdio lifecycle. Public provider compatibility stays separate.
use super::mcp_stdio::{
    ChannelPurpose, LocalServer, append, guard_worker_job, launch_finished_evidence,
};
use super::*;
use crate::authorization::harness_launch::HarnessRelayLaunchRequest;
use crate::sandbox::mcp::Relay;
use crate::workspace::{ScopedContext, ScopedContextFile};

fn context(
    state: &State,
    id: &str,
    request: &HarnessRelayLaunchRequest,
) -> Result<Arc<ScopedContext>, RpcError> {
    let context = state
        .harness_contexts
        .lock()
        .map_err(internal)?
        .get(id)
        .cloned()
        .ok_or_else(|| RpcError::new(ErrorCode::NotFound, "harness context unavailable"))?;
    context.verify_integrity().map_err(workspace_rpc)?;
    if request.harness.context_digest != context.bundle_digest()
        || request.harness.base_commit != context.base_commit()
        || request.harness.snapshot_digest != context.manifest_digest()
    {
        return Err(RpcError::new(
            ErrorCode::StaleBase,
            "harness context binding changed",
        ));
    }
    Ok(context)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScopedRequest {
    request: HarnessRelayLaunchRequest,
    context_id: String,
}

fn validate_context_input(input: &str) -> Result<(), RpcError> {
    if input.len() > 48 * 1024 {
        return Err(RpcError::new(
            ErrorCode::BudgetExceeded,
            "harness input exceeds private wire budget",
        ));
    }
    Ok(())
}

pub(super) fn dispatch(state: &Arc<State>, method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "harness.context.prepare" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                scope: Vec<ScopedContextFile>,
            }
            let p: P = parse_params(params)?;
            if state.auth.lock().map_err(internal)?.is_none() {
                return Err(state.initialization_error());
            }
            let mut contexts = state.harness_contexts.lock().map_err(internal)?;
            if contexts.len() >= 2 {
                return Err(RpcError::new(
                    ErrorCode::BudgetExceeded,
                    "prepared harness context limit reached",
                ));
            }
            let snapshot = state
                .snapshot
                .as_ref()
                .ok_or_else(|| state.initialization_error())?;
            let context = Arc::new(snapshot.scoped_context(&p.scope).map_err(workspace_rpc)?);
            let input = context.input().map_err(workspace_rpc)?;
            validate_context_input(&input)?;
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).map_err(|_| {
                RpcError::new(ErrorCode::Internal, "context identity generation failed")
            })?;
            bytes[6] = (bytes[6] & 15) | 64;
            bytes[8] = (bytes[8] & 63) | 128;
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            let id = format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            );
            let result = json!({"contextId":id,"bundleDigest":context.bundle_digest(),"baseCommit":context.base_commit(),"snapshotDigest":context.manifest_digest(),"contextBytes":input.len(),"input":input,"aggregateLimits":state.aggregate_limits});
            if serde_json::to_vec(&result)
                .map_err(|_| RpcError::new(ErrorCode::Internal, "context serialization failed"))?
                .len()
                > MAX_FRAME_BYTES - 1024
            {
                return Err(RpcError::new(
                    ErrorCode::BudgetExceeded,
                    "encoded harness context exceeds private wire budget",
                ));
            }
            append(
                state,
                json!({"event":method,"contextId":id,"bundleDigest":context.bundle_digest(),"contextBytes":result["contextBytes"]}),
            )?;
            contexts.insert(id, context);
            Ok(result)
        }
        "harness.context.close" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct P {
                context_id: String,
            }
            let p: P = parse_params(params)?;
            if state
                .local_servers
                .lock()
                .map_err(internal)?
                .values()
                .any(|server| server.context_id.as_deref() == Some(&p.context_id))
            {
                return Err(RpcError::new(
                    ErrorCode::Conflict,
                    "harness context is in use",
                ));
            }
            state
                .harness_contexts
                .lock()
                .map_err(internal)?
                .remove(&p.context_id);
            Ok(json!({"closed":true}))
        }
        "harness.launch.assess" => {
            let p: ScopedRequest = parse_params(params)?;
            context(state, &p.context_id, &p.request)?;
            if !state.strict {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "verified harness isolation unavailable",
                ));
            }
            if p.request.address_space_bytes > 536_870_912 && !state.aggregate_limits {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "expanded harness virtual address envelope requires aggregate limits",
                ));
            }
            let digest = state
                .auth
                .lock()
                .map_err(internal)?
                .as_ref()
                .ok_or_else(|| state.initialization_error())?
                .assess_harness_relay(&p.request, now_ms())?;
            Ok(json!({"requestDigest":digest}))
        }
        "harness.launch.decide" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct P {
                request: HarnessRelayLaunchRequest,
                context_id: String,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            context(state, &p.context_id, &p.request)?;
            let mut owner = state.auth.lock().map_err(internal)?;
            let auth = owner.as_mut().ok_or_else(|| state.initialization_error())?;
            let receipt =
                auth.decide_harness_relay(&p.request, &p.shown_digest, p.decision, now_ms())?;
            append(
                state,
                json!({"event":method,"authority":auth.mcp_context(),"actionId":p.request.harness.launch.id,"requestDigest":p.request.digest()?,"contextId":p.context_id,"decision":p.decision}),
            )?;
            Ok(json!({"receipt":receipt}))
        }
        "harness.launch.start" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct P {
                request: HarnessRelayLaunchRequest,
                context_id: String,
                token: String,
                relay_token: String,
            }
            let p: P = parse_params(params)?;
            if !state.strict {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "verified harness isolation unavailable",
                ));
            }
            if p.relay_token.len() != 64
                || !p
                    .relay_token
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || format!("{:x}", Sha256::digest(p.relay_token.as_bytes()))
                    != p.request.synthetic_token_digest
            {
                return Err(RpcError::new(
                    ErrorCode::PolicyDenied,
                    "invalid synthetic relay token",
                ));
            }
            let context = context(state, &p.context_id, &p.request)?;
            let snapshot = state
                .snapshot
                .clone()
                .ok_or_else(|| state.initialization_error())?;
            snapshot
                .verify_original_unchanged()
                .map_err(workspace_rpc)?;
            let mut servers = state.local_servers.lock().map_err(internal)?;
            if servers.len() >= 8
                || servers
                    .values()
                    .filter(|s| s.purpose == ChannelPurpose::Harness)
                    .count()
                    >= 2
                || servers
                    .values()
                    .any(|s| s.context_id.as_deref() == Some(&p.context_id))
            {
                return Err(RpcError::new(
                    ErrorCode::BudgetExceeded,
                    "harness channel limit or context already in use",
                ));
            }
            let mut owner = state.auth.lock().map_err(internal)?;
            let auth = owner.as_mut().ok_or_else(|| state.initialization_error())?;
            auth.consume_harness_relay(&p.request, &p.token, now_ms())?;
            let id = p.request.harness.launch.id.clone();
            let digest = p.request.digest()?;
            append(
                state,
                json!({"event":"harness.launch.dispatched","authority":auth.mcp_context(),"actionId":id,"requestDigest":digest,"contextId":p.context_id}),
            )?;
            let relay = Arc::new(Relay::default());
            let worker = relay.clone();
            let shared = state.clone();
            let action = id.clone();
            let thread = std::thread::spawn(move || {
                let attempted = guard_worker_job(|| {
                    shared.sandbox.run_harness_relay_profile(
                        &snapshot,
                        &context,
                        &p.request,
                        &p.relay_token,
                        worker.clone(),
                    )
                });
                let (result, failure) = match attempted {
                    Ok(result) => {
                        let failure =
                            crate::sandbox::harness::HarnessFailureKind::classify(&result);
                        (
                            result.map_err(|_| "isolated harness failed".to_owned()),
                            failure,
                        )
                    }
                    Err(fixed) => (
                        Err(fixed.to_owned()),
                        Some(crate::sandbox::harness::HarnessFailureKind::Unknown),
                    ),
                };
                if let Ok(mut kind) = worker.failure_kind.lock() {
                    *kind = failure;
                }
                let result = if snapshot.verify_original_unchanged().is_ok() {
                    result
                } else {
                    Err("original workspace changed".into())
                };
                let logged = append(
                    &shared,
                    launch_finished_evidence(
                        ChannelPurpose::Harness,
                        &action,
                        &digest,
                        &result,
                        failure,
                    ),
                );
                if let Ok(mut complete) = worker.complete.lock() {
                    *complete = Some(if logged.is_ok() {
                        result
                    } else {
                        Err("harness evidence could not be persisted".into())
                    });
                }
            });
            servers.insert(
                id.clone(),
                LocalServer {
                    relay,
                    thread: Some(thread),
                    purpose: ChannelPurpose::Harness,
                    context_id: Some(p.context_id),
                },
            );
            Ok(json!({"channelId":id}))
        }
        "harness.stdio.write" | "harness.stdio.poll" | "harness.stdio.close" => {
            let mapped = method.replacen("harness.", "mcp.", 1);
            super::mcp_stdio::dispatch_purpose(state, &mapped, params, ChannelPurpose::Harness)
        }
        _ => Err(RpcError::new(
            ErrorCode::InvalidMessage,
            "unknown private harness method",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn harness_evidence_cancelled_is_never_success_analytics() {
        let result = Ok(RunResult {
            termination: RunTermination::Cancelled,
            exit_code: None,
            signal: None,
            stdout: vec![],
            stderr: vec![],
        });
        let event =
            launch_finished_evidence(ChannelPurpose::Harness, "action", "digest", &result, None);
        assert_eq!(event["succeeded"], false);
        assert_eq!(event["termination"], "cancelled");
    }

    #[test]
    fn harness_evidence_success_requires_a_verified_clean_exit_without_diagnostics() {
        use crate::sandbox::harness::HarnessFailureKind;
        for (code, failure, success) in [
            (0, None, true),
            (1, None, false),
            (0, Some(HarnessFailureKind::ConfigInvalid), false),
        ] {
            let result = Ok(RunResult {
                termination: RunTermination::Exited,
                exit_code: Some(code),
                signal: None,
                stdout: vec![],
                stderr: b"private fixture data".to_vec(),
            });
            let event = launch_finished_evidence(
                ChannelPurpose::Harness,
                "action",
                "digest",
                &result,
                failure,
            );
            assert_eq!(event["succeeded"], success);
            assert_eq!(event["exitCode"], code);
            assert!(!event.to_string().contains("private"));
        }
        let event = launch_finished_evidence(
            ChannelPurpose::Harness,
            "action",
            "digest",
            &Err("private persistence failure".into()),
            None,
        );
        assert_eq!(event["succeeded"], false);
        assert_eq!(event["termination"], "unknown");
        assert!(!event.to_string().contains("private"));
    }
    #[test]
    fn prepared_context_input_matches_exact_utf8_contract_boundary() {
        assert!(validate_context_input(&"x".repeat(49152)).is_ok());
        assert!(validate_context_input(&"é".repeat(24576)).is_ok());
        assert_eq!(
            validate_context_input(&"x".repeat(49153)).unwrap_err().code,
            ErrorCode::BudgetExceeded
        );
        assert_eq!(
            validate_context_input(&format!("{}x", "é".repeat(24576)))
                .unwrap_err()
                .code,
            ErrorCode::BudgetExceeded
        );
    }
}
