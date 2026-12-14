//! Explicit human-issued, finite scratch-test grants. No original-file or generic process authority.
use super::*;
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AutonomyGrant {
    pub id: String,
    pub session_id: String,
    pub workspace_id: String,
    pub mode: Mode,
    pub policy_version: u64,
    pub snapshot_digest: String,
    pub broker_nonce: String,
    pub model_id: String,
    pub scope: Vec<String>,
    pub argv: Vec<String>,
    pub max_attempts: u64,
    pub max_output_tokens: u64,
    pub max_context_bytes: u64,
    pub expires_at: u64,
}
pub(super) struct GrantRecord {
    grant: AutonomyGrant,
    remaining: u64,
    edits: u64,
    revoked: bool,
    actions: Vec<String>,
}
impl AutonomyGrant {
    pub fn digest(&self) -> Result<String, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.session_id)
            || !bounded_text(&self.workspace_id, 1, 256)
            || !hex32(&self.broker_nonce)
            || !hex32(&self.snapshot_digest)
            || !hex32(&self.model_id)
            || self.policy_version > MAX_SAFE_INTEGER
            || !(1..=3).contains(&self.max_attempts)
            || !(256..=4096).contains(&self.max_output_tokens)
            || !(1024..=32768).contains(&self.max_context_bytes)
            || self.expires_at > MAX_SAFE_INTEGER
            || self.scope.is_empty()
            || self.scope.len() > 8
            || self
                .scope
                .iter()
                .any(|p| crate::patch::validate_path(p).is_err())
            || self
                .scope
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.scope.len()
            || self.argv.is_empty()
            || self.argv.len() > 64
            || !self.argv[0].starts_with('/')
            || self.argv.iter().any(|v| !bounded_text(v, 0, 4096))
            || self.argv.iter().any(|v| {
                v.starts_with("--command")
                    || (v.starts_with('-') && !v.starts_with("--") && v[1..].contains('c'))
            })
        {
            return Err(invalid("invalid bounded autonomous scratch-test grant"));
        }
        let value = serde_json::to_value(self).map_err(|_| invalid("invalid autonomous grant"))?;
        let bytes = serde_json::to_vec(&value).map_err(|_| invalid("invalid autonomous grant"))?;
        if bytes.len() > 16 * 1024 {
            return Err(invalid("autonomous grant exceeds frame budget"));
        }
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }
}
impl Authorization {
    pub fn autonomy_nonce(&self) -> &str {
        &self.autonomy_nonce
    }
    pub fn autonomy_deadline(&self, id: &str) -> Result<u64, RpcError> {
        self.autonomy
            .get(id)
            .map(|g| g.grant.expires_at)
            .ok_or_else(|| denied("unknown autonomous grant"))
    }
    pub fn decide_autonomy(
        &mut self,
        g: &AutonomyGrant,
        shown: &str,
        decision: UserDecision,
        now: u64,
    ) -> Result<bool, RpcError> {
        let a = &self.authority;
        if !a.workspace_trusted
            || a.policy != ExecutionPolicy::Auto
            || !matches!(a.mode, Mode::Code | Mode::Orchestrator)
            || g.mode != a.mode
            || g.session_id != a.session_id
            || g.workspace_id != a.workspace_id
            || g.policy_version != a.policy_version
            || g.snapshot_digest != a.snapshot_digest
            || g.broker_nonce != self.autonomy_nonce
            || now == 0
            || g.expires_at <= now
            || g.expires_at - now > 600_000
            || g.digest()? != shown
        {
            return Err(denied(
                "autonomous grant does not match trusted scope, policy, expiry or displayed digest",
            ));
        }
        if self.autonomy.contains_key(&g.id) || self.autonomy.len() >= 64 {
            return Err(denied(
                "autonomous grant already decided or capacity exhausted",
            ));
        }
        let yes = decision == UserDecision::Approve;
        self.autonomy.insert(
            g.id.clone(),
            autonomy::GrantRecord {
                grant: g.clone(),
                remaining: g.max_attempts,
                edits: g.max_attempts,
                revoked: !yes,
                actions: Vec::new(),
            },
        );
        Ok(yes)
    }
    pub fn revoke_autonomy(&mut self, id: &str) -> Result<(), RpcError> {
        let r = self
            .autonomy
            .get_mut(id)
            .ok_or_else(|| denied("unknown autonomous grant"))?;
        r.revoked = true;
        for action in &r.actions {
            if let Some(record) = self.records.get_mut(action) {
                record.state = ReceiptState::Denied;
            }
        }
        Ok(())
    }
    pub fn check_autonomy(&self, id: &str, now: u64) -> Result<(), RpcError> {
        let r = self
            .autonomy
            .get(id)
            .ok_or_else(|| denied("autonomous grant missing"))?;
        if self.authority.policy != ExecutionPolicy::Auto
            || r.revoked
            || now == 0
            || now >= r.grant.expires_at
        {
            return Err(denied("autonomous grant revoked or expired"));
        }
        Ok(())
    }
    pub fn reserve_autonomy_edit(
        &mut self,
        id: &str,
        scope: &[String],
        model: &str,
        tokens: u64,
        context: u64,
        now: u64,
    ) -> Result<(), RpcError> {
        self.check_autonomy(id, now)?;
        let r = self
            .autonomy
            .get_mut(id)
            .ok_or_else(|| denied("autonomous grant missing"))?;
        let g = &r.grant;
        if self.authority.policy != ExecutionPolicy::Auto
            || r.revoked
            || r.edits == 0
            || now >= g.expires_at
            || scope.len() != g.scope.len()
            || scope.iter().any(|p| !g.scope.contains(p))
            || model != g.model_id
            || tokens > g.max_output_tokens
            || context > g.max_context_bytes
        {
            return Err(denied(
                "autonomous edit exceeds approved scope, model, expiry or allowance",
            ));
        }
        r.edits -= 1;
        Ok(())
    }
    pub fn can_continue_autonomy(
        &self,
        r: &ActionRequest,
        previous: Option<&str>,
        now: u64,
    ) -> bool {
        let Some(previous) = previous else {
            return false;
        };
        self.check_autonomy(&r.task_id, now).is_ok()
            && self.autonomy.get(&r.task_id).is_some_and(|g| {
                g.actions.iter().any(|id| id == &r.id)
                    && g.actions.iter().any(|id| id == previous)
                    && r.id != previous
            })
            && self
                .records
                .get(previous)
                .is_some_and(|p| matches!(p.state, ReceiptState::Consumed))
    }
    /// Derive a normal one-shot receipt from an already approved scoped grant; never a human decision.
    pub fn authorize_autonomy(
        &mut self,
        id: &str,
        r: &ActionRequest,
        patch_id: &str,
        paths: &[String],
        now: u64,
    ) -> Result<ApprovalReceipt, RpcError> {
        let digest = self.check(r, now)?;
        let record = self
            .autonomy
            .get_mut(id)
            .ok_or_else(|| denied("autonomous grant missing"))?;
        let g = &record.grant;
        if self.authority.policy != ExecutionPolicy::Auto
            || record.revoked
            || record.remaining == 0
            || now >= g.expires_at
            || r.timeout_ms > g.expires_at - now
            || r.expires_at > g.expires_at
            || r.task_id != g.id
            || patch_id != g.id
            || r.model_id != g.model_id
            || r.argv != g.argv
            || r.cwd != "."
            || r.timeout_ms > 30_000
            || r.max_output_bytes > 8192
            || paths.is_empty()
            || paths.iter().any(|p| !g.scope.contains(p))
            || !r.agent_id.starts_with("patch-test:")
            || self.records.contains_key(&r.id)
        {
            return Err(denied(
                "command, revision scope, identity or allowance is outside autonomous grant",
            ));
        }
        // Conservatively consume before creating the one-shot receipt, including RNG/dispatch failures.
        record.remaining -= 1;
        record.actions.push(r.id.clone());
        self.decide_record(
            &r.id,
            digest.clone(),
            r.expires_at,
            &digest,
            UserDecision::Approve,
            None,
        )?
        .ok_or_else(|| denied("autonomous receipt unavailable"))
    }
}
