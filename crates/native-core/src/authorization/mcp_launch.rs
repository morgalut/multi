//! Local MCP launch uses the existing receipt engine and the broker's immutable bootstrap scope.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpMount {
    pub host_path: String,
    pub sandbox_path: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpLaunchRequest {
    pub argv: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub expires_at: u64,
    pub id: String,
    pub mode: Mode,
    pub mounts: Vec<McpMount>,
    pub network: NetworkScope,
    pub policy_version: u64,
    pub secret_env_names: Vec<String>,
    pub server_id: String,
    pub session_id: String,
    pub workspace_access: String,
    pub workspace_id: String,
}
fn env_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .enumerate()
            .all(|(i, b)| b == b'_' || b.is_ascii_uppercase() || (i > 0 && b.is_ascii_digit()))
        && ![
            "HOME",
            "PATH",
            "PWD",
            "ENV",
            "BASH_ENV",
            "NODE_OPTIONS",
            "NODE_PATH",
            "PYTHONPATH",
            "PYTHONHOME",
        ]
        .contains(&s)
        && !s.starts_with("LD_")
        && !s.starts_with("DYLD_")
}
fn path(s: &str) -> bool {
    s.starts_with('/')
        && bounded_text(s, 2, 1024)
        && !s.contains('\\')
        && s.split('/').skip(1).all(|p| !matches!(p, "" | "." | ".."))
}
impl McpLaunchRequest {
    pub fn digest(&self) -> Result<String, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.session_id)
            || !uuid(&self.server_id)
            || !bounded_text(&self.workspace_id, 1, 256)
            || self.policy_version > MAX_SAFE_INTEGER
            || !(1..=MAX_SAFE_INTEGER).contains(&self.expires_at)
            || !["none", "snapshot_read_only"].contains(&self.workspace_access.as_str())
            || self.argv.is_empty()
            || self.argv.len() > 64
            || !path(&self.argv[0])
            || self.argv.iter().any(|s| !bounded_text(s, 0, 4096))
            || self.env.len() > 32
            || self.secret_env_names.len() > 32
            || self.mounts.len() > 16
            || self.env.iter().any(|(k, v)| {
                !env_name(k) || !bounded_text(v, 0, 4096) || self.secret_env_names.contains(k)
            })
            || self.secret_env_names.iter().any(|k| !env_name(k))
            || self.secret_env_names.iter().collect::<BTreeSet<_>>().len()
                != self.secret_env_names.len()
        {
            return Err(invalid("invalid MCP launch scope, environment or bounds"));
        }
        let mut targets = BTreeSet::new();
        for m in &self.mounts {
            if !path(&m.host_path)
                || !path(&m.sandbox_path)
                || !m.sandbox_path.starts_with("/tools/")
                || !targets.insert(&m.sandbox_path)
            {
                return Err(invalid(
                    "MCP mounts require unique normalized paths below /tools",
                ));
            }
        }
        let bytes = serde_json::to_vec(self).map_err(|_| invalid("invalid MCP launch"))?;
        if bytes.len() > MAX_ACTION_BYTES {
            return Err(invalid("MCP launch exceeds budget"));
        }
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }
}
impl Authorization {
    pub fn assess_launch(&self, r: &McpLaunchRequest, now: u64) -> Result<String, RpcError> {
        let digest = r.digest()?;
        let a = &self.authority;
        if !a.workspace_trusted
            || r.workspace_id != a.workspace_id
            || r.session_id != a.session_id
            || r.mode != a.mode
            || r.policy_version != a.policy_version
            || now == 0
            || now >= r.expires_at
            || r.expires_at - now > MAX_APPROVAL_TTL_MS
        {
            return Err(denied("MCP launch authority or expiry mismatch"));
        }
        Ok(digest)
    }
    pub fn decide_launch(
        &mut self,
        r: &McpLaunchRequest,
        shown: &str,
        decision: UserDecision,
        now: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.assess_launch(r, now)?;
        self.decide_record(
            &r.id,
            digest,
            r.expires_at,
            shown,
            decision,
            Some((r.server_id.clone(), "@launch".into())),
        )
    }
    pub fn consume_launch(
        &mut self,
        r: &McpLaunchRequest,
        token: &str,
        now: u64,
    ) -> Result<(), RpcError> {
        let digest = self.assess_launch(r, now)?;
        self.consume_record(&r.id, &digest, token)
    }
}
