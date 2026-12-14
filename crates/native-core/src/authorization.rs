//! Version 2 command authorization. Only the private trusted broker peer can record user decisions.

use std::{collections::HashMap, fmt};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::protocol::{ErrorCode, RpcError};

pub mod autonomy;
pub mod harness_launch;
pub mod mcp;
pub mod mcp_launch;
pub mod patch;

pub const SAFETY_PROTOCOL_VERSION: u64 = 2;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_ACTION_BYTES: usize = 32 * 1024;
const MAX_APPROVAL_TTL_MS: u64 = 5 * 60 * 1000;
const MAX_ACTIONS_PER_BROKER: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Mode {
    Plan,
    Code,
    Orchestrator,
    Reviewer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExecutionPolicy {
    Manual,
    Auto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkScope {
    Denied,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum UserDecision {
    Approve,
    Deny,
}

/// Trusted bootstrap values, scoped to one broker, one user, and one approved snapshot.
/// This type is deliberately independent of the untrusted v2 action wire format.
pub struct Authority {
    pub workspace_id: String,
    pub session_id: String,
    pub user_id: String,
    pub workspace_trusted: bool,
    pub mode: Mode,
    pub policy: ExecutionPolicy,
    pub policy_version: u64,
    pub snapshot_digest: String,
}

/// Keep the fields in ascending ASCII wire-key order. `canonical_bytes` serializes this exact
/// flat object and preserves each UTF-8 string and array element without normalization.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionRequest {
    pub agent_id: String,
    pub argv: Vec<String>,
    pub cwd: String,
    pub expires_at: u64,
    pub id: String,
    pub max_output_bytes: u64,
    pub mode: Mode,
    pub model_id: String,
    pub network: NetworkScope,
    pub policy_version: u64,
    pub session_id: String,
    pub snapshot_digest: String,
    pub task_id: String,
    pub timeout_ms: u64,
    pub workspace_id: String,
}

impl ActionRequest {
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.session_id)
            || !uuid(&self.task_id)
            || !bounded_text(&self.agent_id, 1, 128)
            || !bounded_text(&self.model_id, 1, 256)
            || !bounded_text(&self.workspace_id, 1, 256)
            || !hex32(&self.snapshot_digest)
            || self.policy_version > MAX_SAFE_INTEGER
            || !(1..=MAX_SAFE_INTEGER).contains(&self.expires_at)
            || !(1..=60_000).contains(&self.timeout_ms)
            || !(1..=1_048_576).contains(&self.max_output_bytes)
        {
            return Err(invalid("invalid action scope, identifiers, or limits"));
        }
        if !bounded_text(&self.cwd, 1, 1024)
            || self.cwd.contains('\\')
            || (self.cwd != "."
                && self
                    .cwd
                    .split('/')
                    .any(|part| matches!(part, "" | "." | "..")))
        {
            return Err(invalid("expected a normalized scratch-relative directory"));
        }
        if self.argv.is_empty()
            || self.argv.len() > 64
            || self.argv[0].is_empty()
            || self.argv.iter().any(|arg| !bounded_text(arg, 0, 4096))
        {
            return Err(invalid("invalid or oversized argv"));
        }
        let bytes = serde_json::to_vec(self)
            .map_err(|_| RpcError::new(ErrorCode::Internal, "could not encode action"))?;
        if bytes.len() > MAX_ACTION_BYTES {
            return Err(invalid("action exceeds the canonical frame budget"));
        }
        Ok(bytes)
    }

    pub fn digest(&self) -> Result<String, RpcError> {
        Ok(format!("{:x}", Sha256::digest(self.canonical_bytes()?)))
    }
}

fn bounded_text(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.len()) && !value.contains('\0')
}

fn lower_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

fn hex32(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(lower_hex)
}

/// Constant-time equality for secret tokens: the running time does not depend on where the first
/// mismatching byte is. Lengths are not secret (receipt tokens are always 64 hex chars).
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0_u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod ct_eq_tests {
    use super::ct_eq;

    #[test]
    fn compares_whole_values() {
        assert!(ct_eq(b"abcd", b"abcd"));
        assert!(!ct_eq(b"abcd", b"abce"));
        assert!(!ct_eq(b"abcd", b"xbcd"));
        assert!(!ct_eq(b"abcd", b"abc"));
        assert!(ct_eq(b"", b""));
    }
}

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .enumerate()
            .all(|(offset, byte)| match offset {
                8 | 13 | 18 | 23 => byte == b'-',
                14 => (b'1'..=b'8').contains(&byte),
                19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
                _ => lower_hex(byte),
            })
}

fn invalid(message: &str) -> RpcError {
    RpcError::new(ErrorCode::InvalidMessage, message)
}

fn denied(message: &str) -> RpcError {
    RpcError::new(ErrorCode::PolicyDenied, message)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalReceipt {
    pub token: String,
    pub request_digest: String,
    pub expires_at: u64,
    pub single_use: bool,
}

impl fmt::Debug for ApprovalReceipt {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ApprovalReceipt")
            .field("request_digest", &self.request_digest)
            .field("expires_at", &self.expires_at)
            .field("single_use", &self.single_use)
            .finish_non_exhaustive()
    }
}

struct Record {
    digest: String,
    state: ReceiptState,
    tool_scope: Option<(String, String)>,
    outcome: Option<mcp::McpOutcome>,
}

enum ReceiptState {
    Approved(String),
    Denied,
    Consumed,
}

/// The owner of one private broker connection also owns this state. Keep every recorded decision
/// until the broker ends so capacity limits and restarts cannot silently recreate an approval.
pub struct Authorization {
    authority: Authority,
    records: HashMap<String, Record>,
    tools: HashMap<(String, String), mcp::ToolPolicy>,
    autonomy: HashMap<String, autonomy::GrantRecord>,
    autonomy_nonce: String,
}

impl Authorization {
    pub fn new(authority: Authority) -> Result<Self, RpcError> {
        if !bounded_text(&authority.workspace_id, 1, 256)
            || !uuid(&authority.session_id)
            || !bounded_text(&authority.user_id, 1, 256)
            || !hex32(&authority.snapshot_digest)
            || authority.policy_version > MAX_SAFE_INTEGER
        {
            return Err(invalid("invalid trusted authority"));
        }
        let mut nonce = [0u8; 32];
        getrandom::fill(&mut nonce)
            .map_err(|_| RpcError::new(ErrorCode::Internal, "broker nonce unavailable"))?;
        Ok(Self {
            authority,
            records: HashMap::new(),
            tools: HashMap::new(),
            autonomy: HashMap::new(),
            autonomy_nonce: nonce.iter().map(|b| format!("{b:02x}")).collect(),
        })
    }

    pub fn workspace_id(&self) -> &str {
        &self.authority.workspace_id
    }

    fn check(&self, request: &ActionRequest, now_ms: u64) -> Result<String, RpcError> {
        let authority = &self.authority;
        if !authority.workspace_trusted {
            return Err(denied("workspace trust required"));
        }
        if !matches!(authority.mode, Mode::Code | Mode::Orchestrator) {
            return Err(denied("trusted mode does not permit commands"));
        }
        let digest = request.digest()?;
        if request.workspace_id != authority.workspace_id
            || request.session_id != authority.session_id
            || request.mode != authority.mode
            || request.policy_version != authority.policy_version
        {
            return Err(denied("action does not match trusted authority"));
        }
        if request.snapshot_digest != authority.snapshot_digest {
            return Err(RpcError::new(
                ErrorCode::StaleBase,
                "action snapshot is stale",
            ));
        }
        if now_ms == 0
            || now_ms >= request.expires_at
            || request.expires_at - now_ms > MAX_APPROVAL_TTL_MS
        {
            return Err(denied(
                "action expiry is past or outside the approval window",
            ));
        }
        Ok(digest)
    }

    pub fn assess(&self, request: &ActionRequest, now_ms: u64) -> Result<(), RpcError> {
        self.check(request, now_ms)?;
        let reason = match self.authority.policy {
            ExecutionPolicy::Manual => "manual command approval required",
            ExecutionPolicy::Auto => "no scoped automatic command rule; manual approval required",
        };
        Err(RpcError::new(ErrorCode::ApprovalRequired, reason))
    }

    /// Record a user decision from the trusted peer, using the digest displayed at approval time.
    pub fn decide(
        &mut self,
        request: &ActionRequest,
        shown_digest: &str,
        decision: UserDecision,
        now_ms: u64,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        let digest = self.check(request, now_ms)?;
        self.decide_record(
            &request.id,
            digest,
            request.expires_at,
            shown_digest,
            decision,
            None,
        )
    }

    fn decide_record(
        &mut self,
        id: &str,
        digest: String,
        expires_at: u64,
        shown_digest: &str,
        decision: UserDecision,
        tool_scope: Option<(String, String)>,
    ) -> Result<Option<ApprovalReceipt>, RpcError> {
        if digest != shown_digest {
            return Err(denied(
                "displayed approval digest does not match the action",
            ));
        }
        if let Some(record) = self.records.get_mut(id) {
            if record.digest == digest
                && decision == UserDecision::Deny
                && matches!(record.state, ReceiptState::Approved(_))
            {
                record.state = ReceiptState::Denied;
                return Ok(None);
            }
            return Err(RpcError::new(ErrorCode::Conflict, "action already decided"));
        }
        if self.records.len() >= MAX_ACTIONS_PER_BROKER {
            return Err(RpcError::new(
                ErrorCode::BudgetExceeded,
                "broker decision limit reached",
            ));
        }
        let (state, receipt) = match decision {
            UserDecision::Deny => (ReceiptState::Denied, None),
            UserDecision::Approve => {
                let mut secret = [0_u8; 32];
                getrandom::fill(&mut secret).map_err(|_| {
                    RpcError::new(
                        ErrorCode::Internal,
                        "could not generate an approval receipt",
                    )
                })?;
                let token: String = secret.iter().map(|byte| format!("{byte:02x}")).collect();
                let receipt = ApprovalReceipt {
                    token: token.clone(),
                    request_digest: digest.clone(),
                    expires_at,
                    single_use: true,
                };
                (ReceiptState::Approved(token), Some(receipt))
            }
        };
        self.records.insert(
            id.to_owned(),
            Record {
                digest,
                state,
                tool_scope,
                outcome: None,
            },
        );
        Ok(receipt)
    }

    /// Validate and consume an approval in a single mutable operation, before dispatch.
    pub fn consume(
        &mut self,
        request: &ActionRequest,
        token: &str,
        now_ms: u64,
    ) -> Result<(), RpcError> {
        let digest = self.check(request, now_ms)?;
        self.consume_record(&request.id, &digest, token)
    }

    fn consume_record(&mut self, id: &str, digest: &str, token: &str) -> Result<(), RpcError> {
        if !hex32(token) {
            return Err(denied("invalid approval token"));
        }
        let record = self.records.get_mut(id).ok_or_else(|| {
            RpcError::new(
                ErrorCode::ApprovalRequired,
                "no broker approval for this action",
            )
        })?;
        if record.digest != digest {
            return Err(denied("action does not match the approved request"));
        }
        match &record.state {
            ReceiptState::Approved(approved) if ct_eq(token.as_bytes(), approved.as_bytes()) => {
                record.state = ReceiptState::Consumed;
                Ok(())
            }
            ReceiptState::Consumed => Err(RpcError::new(
                ErrorCode::Conflict,
                "approval already consumed",
            )),
            ReceiptState::Denied | ReceiptState::Approved(_) => {
                Err(denied("action approval denied"))
            }
        }
    }
}
