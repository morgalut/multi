//! Wire messages of `agentstudio.rpc` v1, mirroring `packages/contracts/src/{protocol,rpc,errors}.ts`.
//!
//! Shape is enforced by serde (`tag = "type"`, `deny_unknown_fields` everywhere); value constraints
//! that serde cannot express (string lengths, method grammar, list sizes, literal protocol name,
//! response result/error exclusivity) are enforced by [`Message::validate`]. Parsing never panics.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

/// `PROTOCOL_NAME` in protocol.ts.
pub const PROTOCOL_NAME: &str = "agentstudio.rpc";
/// Versions this build supports, highest preferred (`SUPPORTED_PROTOCOL_VERSIONS`).
pub const SUPPORTED_PROTOCOL_VERSIONS: &[u64] = &[1];
/// `HANDSHAKE_TIMEOUT_MS` in protocol.ts.
pub const HANDSHAKE_TIMEOUT_MS: u64 = 5_000;
/// JavaScript `Number.MAX_SAFE_INTEGER` (2^53 - 1).
pub const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

const MAX_METHOD_LEN: usize = 64;
const MAX_PEER_NAME: usize = 64;
const MAX_PEER_BUILD: usize = 128;
const MAX_REJECT_REASON: usize = 1024;
const MAX_ERROR_MESSAGE: usize = 4096;
const MAX_VERSIONS: usize = 16;

/// Stable error codes (errors.ts `ErrorCode`). Append-only; order and spelling identical to TS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    PolicyDenied,
    ApprovalRequired,
    StaleBase,
    Conflict,
    UnsupportedIsolation,
    BudgetExceeded,
    UnknownOutcome,
    ProviderUnavailable,
    Cancelled,
    InvalidMessage,
    ProtocolError,
    VersionMismatch,
    NotFound,
    InvalidTransition,
    PersistenceUnavailable,
    Internal,
}

impl ErrorCode {
    /// All codes, in TS declaration order.
    pub const ALL: [ErrorCode; 16] = [
        Self::PolicyDenied,
        Self::ApprovalRequired,
        Self::StaleBase,
        Self::Conflict,
        Self::UnsupportedIsolation,
        Self::BudgetExceeded,
        Self::UnknownOutcome,
        Self::ProviderUnavailable,
        Self::Cancelled,
        Self::InvalidMessage,
        Self::ProtocolError,
        Self::VersionMismatch,
        Self::NotFound,
        Self::InvalidTransition,
        Self::PersistenceUnavailable,
        Self::Internal,
    ];
}

/// `{code, message}` (errors.ts `RpcError`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RpcError {
    pub code: ErrorCode,
    pub message: String,
}

impl RpcError {
    /// Build an error, truncating the message to the 4096 code point cap.
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: truncate_chars(message.into(), MAX_ERROR_MESSAGE),
        }
    }
}

impl fmt::Display for RpcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

fn truncate_chars(mut s: String, max: usize) -> String {
    if let Some((idx, _)) = s.char_indices().nth(max) {
        s.truncate(idx);
    }
    s
}

/// A positive integer `<= 2^53 - 1` (zod `z.number().int().positive()` / `RequestId`).
///
/// Like JavaScript's `JSON.parse`, a JSON number with a zero fractional part (`1.0`, `1e0`) is an
/// integer; `1.5`, `0`, negatives, strings and values above `MAX_SAFE_INTEGER` are rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(transparent)]
pub struct PositiveInt(u64);

impl PositiveInt {
    pub fn new(v: u64) -> Option<Self> {
        (1..=MAX_SAFE_INTEGER).contains(&v).then_some(Self(v))
    }

    pub fn from_number(n: &Number) -> Option<Self> {
        if let Some(u) = n.as_u64() {
            return Self::new(u);
        }
        if n.is_i64() {
            return None; // negative integer
        }
        let f = n.as_f64()?;
        // Exact for every candidate: integers up to 2^53 are representable in f64.
        if f.is_finite() && f.fract() == 0.0 && f >= 1.0 && f <= MAX_SAFE_INTEGER as f64 {
            Self::new(f as u64)
        } else {
            None
        }
    }

    pub fn get(self) -> u64 {
        self.0
    }
}

impl<'de> Deserialize<'de> for PositiveInt {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let n = Number::deserialize(d)?;
        Self::from_number(&n).ok_or_else(|| {
            serde::de::Error::custom(format!("expected a positive safe integer, got {n}"))
        })
    }
}

/// Deserialize a present key as `Some(T)`, so an absent key and an explicit JSON `null` differ
/// (`result: null` is a valid result; `error: null` is not a valid error).
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Peer {
    pub name: String,
    pub build: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hello {
    pub protocol: String,
    pub versions: Vec<PositiveInt>,
    pub peer: Peer,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelloAck {
    pub protocol: String,
    pub version: PositiveInt,
    pub peer: Peer,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HelloReject {
    pub protocol: String,
    pub reason: String,
}

/// `params` is required (zod 4 `z.unknown()` keys must be present) but may be any JSON value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: PositiveInt,
    pub method: String,
    pub params: Value,
}

/// Exactly one of `result` (any JSON value, including `null`) or `error` must be present.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Response {
    pub id: PositiveInt,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub result: Option<Value>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<RpcError>,
}

impl Response {
    pub fn ok(id: PositiveInt, result: Value) -> Self {
        Self {
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: PositiveInt, error: RpcError) -> Self {
        Self {
            id,
            result: None,
            error: Some(error),
        }
    }
}

/// Notifications never carry an `id` (an `id` key is an unknown field and is rejected).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Notification {
    pub method: String,
    pub params: Value,
}

/// Every wire message (rpc.ts `Message`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Message {
    Hello(Hello),
    HelloAck(HelloAck),
    HelloReject(HelloReject),
    Request(Request),
    Response(Response),
    Notification(Notification),
}

/// Messages valid after a completed handshake.
#[derive(Debug, Clone, PartialEq)]
pub enum SessionMessage {
    Request(Request),
    Response(Response),
    Notification(Notification),
}

/// Hand-written matcher for `^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$` with max length 64.
pub fn is_valid_method(s: &str) -> bool {
    if s.len() > MAX_METHOD_LEN {
        return false; // every valid method is ASCII, so bytes == code points
    }
    let mut segments = 0usize;
    for seg in s.split('.') {
        let mut chars = seg.chars();
        match chars.next() {
            Some(c) if c.is_ascii_lowercase() => {}
            _ => return false,
        }
        if !chars.all(|c| c.is_ascii_alphabetic()) {
            return false;
        }
        segments += 1;
    }
    segments >= 2
}

fn check_len(field: &str, s: &str, max: usize) -> Result<(), String> {
    // zod 4 measures string length in code points.
    if s.chars().count() > max {
        Err(format!("{field}: longer than {max} characters"))
    } else {
        Ok(())
    }
}

fn check_protocol(p: &str) -> Result<(), String> {
    if p == PROTOCOL_NAME {
        Ok(())
    } else {
        Err(format!("protocol: expected {PROTOCOL_NAME:?}"))
    }
}

fn check_peer(p: &Peer) -> Result<(), String> {
    check_len("peer.name", &p.name, MAX_PEER_NAME)?;
    check_len("peer.build", &p.build, MAX_PEER_BUILD)
}

fn check_method(m: &str) -> Result<(), String> {
    if is_valid_method(m) {
        Ok(())
    } else {
        Err("method: invalid method name".to_owned())
    }
}

impl Message {
    /// Value constraints that serde does not express. Never panics.
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Self::Hello(h) => {
                check_protocol(&h.protocol)?;
                if h.versions.is_empty() || h.versions.len() > MAX_VERSIONS {
                    return Err(format!("versions: expected 1..={MAX_VERSIONS} entries"));
                }
                check_peer(&h.peer)
            }
            Self::HelloAck(a) => {
                check_protocol(&a.protocol)?;
                check_peer(&a.peer)
            }
            Self::HelloReject(r) => {
                check_protocol(&r.protocol)?;
                check_len("reason", &r.reason, MAX_REJECT_REASON)
            }
            Self::Request(r) => check_method(&r.method),
            Self::Response(r) => match (&r.result, &r.error) {
                (Some(_), None) => Ok(()),
                (None, Some(e)) => check_len("error.message", &e.message, MAX_ERROR_MESSAGE),
                (Some(_), Some(_)) => Err("response: has both result and error".to_owned()),
                (None, None) => Err("response: has neither result nor error".to_owned()),
            },
            Self::Notification(n) => check_method(&n.method),
        }
    }

    /// Strictly parse and validate any wire message. Never panics.
    pub fn parse(input: &Value) -> Result<Self, RpcError> {
        let msg: Message = Message::deserialize(input).map_err(|e| invalid(e.to_string()))?;
        msg.validate().map_err(invalid)?;
        Ok(msg)
    }
}

fn invalid(msg: String) -> RpcError {
    RpcError::new(ErrorCode::InvalidMessage, msg)
}

/// The only message valid before a completed handshake (responder side). Never panics.
pub fn parse_handshake_message(input: &Value) -> Result<Hello, RpcError> {
    match Message::parse(input)? {
        Message::Hello(h) => Ok(h),
        _ => Err(invalid("expected hello before handshake".to_owned())),
    }
}

/// Messages valid after a completed handshake; `hello*` is invalid here. Never panics.
pub fn parse_session_message(input: &Value) -> Result<SessionMessage, RpcError> {
    match Message::parse(input)? {
        Message::Request(r) => Ok(SessionMessage::Request(r)),
        Message::Response(r) => Ok(SessionMessage::Response(r)),
        Message::Notification(n) => Ok(SessionMessage::Notification(n)),
        _ => Err(invalid("handshake message after handshake".to_owned())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn method_matcher() {
        for ok in [
            "broker.capabilities",
            "a.b",
            "session.setMode",
            "a.b.c",
            "aZ.bY",
        ] {
            assert!(is_valid_method(ok), "{ok}");
        }
        for bad in [
            "", "a", "a.", ".a", "A.b", "a.B", "a..b", "a.b1", "a_b.c", "rm -rf /", "a.b\n", "é.b",
        ] {
            assert!(!is_valid_method(bad), "{bad:?}");
        }
        let long = format!("a.{}", "b".repeat(62));
        assert_eq!(long.len(), 64);
        assert!(is_valid_method(&long));
        assert!(!is_valid_method(&format!("{long}b")));
    }

    #[test]
    fn error_code_wire_names() {
        let names: Vec<String> = ErrorCode::ALL
            .iter()
            .map(|c| {
                serde_json::to_value(c)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(
            names,
            [
                "POLICY_DENIED",
                "APPROVAL_REQUIRED",
                "STALE_BASE",
                "CONFLICT",
                "UNSUPPORTED_ISOLATION",
                "BUDGET_EXCEEDED",
                "UNKNOWN_OUTCOME",
                "PROVIDER_UNAVAILABLE",
                "CANCELLED",
                "INVALID_MESSAGE",
                "PROTOCOL_ERROR",
                "VERSION_MISMATCH",
                "NOT_FOUND",
                "INVALID_TRANSITION",
                "PERSISTENCE_UNAVAILABLE",
                "INTERNAL",
            ]
        );
    }

    #[test]
    fn ids() {
        let req = |id: Value| json!({"type": "request", "id": id, "method": "a.b", "params": {}});
        assert!(parse_session_message(&req(json!(1))).is_ok());
        assert!(
            parse_session_message(&req(json!(1.0))).is_ok(),
            "JS treats 1.0 as an integer"
        );
        assert!(parse_session_message(&req(json!(MAX_SAFE_INTEGER))).is_ok());
        assert!(parse_session_message(&req(json!(MAX_SAFE_INTEGER + 1))).is_err());
        assert!(parse_session_message(&req(json!(-1))).is_err());
        assert!(parse_session_message(&req(json!(1e300))).is_err());
        assert!(parse_session_message(&req(json!(null))).is_err());
    }

    #[test]
    fn required_keys_and_response_exclusivity() {
        assert!(
            parse_session_message(&json!({"type": "request", "id": 1, "method": "a.b"})).is_err()
        );
        assert!(parse_session_message(&json!({"type": "notification", "method": "a.b"})).is_err());
        assert!(parse_session_message(&json!({"type": "response", "id": 1})).is_err());
        assert!(
            parse_session_message(&json!({"type": "response", "id": 1, "result": null})).is_ok()
        );
        assert!(
            parse_session_message(
                &json!({"type": "response", "id": 1, "result": null, "error": null})
            )
            .is_err()
        );
    }

    #[test]
    fn limits() {
        let hello = |name: &str, n: usize| json!({"type": "hello", "protocol": PROTOCOL_NAME, "versions": vec![1; n], "peer": {"name": name, "build": "b"}});
        assert!(parse_handshake_message(&hello(&"é".repeat(64), 16)).is_ok());
        assert!(parse_handshake_message(&hello(&"é".repeat(65), 1)).is_err());
        assert!(parse_handshake_message(&hello("x", 17)).is_err());
        assert!(parse_handshake_message(&hello("x", 0)).is_err());
    }

    #[test]
    fn serializes_with_type_tag() {
        let m = Message::Response(Response::err(
            PositiveInt::new(7).unwrap(),
            RpcError::new(ErrorCode::PolicyDenied, "no"),
        ));
        assert_eq!(
            serde_json::to_value(&m).unwrap(),
            json!({"type": "response", "id": 7, "error": {"code": "POLICY_DENIED", "message": "no"}})
        );
    }
}
