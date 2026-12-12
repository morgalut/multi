//! Private bounded relay; all starts consume the existing engine's exact launch receipt.
use super::*;
use crate::authorization::mcp_launch::McpLaunchRequest;
use crate::sandbox::mcp::Relay;
use std::collections::BTreeMap;

pub(super) struct LocalServer {
    pub relay: Arc<Relay>,
    pub thread: Option<JoinHandle<()>>,
    pub purpose: ChannelPurpose,
    pub context_id: Option<String>,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ChannelPurpose {
    Mcp,
    Harness,
}

pub(super) fn guard_worker_job<T>(
    job: impl FnOnce() -> T + std::panic::UnwindSafe,
) -> Result<T, &'static str> {
    std::panic::catch_unwind(job).map_err(|_| "isolated process worker panicked")
}

fn stop_server(
    mut server: LocalServer,
    cleanup: impl FnOnce(Option<String>) -> Result<(), RpcError>,
) -> Result<(), RpcError> {
    server.relay.cancel.store(true, Ordering::Release);
    let joined = server
        .thread
        .take()
        .is_some_and(|thread| thread.join().is_ok());
    let confirmed = match server.relay.complete.lock() {
        Ok(complete)
            if joined
                && complete.as_ref().is_some_and(|result| {
                    result.as_ref().is_ok_and(|run| {
                        run.termination == RunTermination::Cancelled
                            || (run.termination == RunTermination::Exited
                                && run.exit_code == Some(0))
                    })
                }) =>
        {
            Ok(())
        }
        _ => Err(RpcError::new(
            ErrorCode::UnknownOutcome,
            "local process worker completion or evidence was not confirmed",
        )),
    };
    let cleaned = cleanup(server.context_id);
    if cleaned.is_err() {
        return Err(RpcError::new(
            ErrorCode::UnknownOutcome,
            "local process context cleanup was not confirmed",
        ));
    }
    cleaned?;
    confirmed
}
pub(super) fn launch_finished_evidence(
    purpose: ChannelPurpose,
    action: &str,
    digest: &str,
    result: &Result<RunResult, String>,
    failure: Option<crate::sandbox::harness::HarnessFailureKind>,
) -> Value {
    let termination = match result.as_ref().map(|run| run.termination) {
        Ok(RunTermination::Exited) => "exited",
        Ok(RunTermination::Cancelled) => "cancelled",
        Ok(RunTermination::TimedOut) => "timed_out",
        Ok(RunTermination::OutputLimit) => "output_limit",
        Err(_) => "unknown",
    };
    let succeeded = failure.is_none()
        && result
            .as_ref()
            .is_ok_and(|run| run.termination == RunTermination::Exited && run.exit_code == Some(0));
    let exit_code = result.as_ref().ok().and_then(|run| run.exit_code);
    let event = match purpose {
        ChannelPurpose::Mcp => "mcp.launch.finished",
        ChannelPurpose::Harness => "harness.launch.finished",
    };
    json!({"event":event,"actionId":action,"requestDigest":digest,"succeeded":succeeded,"termination":termination,"exitCode":exit_code,"failureKind":failure})
}

pub(super) fn append(state: &State, value: Value) -> Result<(), RpcError> {
    state
        .journal
        .lock()
        .map_err(internal)?
        .as_mut()
        .ok_or_else(unsupported_journal)?
        .append(value)
}
pub(super) fn dispatch(state: &Arc<State>, method: &str, params: Value) -> Result<Value, RpcError> {
    dispatch_purpose(state, method, params, ChannelPurpose::Mcp)
}
pub(super) fn dispatch_purpose(
    state: &Arc<State>,
    method: &str,
    params: Value,
    purpose: ChannelPurpose,
) -> Result<Value, RpcError> {
    match method {
        "mcp.launch.assess" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: McpLaunchRequest,
            }
            let p: P = parse_params(params)?;
            if !state.strict {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "verified MCP isolation unavailable",
                ));
            }
            let digest = state
                .auth
                .lock()
                .map_err(internal)?
                .as_ref()
                .ok_or_else(|| state.initialization_error())?
                .assess_launch(&p.request, now_ms())?;
            Ok(json!({"requestDigest":digest}))
        }
        "mcp.launch.decide" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: McpLaunchRequest,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            let mut owner = state.auth.lock().map_err(internal)?;
            let auth = owner.as_mut().ok_or_else(|| state.initialization_error())?;
            let receipt = auth.decide_launch(&p.request, &p.shown_digest, p.decision, now_ms())?;
            append(
                state,
                json!({"event":method,"authority":auth.mcp_context(),"actionId":p.request.id,"requestDigest":p.request.digest()?,"decision":p.decision}),
            )?;
            Ok(json!({"receipt":receipt}))
        }
        "mcp.launch.start" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: McpLaunchRequest,
                token: String,
                secret_env: BTreeMap<String, String>,
            }
            let p: P = parse_params(params)?;
            if !state.strict {
                return Err(RpcError::new(
                    ErrorCode::UnsupportedIsolation,
                    "verified MCP isolation unavailable",
                ));
            }
            let snapshot = state
                .snapshot
                .clone()
                .ok_or_else(|| state.initialization_error())?;
            snapshot
                .verify_original_unchanged()
                .map_err(workspace_rpc)?;
            let mut servers = state.local_servers.lock().map_err(internal)?;
            if servers.len() >= 8 {
                return Err(RpcError::new(
                    ErrorCode::BudgetExceeded,
                    "MCP local-server limit reached",
                ));
            }
            let mut owner = state.auth.lock().map_err(internal)?;
            let auth = owner.as_mut().ok_or_else(|| state.initialization_error())?;
            auth.consume_launch(&p.request, &p.token, now_ms())?;
            let id = p.request.id.clone();
            let request_digest = p.request.digest()?;
            append(
                state,
                json!({"event":"mcp.launch.dispatched","authority":auth.mcp_context(),"actionId":id,"requestDigest":request_digest}),
            )?;
            let relay = Arc::new(Relay::default());
            let worker_relay = relay.clone();
            let shared = state.clone();
            let action = id.clone();
            let thread = std::thread::spawn(move || {
                let result = guard_worker_job(|| {
                    shared
                        .sandbox
                        .run_mcp(
                            snapshot.root(),
                            snapshot.original_root(),
                            &p.request,
                            p.secret_env,
                            worker_relay.clone(),
                        )
                        .map_err(|_| "isolated MCP server failed".to_owned())
                })
                .unwrap_or_else(|fixed| Err(fixed.to_owned()));
                let result = if snapshot.verify_original_unchanged().is_ok() {
                    result
                } else {
                    Err("original workspace changed".into())
                };
                let logged = append(
                    &shared,
                    launch_finished_evidence(
                        ChannelPurpose::Mcp,
                        &action,
                        &request_digest,
                        &result,
                        None,
                    ),
                );
                let result = if logged.is_ok() {
                    result
                } else {
                    Err("MCP evidence could not be persisted".into())
                };
                if let Ok(mut complete) = worker_relay.complete.lock() {
                    *complete = Some(result);
                }
            });
            servers.insert(
                id.clone(),
                LocalServer {
                    relay,
                    thread: Some(thread),
                    purpose: ChannelPurpose::Mcp,
                    context_id: None,
                },
            );
            Ok(json!({"channelId":id}))
        }
        "mcp.stdio.write" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                channel_id: String,
                hex: String,
            }
            let p: P = parse_params(params)?;
            if p.hex.len() > 32768
                || !p.hex.len().is_multiple_of(2)
                || !p
                    .hex
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(RpcError::new(
                    ErrorCode::InvalidMessage,
                    "invalid MCP relay bytes",
                ));
            }
            let servers = state.local_servers.lock().map_err(internal)?;
            let server = servers
                .get(&p.channel_id)
                .filter(|server| server.purpose == purpose)
                .ok_or_else(|| RpcError::new(ErrorCode::NotFound, "MCP channel unavailable"))?;
            if server.relay.complete.lock().map_err(internal)?.is_some() {
                return Err(RpcError::new(ErrorCode::Cancelled, "MCP channel ended"));
            }
            let mut input = server.relay.input.lock().map_err(internal)?;
            if input.len() + p.hex.len() / 2 > 32768 {
                return Err(RpcError::new(
                    ErrorCode::BudgetExceeded,
                    "MCP relay input exceeded",
                ));
            }
            for i in (0..p.hex.len()).step_by(2) {
                input.push_back(
                    u8::from_str_radix(&p.hex[i..i + 2], 16)
                        .map_err(|_| RpcError::new(ErrorCode::InvalidMessage, "invalid hex"))?,
                );
            }
            Ok(json!({"written":true}))
        }
        "mcp.stdio.poll" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                channel_id: String,
            }
            let p: P = parse_params(params)?;
            let servers = state.local_servers.lock().map_err(internal)?;
            let server = servers
                .get(&p.channel_id)
                .filter(|server| server.purpose == purpose)
                .ok_or_else(|| RpcError::new(ErrorCode::NotFound, "MCP channel unavailable"))?;
            let mut output = server.relay.output.lock().map_err(internal)?;
            let count = output.len().min(16384);
            let bytes: Vec<_> = output.drain(..count).collect();
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            let complete = server.relay.complete.lock().map_err(internal)?;
            let code = complete
                .as_ref()
                .and_then(|r| r.as_ref().ok())
                .and_then(|r| r.exit_code);
            let mut result = json!({"hex":hex,"done":complete.is_some()&&output.is_empty(),"code":code,"stderrTail":""});
            if purpose == ChannelPurpose::Harness
                && let Some(kind) = *server.relay.failure_kind.lock().map_err(internal)?
            {
                result["failureKind"] = json!(kind);
            }
            Ok(result)
        }
        "mcp.stdio.close" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                channel_id: String,
            }
            let p: P = parse_params(params)?;
            let mut servers = state.local_servers.lock().map_err(internal)?;
            if servers
                .get(&p.channel_id)
                .is_some_and(|server| server.purpose != purpose)
            {
                return Err(RpcError::new(
                    ErrorCode::NotFound,
                    "channel purpose mismatch",
                ));
            }
            let server = servers.remove(&p.channel_id);
            drop(servers);
            if let Some(server) = server {
                stop_server(server, |context| {
                    if let Some(context) = context {
                        state
                            .harness_contexts
                            .lock()
                            .map_err(internal)?
                            .remove(&context);
                    }
                    Ok(())
                })?;
            }
            Ok(json!({"closed":true}))
        }
        _ => Err(RpcError::new(
            ErrorCode::InvalidMessage,
            "unknown MCP launch/relay method",
        )),
    }
}

pub(super) fn close_all(state: &State) {
    if let Ok(mut servers) = state.local_servers.lock() {
        for server in servers.values() {
            server.relay.cancel.store(true, Ordering::Release);
        }
        for (_, mut server) in servers.drain() {
            if let Some(thread) = server.thread.take() {
                let _ = thread.join();
            }
        }
    }
    if let Ok(mut contexts) = state.harness_contexts.lock() {
        contexts.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn process_worker_panic_records_one_fixed_unknown_terminal_and_strict_cleanup() {
        for purpose in [ChannelPurpose::Mcp, ChannelPurpose::Harness] {
            let relay = Arc::new(Relay::default());
            let worker = relay.clone();
            let terminals = Arc::new(Mutex::new(Vec::new()));
            let recorded = terminals.clone();
            let thread = std::thread::spawn(move || {
                let result = guard_worker_job(|| -> Result<RunResult, String> {
                    panic!("private panic fixture payload");
                })
                .unwrap_or_else(|fixed| Err(fixed.to_owned()));
                recorded.lock().unwrap().push(launch_finished_evidence(
                    purpose, "action", "digest", &result, None,
                ));
                *worker.complete.lock().unwrap() = Some(result);
            });
            let server = LocalServer {
                relay,
                thread: Some(thread),
                purpose,
                context_id: None,
            };
            let cleaned = AtomicBool::new(false);
            let close = stop_server(server, |_| {
                cleaned.store(true, Ordering::Release);
                Ok(())
            });
            assert_eq!(close.unwrap_err().code, ErrorCode::UnknownOutcome);
            assert!(cleaned.load(Ordering::Acquire));
            let terminal = terminals.lock().unwrap();
            assert_eq!(terminal.len(), 1);
            assert_eq!(terminal[0]["termination"], "unknown");
            assert_eq!(terminal[0]["succeeded"], false);
            assert!(!terminal[0].to_string().contains("private"));
        }
    }
    #[test]
    fn mcp_process_cleanup_rejects_panic_missing_and_nonzero_completion() {
        for mode in ["panic", "missing", "nonzero"] {
            let relay = Arc::new(Relay::default());
            let worker = relay.clone();
            let thread = std::thread::spawn(move || {
                if mode == "panic" {
                    panic!("authored local worker fixture");
                }
                if mode == "nonzero" {
                    *worker.complete.lock().unwrap() = Some(Ok(RunResult {
                        termination: RunTermination::Exited,
                        exit_code: Some(1),
                        signal: None,
                        stdout: vec![],
                        stderr: vec![],
                    }));
                }
            });
            let server = LocalServer {
                relay,
                thread: Some(thread),
                purpose: ChannelPurpose::Mcp,
                context_id: Some("owned".into()),
            };
            let cleaned = AtomicBool::new(false);
            let result = stop_server(server, |context| {
                assert_eq!(context.as_deref(), Some("owned"));
                cleaned.store(true, Ordering::Release);
                Ok(())
            });
            assert!(cleaned.load(Ordering::Acquire));
            assert_eq!(result.unwrap_err().code, ErrorCode::UnknownOutcome);
        }
    }
    #[test]
    fn mcp_process_cleanup_accepts_expected_cancel_and_clean_exit() {
        for (termination, code) in [
            (RunTermination::Cancelled, None),
            (RunTermination::Exited, Some(0)),
        ] {
            let relay = Arc::new(Relay::default());
            let worker = relay.clone();
            let thread = std::thread::spawn(move || {
                *worker.complete.lock().unwrap() = Some(Ok(RunResult {
                    termination,
                    exit_code: code,
                    signal: None,
                    stdout: vec![],
                    stderr: vec![],
                }));
            });
            let server = LocalServer {
                relay,
                thread: Some(thread),
                purpose: ChannelPurpose::Mcp,
                context_id: None,
            };
            assert!(stop_server(server, |_| Ok(())).is_ok());
        }
    }
    #[test]
    fn mcp_evidence_cancelled_and_nonzero_are_not_success() {
        for (termination, code) in [
            (RunTermination::Cancelled, None),
            (RunTermination::Exited, Some(1)),
        ] {
            let result = Ok(RunResult {
                termination,
                exit_code: code,
                signal: None,
                stdout: vec![],
                stderr: b"private fixture".to_vec(),
            });
            let event =
                launch_finished_evidence(ChannelPurpose::Mcp, "action", "digest", &result, None);
            assert_eq!(event["event"], "mcp.launch.finished");
            assert_eq!(event["succeeded"], false);
            assert!(!event.to_string().contains("private"));
        }
    }
    #[test]
    fn harness_evidence_worker_error_cleans_context_but_never_confirms_success() {
        let relay = Arc::new(Relay::default());
        let worker = relay.clone();
        let thread = std::thread::spawn(move || {
            *worker.complete.lock().unwrap() = Some(Err("evidence could not be persisted".into()));
        });
        let server = LocalServer {
            relay: relay.clone(),
            thread: Some(thread),
            purpose: ChannelPurpose::Harness,
            context_id: Some("owned-context".into()),
        };
        let cleaned = AtomicBool::new(false);
        let result = stop_server(server, |context| {
            assert_eq!(context.as_deref(), Some("owned-context"));
            cleaned.store(true, Ordering::Release);
            Ok(())
        });
        assert!(cleaned.load(Ordering::Acquire));
        assert!(relay.cancel.load(Ordering::Acquire));
        assert_eq!(result.unwrap_err().code, ErrorCode::UnknownOutcome);
    }
    #[test]
    fn harness_evidence_worker_panic_cleans_context_but_is_unknown() {
        let relay = Arc::new(Relay::default());
        let thread = std::thread::spawn(|| panic!("authored worker fixture failure"));
        let server = LocalServer {
            relay,
            thread: Some(thread),
            purpose: ChannelPurpose::Harness,
            context_id: Some("owned-context".into()),
        };
        let cleaned = AtomicBool::new(false);
        let result = stop_server(server, |_| {
            cleaned.store(true, Ordering::Release);
            Ok(())
        });
        assert!(cleaned.load(Ordering::Acquire));
        assert_eq!(result.unwrap_err().code, ErrorCode::UnknownOutcome);
    }
    #[test]
    fn harness_evidence_expected_cancel_cleanup_still_succeeds() {
        let relay = Arc::new(Relay::default());
        let worker = relay.clone();
        let thread = std::thread::spawn(move || {
            *worker.complete.lock().unwrap() = Some(Ok(RunResult {
                termination: RunTermination::Cancelled,
                exit_code: None,
                signal: None,
                stdout: vec![],
                stderr: vec![],
            }));
        });
        let server = LocalServer {
            relay,
            thread: Some(thread),
            purpose: ChannelPurpose::Harness,
            context_id: None,
        };
        assert!(stop_server(server, |_| Ok(())).is_ok());
    }

    #[test]
    fn harness_evidence_missing_or_nonzero_completion_is_never_confirmed() {
        for completion in [
            None,
            Some(Ok(RunResult {
                termination: RunTermination::Exited,
                exit_code: Some(1),
                signal: None,
                stdout: vec![],
                stderr: vec![],
            })),
        ] {
            let relay = Arc::new(Relay::default());
            let worker = relay.clone();
            let thread = std::thread::spawn(move || {
                *worker.complete.lock().unwrap() = completion;
            });
            let server = LocalServer {
                relay,
                thread: Some(thread),
                purpose: ChannelPurpose::Harness,
                context_id: None,
            };
            assert_eq!(
                stop_server(server, |_| Ok(())).unwrap_err().code,
                ErrorCode::UnknownOutcome
            );
        }
    }
    #[test]
    fn mcp_evidence_worker_failure_is_unknown_after_cleanup() {
        let relay = Arc::new(Relay::default());
        let worker = relay.clone();
        let thread = std::thread::spawn(move || {
            *worker.complete.lock().unwrap() = Some(Err("legacy MCP worker failure".into()));
        });
        let server = LocalServer {
            relay,
            thread: Some(thread),
            purpose: ChannelPurpose::Mcp,
            context_id: None,
        };
        assert_eq!(
            stop_server(server, |_| Ok(())).unwrap_err().code,
            ErrorCode::UnknownOutcome
        );
    }
}
