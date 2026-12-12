//! Private MCP policy/receipt endpoint. This module never launches servers or performs network I/O.
//! Dispatch adapters may act only after the journaled `mcp.dispatch` response succeeds.
use super::*;
use crate::authorization::mcp::{McpOutcome, McpToolCallRequest, ToolClassification};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ToolIdentity {
    server_id: String,
    namespaced_tool_id: String,
    schema_hash: String,
}

pub(super) fn dispatch(state: &Arc<State>, method: &str, params: Value) -> Result<Value, RpcError> {
    let mut owner = state.auth.lock().map_err(internal)?;
    let auth = owner.as_mut().ok_or_else(|| state.initialization_error())?;
    let mut evidence = json!({"event": method, "authority": auth.mcp_context()});
    let result = match method {
        "mcp.tool.register" => {
            let p: ToolIdentity = parse_params(params)?;
            auth.register_mcp_tool(&p.server_id, &p.namespaced_tool_id, &p.schema_hash)?;
            evidence["serverId"] = json!(p.server_id);
            evidence["namespacedToolId"] = json!(p.namespaced_tool_id);
            evidence["schemaHash"] = json!(p.schema_hash);
            json!({"recorded": true})
        }
        "mcp.tool.classify" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                server_id: String,
                namespaced_tool_id: String,
                schema_hash: String,
                classification: ToolClassification,
            }
            let p: P = parse_params(params)?;
            auth.classify_mcp_tool(
                &p.server_id,
                &p.namespaced_tool_id,
                &p.schema_hash,
                p.classification,
            )?;
            evidence["serverId"] = json!(p.server_id);
            evidence["namespacedToolId"] = json!(p.namespaced_tool_id);
            evidence["schemaHash"] = json!(p.schema_hash);
            evidence["classification"] = json!(p.classification);
            json!({"recorded": true})
        }
        "mcp.server.remove" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                server_id: String,
            }
            let p: P = parse_params(params)?;
            auth.remove_mcp_server(&p.server_id)?;
            evidence["serverId"] = json!(p.server_id);
            json!({"recorded": true})
        }
        "mcp.assess" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: McpToolCallRequest,
            }
            let p: P = parse_params(params)?;
            let digest = p.request.digest()?;
            let (decision, reason) = match auth.assess_mcp(&p.request, now_ms()) {
                Ok(()) => (
                    "allow",
                    "current user-classified read-only tool allowed by automatic policy".to_owned(),
                ),
                Err(e) if e.code == ErrorCode::ApprovalRequired => ("approval_required", e.message),
                Err(e) if e.code == ErrorCode::PolicyDenied => ("deny", e.message),
                Err(e) => return Err(e),
            };
            evidence["request"] = json!(p.request);
            evidence["requestDigest"] = json!(digest);
            evidence["decision"] = json!(decision);
            json!({"requestDigest": digest, "decision": decision, "reason": reason})
        }
        "mcp.decide" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct P {
                request: McpToolCallRequest,
                shown_digest: String,
                decision: UserDecision,
            }
            let p: P = parse_params(params)?;
            let receipt = auth.decide_mcp(&p.request, &p.shown_digest, p.decision, now_ms())?;
            evidence["requestDigest"] = json!(p.request.digest()?);
            evidence["request"] = json!(p.request);
            evidence["decision"] = json!(p.decision);
            json!({"receipt": receipt})
        }
        "mcp.dispatch" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: McpToolCallRequest,
                token: Option<String>,
            }
            let p: P = parse_params(params)?;
            auth.consume_mcp(&p.request, p.token.as_deref(), now_ms())?;
            evidence["requestDigest"] = json!(p.request.digest()?);
            evidence["request"] = json!(p.request);
            json!({"authorized": true})
        }
        "mcp.outcome" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct P {
                request: McpToolCallRequest,
                outcome: McpOutcome,
            }
            let p: P = parse_params(params)?;
            auth.finish_mcp(&p.request, p.outcome)?;
            evidence["requestDigest"] = json!(p.request.digest()?);
            evidence["request"] = json!(p.request);
            evidence["outcome"] = json!(p.outcome);
            json!({"recorded": true})
        }
        _ => {
            return Err(RpcError::new(
                ErrorCode::InvalidMessage,
                "unknown MCP broker method",
            ));
        }
    };
    // Fail closed: neither a receipt nor dispatch permission leaves the broker until durable append
    // succeeds. Tokens, arguments and result bodies never enter journal rows.
    state
        .journal
        .lock()
        .map_err(internal)?
        .as_mut()
        .ok_or_else(unsupported_journal)?
        .append(evidence)?;
    Ok(result)
}
