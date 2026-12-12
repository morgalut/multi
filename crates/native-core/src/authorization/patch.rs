//! Patch approval uses the existing private receipt engine. No model-facing approval port exists.
use super::*;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchActionRequest {
    pub id: String,
    pub session_id: String,
    pub workspace_id: String,
    pub task_id: String,
    pub agent_id: String,
    pub model_id: String,
    pub mode: Mode,
    pub policy_version: u64,
    pub revision_id: String,
    pub patch_digest: String,
    pub base_manifest_hash: String,
    pub review_digest: String,
    pub editor_digest: String,
    pub kind: String,
    pub transaction_id: Option<String>,
    pub observed_state_digest: String,
    pub expires_at: u64,
}
impl PatchActionRequest {
    pub fn digest(&self) -> Result<String, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.session_id)
            || !uuid(&self.task_id)
            || !uuid(&self.revision_id)
            || self.transaction_id.as_ref().is_some_and(|s| !uuid(s))
            || !bounded_text(&self.workspace_id, 1, 256)
            || !bounded_text(&self.agent_id, 1, 128)
            || !bounded_text(&self.model_id, 1, 256)
            || [
                &self.patch_digest,
                &self.base_manifest_hash,
                &self.review_digest,
                &self.editor_digest,
                &self.observed_state_digest,
            ]
            .iter()
            .any(|s| !hex32(s))
            || !["apply", "rollback", "finalize"].contains(&self.kind.as_str())
            || self.policy_version > MAX_SAFE_INTEGER
        {
            return Err(invalid("invalid patch approval request"));
        }
        let value = serde_json::to_value(self).map_err(|_| invalid("invalid patch request"))?;
        Ok(format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&value).map_err(|_| invalid("invalid patch request"))?
            )
        ))
    }
}
impl Authorization {
    pub fn assess_patch(&self, r: &PatchActionRequest, now: u64) -> Result<String, RpcError> {
        let digest = r.digest()?;
        let a = &self.authority;
        if !a.workspace_trusted
            || !matches!(a.mode, Mode::Code | Mode::Orchestrator)
            || a.workspace_id != r.workspace_id
            || a.session_id != r.session_id
            || a.mode != r.mode
            || a.policy_version != r.policy_version
            || now == 0
            || r.expires_at <= now
            || r.expires_at - now > MAX_APPROVAL_TTL_MS
            || r.kind == "apply" && r.base_manifest_hash != a.snapshot_digest
        {
            return Err(denied("patch authority, base or expiry mismatch"));
        }
        Ok(digest)
    }
    pub fn decide_patch(
        &mut self,
        r: &PatchActionRequest,
        shown: &str,
        decision: UserDecision,
        now: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.assess_patch(r, now)?;
        self.decide_record(&r.id, digest, r.expires_at, shown, decision, None)
    }
    pub fn consume_patch(
        &mut self,
        r: &PatchActionRequest,
        token: &str,
        now: u64,
    ) -> Result<(), RpcError> {
        let digest = self.assess_patch(r, now)?;
        self.consume_record(&r.id, &digest, token)
    }
    pub(crate) fn require_patch_writer(&self) -> Result<(), RpcError> {
        if !self.authority.workspace_trusted
            || !matches!(self.authority.mode, Mode::Code | Mode::Orchestrator)
        {
            return Err(denied(
                "patch changes require trusted CODE or ORCHESTRATOR mode",
            ));
        }
        Ok(())
    }
    pub(crate) fn patch_context(&self) -> serde_json::Value {
        self.mcp_context()
    }
}
