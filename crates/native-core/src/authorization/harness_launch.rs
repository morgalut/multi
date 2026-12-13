//! Experimental harness purpose, using the existing sole receipt owner. No RPC registration.
use super::mcp_launch::McpLaunchRequest;
use super::*;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessLaunchRequest {
    pub agent_id: String,
    pub task_id: String,
    pub model_id: String,
    pub provider_id: String,
    pub harness_version: String,
    pub schema_digest: String,
    pub base_commit: String,
    pub snapshot_digest: String,
    pub context_digest: String,
    pub executable_digest: String,
    pub profile_version: u64,
    pub timeout_ms: u64,
    pub max_output_bytes: u64,
    pub launch: McpLaunchRequest,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HarnessRelayLaunchRequest {
    pub address_space_bytes: u64,
    pub harness: HarnessLaunchRequest,
    pub relay_socket_path: String,
    pub synthetic_token_digest: String,
    pub turn_input_digest: String,
}
impl HarnessRelayLaunchRequest {
    pub fn digest(&self) -> Result<String, RpcError> {
        self.harness.digest()?;
        let path = std::path::Path::new(&self.relay_socket_path);
        if ![536_870_912, 1_073_741_824].contains(&self.address_space_bytes)
            || self.relay_socket_path.len() > 100
            || !path.is_absolute()
            || path.components().any(|c| {
                !matches!(
                    c,
                    std::path::Component::RootDir | std::path::Component::Normal(_)
                )
            })
            || self.relay_socket_path.contains('\\')
            || !hex32(&self.synthetic_token_digest)
            || !hex32(&self.turn_input_digest)
        {
            return Err(invalid("invalid harness relay scope"));
        }
        let bytes = serde_json::to_value(self)
            .and_then(|value| serde_json::to_vec(&value))
            .map_err(|_| invalid("invalid harness relay"))?;
        if bytes.len() > MAX_ACTION_BYTES {
            return Err(invalid("harness relay request exceeds budget"));
        }
        let mut digest = Sha256::new();
        digest.update(b"agentstudio-harness-relay-launch-v2\0");
        digest.update(bytes);
        Ok(format!("{:x}", digest.finalize()))
    }
}
impl HarnessLaunchRequest {
    pub fn digest(&self) -> Result<String, RpcError> {
        self.launch.digest()?;
        let expected_env = std::collections::BTreeMap::from([
            ("CODEX_EXEC_SERVER_URL".into(), "none".into()),
            ("CODEX_HOME".into(), "/tmp/home/.codex".into()),
        ]);
        if self.profile_version != 1
            || !uuid(&self.task_id)
            || !bounded_text(&self.agent_id, 1, 128)
            || !bounded_text(&self.model_id, 1, 256)
            || !bounded_text(&self.provider_id, 1, 128)
            || self.harness_version != "0.175.0"
            || !hex32(&self.schema_digest)
            || ![40, 64].contains(&self.base_commit.len())
            || !self.base_commit.bytes().all(lower_hex)
            || !hex32(&self.snapshot_digest)
            || !hex32(&self.context_digest)
            || !hex32(&self.executable_digest)
            || !(1..=60_000).contains(&self.timeout_ms)
            || !(1..=1_048_576).contains(&self.max_output_bytes)
            || self.launch.argv != ["/tools/harness", "app-server", "--listen", "stdio://"]
            || self.launch.env != expected_env
            || !self.launch.secret_env_names.is_empty()
            || self.launch.workspace_access != "snapshot_read_only"
            || self.launch.mounts.len() != 1
            || self.launch.mounts[0].sandbox_path != "/tools/harness"
        {
            return Err(invalid("invalid experimental harness launch profile"));
        }
        let bytes = serde_json::to_value(self)
            .and_then(|value| serde_json::to_vec(&value))
            .map_err(|_| invalid("invalid harness launch"))?;
        if bytes.len() > MAX_ACTION_BYTES {
            return Err(invalid("harness launch exceeds budget"));
        }
        let mut digest = Sha256::new();
        digest.update(b"agentstudio-harness-launch-v1\0");
        digest.update(bytes);
        Ok(format!("{:x}", digest.finalize()))
    }
}
impl Authorization {
    pub fn assess_harness_relay(
        &self,
        request: &HarnessRelayLaunchRequest,
        now: u64,
    ) -> Result<String, RpcError> {
        self.assess_harness_launch(&request.harness, now)?;
        request.digest()
    }
    pub fn decide_harness_relay(
        &mut self,
        request: &HarnessRelayLaunchRequest,
        shown: &str,
        decision: UserDecision,
        now: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.assess_harness_relay(request, now)?;
        let launch = &request.harness.launch;
        self.decide_record(
            &launch.id,
            digest,
            launch.expires_at,
            shown,
            decision,
            Some((launch.server_id.clone(), "@harness-relay-v2".into())),
        )
    }
    pub fn consume_harness_relay(
        &mut self,
        request: &HarnessRelayLaunchRequest,
        token: &str,
        now: u64,
    ) -> Result<(), RpcError> {
        let digest = self.assess_harness_relay(request, now)?;
        self.consume_record(&request.harness.launch.id, &digest, token)
    }
    pub fn assess_harness_launch(
        &self,
        request: &HarnessLaunchRequest,
        now: u64,
    ) -> Result<String, RpcError> {
        self.assess_launch(&request.launch, now)?;
        let digest = request.digest()?;
        if request.snapshot_digest != self.authority.snapshot_digest {
            return Err(denied("harness snapshot differs from broker authority"));
        }
        Ok(digest)
    }
    pub fn decide_harness_launch(
        &mut self,
        request: &HarnessLaunchRequest,
        shown: &str,
        decision: UserDecision,
        now: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.assess_harness_launch(request, now)?;
        self.decide_record(
            &request.launch.id,
            digest,
            request.launch.expires_at,
            shown,
            decision,
            Some((
                request.launch.server_id.clone(),
                "@harness-launch-v1".into(),
            )),
        )
    }
    pub fn consume_harness_launch(
        &mut self,
        request: &HarnessLaunchRequest,
        token: &str,
        now: u64,
    ) -> Result<(), RpcError> {
        let digest = self.assess_harness_launch(request, now)?;
        self.consume_record(&request.launch.id, &digest, token)
    }
}
