//! MCP decisions belong to the existing broker authorization engine. Server hints never set policy.
//! Requests are bound to the private connection's workspace/user/policy and exact discovered schema.

use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolClassification {
    Unknown,
    ReadOnly,
    Mutating,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpOutcome {
    Ok,
    Error,
    Unknown,
    Cancelled,
}

pub(super) struct ToolPolicy {
    schema_hash: String,
    classification: ToolClassification,
}

/// Field order is canonical ascending ASCII, matching the TypeScript sorted-key JSON digest.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpToolCallRequest {
    pub arguments_digest: String,
    pub classification: ToolClassification,
    pub expires_at: u64,
    pub id: String,
    pub mode: Mode,
    pub namespaced_tool_id: String,
    pub policy_version: u64,
    pub run_id: String,
    pub schema_hash: String,
    pub server_id: String,
    pub session_id: String,
}

fn tool_id(value: &str) -> bool {
    let Some(value) = value.strip_prefix("mcp__") else {
        return false;
    };
    let Some((server, name)) = value.split_once("__") else {
        return false;
    };
    value.len() + 5 <= 64
        && (1..=24).contains(&server.len())
        && (server.as_bytes()[0].is_ascii_lowercase() || server.as_bytes()[0].is_ascii_digit())
        && server
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

impl McpToolCallRequest {
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.session_id)
            || !uuid(&self.run_id)
            || !uuid(&self.server_id)
            || !tool_id(&self.namespaced_tool_id)
            || !hex32(&self.schema_hash)
            || !hex32(&self.arguments_digest)
            || self.policy_version > MAX_SAFE_INTEGER
            || !(1..=MAX_SAFE_INTEGER).contains(&self.expires_at)
        {
            return Err(invalid(
                "invalid MCP call identity, schema, scope or bounds",
            ));
        }
        serde_json::to_vec(self).map_err(|_| invalid("could not encode MCP call"))
    }

    pub fn digest(&self) -> Result<String, RpcError> {
        Ok(format!("{:x}", Sha256::digest(self.canonical_bytes()?)))
    }
}

impl Authorization {
    pub(crate) fn mcp_context(&self) -> serde_json::Value {
        serde_json::json!({
            "workspaceId": self.authority.workspace_id, "sessionId": self.authority.session_id,
            "userId": self.authority.user_id, "mode": self.authority.mode,
            "policy": self.authority.policy, "policyVersion": self.authority.policy_version,
            "snapshotDigest": self.authority.snapshot_digest,
        })
    }

    /// Discovery updates only identity/schema. It never imports readOnlyHint into trusted policy.
    pub fn register_mcp_tool(
        &mut self,
        server: &str,
        tool: &str,
        schema: &str,
    ) -> Result<(), RpcError> {
        if !uuid(server) || !tool_id(tool) || !hex32(schema) {
            return Err(invalid("invalid MCP tool identity"));
        }
        let key = (server.to_owned(), tool.to_owned());
        if self
            .tools
            .get(&key)
            .is_some_and(|p| p.schema_hash == schema)
        {
            return Ok(());
        }
        if !self.tools.contains_key(&key) && self.tools.len() >= 2000 {
            return Err(RpcError::new(
                ErrorCode::BudgetExceeded,
                "MCP tool limit reached",
            ));
        }
        self.revoke_mcp_tool(&key);
        self.tools.insert(
            key,
            ToolPolicy {
                schema_hash: schema.to_owned(),
                classification: ToolClassification::Unknown,
            },
        );
        Ok(())
    }

    /// Only the trusted UI's explicit schema-bound classification reaches this private broker API.
    pub fn classify_mcp_tool(
        &mut self,
        server: &str,
        tool: &str,
        schema: &str,
        classification: ToolClassification,
    ) -> Result<(), RpcError> {
        let key = (server.to_owned(), tool.to_owned());
        let policy = self
            .tools
            .get(&key)
            .ok_or_else(|| denied("MCP tool has not been discovered"))?;
        if policy.schema_hash != schema {
            return Err(RpcError::new(
                ErrorCode::StaleBase,
                "MCP classification schema is stale",
            ));
        }
        if policy.classification != classification {
            self.revoke_mcp_tool(&key);
            self.tools
                .get_mut(&key)
                .expect("tool remains registered")
                .classification = classification;
        }
        Ok(())
    }

    fn revoke_mcp_tool(&mut self, key: &(String, String)) {
        for record in self.records.values_mut() {
            if record.tool_scope.as_ref() == Some(key)
                && matches!(record.state, ReceiptState::Approved(_))
            {
                record.state = ReceiptState::Denied;
            }
        }
    }

    pub fn remove_mcp_server(&mut self, server: &str) -> Result<(), RpcError> {
        if !uuid(server) {
            return Err(invalid("invalid MCP server id"));
        }
        let keys: Vec<_> = self
            .tools
            .keys()
            .filter(|(id, _)| id == server)
            .cloned()
            .collect();
        for key in keys {
            self.revoke_mcp_tool(&key);
            self.tools.remove(&key);
        }
        Ok(())
    }

    fn check_mcp(&self, request: &McpToolCallRequest, now_ms: u64) -> Result<String, RpcError> {
        let digest = request.digest()?;
        let a = &self.authority;
        if !a.workspace_trusted
            || request.session_id != a.session_id
            || request.mode != a.mode
            || request.policy_version != a.policy_version
            || now_ms == 0
            || now_ms >= request.expires_at
            || request.expires_at - now_ms > MAX_APPROVAL_TTL_MS
        {
            return Err(denied(
                "MCP call does not match trusted scope or approval window",
            ));
        }
        let key = (
            request.server_id.clone(),
            request.namespaced_tool_id.clone(),
        );
        let policy = self
            .tools
            .get(&key)
            .ok_or_else(|| denied("MCP tool is not currently registered"))?;
        if policy.schema_hash != request.schema_hash
            || policy.classification != request.classification
        {
            return Err(RpcError::new(
                ErrorCode::StaleBase,
                "MCP tool schema or classification changed",
            ));
        }
        if matches!(a.mode, Mode::Plan | Mode::Reviewer)
            && policy.classification != ToolClassification::ReadOnly
        {
            return Err(denied(
                "read-only mode refuses unknown or mutating MCP tools",
            ));
        }
        Ok(digest)
    }

    pub fn assess_mcp(&self, request: &McpToolCallRequest, now_ms: u64) -> Result<(), RpcError> {
        self.check_mcp(request, now_ms)?;
        if self.authority.policy == ExecutionPolicy::Auto
            && request.classification == ToolClassification::ReadOnly
        {
            Ok(())
        } else {
            Err(RpcError::new(
                ErrorCode::ApprovalRequired,
                "explicit MCP tool approval required",
            ))
        }
    }

    pub fn decide_mcp(
        &mut self,
        request: &McpToolCallRequest,
        shown_digest: &str,
        decision: UserDecision,
        now_ms: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.check_mcp(request, now_ms)?;
        self.decide_record(
            &request.id,
            digest,
            request.expires_at,
            shown_digest,
            decision,
            Some((
                request.server_id.clone(),
                request.namespaced_tool_id.clone(),
            )),
        )
    }

    pub fn consume_mcp(
        &mut self,
        request: &McpToolCallRequest,
        token: Option<&str>,
        now_ms: u64,
    ) -> Result<(), RpcError> {
        let digest = self.check_mcp(request, now_ms)?;
        if let Some(token) = token {
            return self.consume_record(&request.id, &digest, token);
        }
        self.assess_mcp(request, now_ms)?;
        if self.records.contains_key(&request.id) {
            return Err(RpcError::new(
                ErrorCode::Conflict,
                "MCP action already decided or dispatched",
            ));
        }
        if self.records.len() >= MAX_ACTIONS_PER_BROKER {
            return Err(RpcError::new(
                ErrorCode::BudgetExceeded,
                "broker decision limit reached",
            ));
        }
        self.records.insert(
            request.id.clone(),
            Record {
                digest,
                state: ReceiptState::Consumed,
                tool_scope: Some((
                    request.server_id.clone(),
                    request.namespaced_tool_id.clone(),
                )),
                outcome: None,
            },
        );
        Ok(())
    }

    /// A dispatched call can finish after expiry, disconnect, or schema change. Those must not
    /// suppress evidence, but an undispatched/mismatched request or a second outcome is rejected.
    pub fn finish_mcp(
        &mut self,
        request: &McpToolCallRequest,
        outcome: McpOutcome,
    ) -> Result<(), RpcError> {
        let digest = request.digest()?;
        let record = self
            .records
            .get_mut(&request.id)
            .ok_or_else(|| denied("MCP call was not dispatched"))?;
        if record.digest != digest
            || !matches!(record.state, ReceiptState::Consumed)
            || record.tool_scope.as_ref()
                != Some(&(
                    request.server_id.clone(),
                    request.namespaced_tool_id.clone(),
                ))
        {
            return Err(denied("MCP outcome does not match a dispatched call"));
        }
        if record.outcome.is_some() {
            return Err(RpcError::new(
                ErrorCode::Conflict,
                "MCP outcome already recorded",
            ));
        }
        record.outcome = Some(outcome);
        Ok(())
    }
}
