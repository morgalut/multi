//! Stage 01 FAKE broker (native.ts `NativeMethods`) and the responder-side session state machine.
//!
//! The fake broker negotiates and reports capabilities only. Every other method is denied with
//! `POLICY_DENIED`: there are NO privileged operations (no spawning, no file writes, no sandbox).
//! All entry points are total over arbitrary input and never panic.

use serde_json::{Value, json};

use crate::negotiate::negotiate_version;
use crate::protocol::{
    ErrorCode, Hello, HelloAck, HelloReject, Message, PROTOCOL_NAME, Peer, PositiveInt, Request,
    Response, RpcError, SessionMessage, parse_handshake_message, parse_session_message,
};

/// Name reported in `hello_ack.peer.name`.
pub const CORE_PEER_NAME: &str = "agentstudio-core";
/// Reason reported by `broker.capabilities`.
pub const FAKE_REASON: &str = "stage 01 fake broker: no privileged operations";

/// Handle one validated request. Total: always yields exactly one response for `req.id`.
pub fn handle_request(req: &Request) -> Response {
    match req.method.as_str() {
        "broker.capabilities" => match &req.params {
            // native.ts: params = z.strictObject({})
            Value::Object(m) if m.is_empty() => Response::ok(
                req.id,
                json!({"fake": true, "strictExecution": false, "reason": FAKE_REASON}),
            ),
            _ => Response::err(
                req.id,
                RpcError::new(
                    ErrorCode::InvalidMessage,
                    "broker.capabilities: params must be an empty object",
                ),
            ),
        },
        _ => Response::err(
            req.id,
            RpcError::new(
                ErrorCode::PolicyDenied,
                "method not available: stage 01 fake broker exposes no operations",
            ),
        ),
    }
}

/// Why the responder closes the transport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloseReason {
    /// No common protocol version; a `hello_reject` was sent first.
    VersionMismatch,
    /// Pre-handshake non-hello, validation failure or unexpected message.
    Protocol(String),
}

impl CloseReason {
    /// Process exit code used by the `agentstudio-core` binary.
    pub fn exit_code(&self) -> i32 {
        match self {
            Self::VersionMismatch => 3,
            Self::Protocol(_) => 2,
        }
    }
}

/// Result of feeding one decoded frame to the [`Responder`].
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Step {
    /// Message to send before anything else.
    pub reply: Option<Message>,
    /// If set, close the transport after sending `reply`.
    pub close: Option<CloseReason>,
    /// Diagnostic for the log stream (never protocol output).
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    AwaitingHello,
    Established(u64),
    Closed,
}

/// Responder side of the handshake + request dispatch.
#[derive(Debug)]
pub struct Responder {
    peer: Peer,
    supported: Vec<u64>,
    state: State,
}

impl Responder {
    pub fn new(build: impl Into<String>, supported: &[u64]) -> Self {
        Self {
            peer: Peer {
                name: CORE_PEER_NAME.to_owned(),
                build: build.into(),
            },
            supported: supported.to_vec(),
            state: State::AwaitingHello,
        }
    }

    /// Negotiated version, once the handshake succeeded.
    pub fn version(&self) -> Option<u64> {
        match self.state {
            State::Established(v) => Some(v),
            _ => None,
        }
    }

    pub fn is_established(&self) -> bool {
        self.version().is_some()
    }

    fn close(&mut self, reason: CloseReason) -> Step {
        self.state = State::Closed;
        Step {
            close: Some(reason),
            ..Step::default()
        }
    }

    pub fn on_message(&mut self, input: &Value) -> Step {
        match self.state {
            State::Closed => self.close(CloseReason::Protocol("message after close".to_owned())),
            State::AwaitingHello => match parse_handshake_message(input) {
                Ok(hello) => self.on_hello(&hello),
                Err(e) => self.close(CloseReason::Protocol(format!("handshake: {e}"))),
            },
            State::Established(_) => match parse_session_message(input) {
                Ok(SessionMessage::Request(req)) => Step {
                    reply: Some(Message::Response(handle_request(&req))),
                    ..Step::default()
                },
                Ok(SessionMessage::Response(r)) => self.close(CloseReason::Protocol(format!(
                    "unexpected response id {}: core issues no requests",
                    r.id.get()
                ))),
                Ok(SessionMessage::Notification(_)) => Step {
                    note: Some(
                        "ignored inbound notification (none defined for the core)".to_owned(),
                    ),
                    ..Step::default()
                },
                Err(e) => self.close(CloseReason::Protocol(format!("session: {e}"))),
            },
        }
    }

    fn on_hello(&mut self, hello: &Hello) -> Step {
        let offered: Vec<u64> = hello.versions.iter().map(|v| v.get()).collect();
        match negotiate_version(&offered, &self.supported).and_then(PositiveInt::new) {
            Some(v) => {
                self.state = State::Established(v.get());
                Step {
                    reply: Some(Message::HelloAck(HelloAck {
                        protocol: PROTOCOL_NAME.to_owned(),
                        version: v,
                        peer: self.peer.clone(),
                    })),
                    ..Step::default()
                }
            }
            None => {
                let mut step = self.close(CloseReason::VersionMismatch);
                step.reply = Some(Message::HelloReject(HelloReject {
                    protocol: PROTOCOL_NAME.to_owned(),
                    reason: format!("no common protocol version; supported {:?}", self.supported),
                }));
                step
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::SUPPORTED_PROTOCOL_VERSIONS;

    fn hello(versions: Value) -> Value {
        json!({"type": "hello", "protocol": PROTOCOL_NAME, "versions": versions, "peer": {"name": "t", "build": "t"}})
    }

    #[test]
    fn handshake_then_capabilities_then_denied() {
        let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
        let s = r.on_message(&hello(json!([1, 2])));
        assert!(
            matches!(s.reply, Some(Message::HelloAck(ref a)) if a.version.get() == 1 && a.peer.name == CORE_PEER_NAME)
        );
        assert_eq!(s.close, None);

        let s = r.on_message(
            &json!({"type": "request", "id": 1, "method": "broker.capabilities", "params": {}}),
        );
        let v = serde_json::to_value(s.reply.unwrap()).unwrap();
        assert_eq!(
            v["result"],
            json!({"fake": true, "strictExecution": false, "reason": FAKE_REASON})
        );

        let s = r.on_message(&json!({"type": "request", "id": 2, "method": "process.spawn", "params": {"argv": ["sh"]}}));
        let v = serde_json::to_value(s.reply.unwrap()).unwrap();
        assert_eq!(v["error"]["code"], "POLICY_DENIED");
        assert_eq!(v["id"], 2);

        let s = r.on_message(&json!({"type": "request", "id": 3, "method": "broker.capabilities", "params": {"x": 1}}));
        let v = serde_json::to_value(s.reply.unwrap()).unwrap();
        assert_eq!(v["error"]["code"], "INVALID_MESSAGE");
    }

    #[test]
    fn mismatch_rejects_and_closes() {
        let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
        let s = r.on_message(&hello(json!([7])));
        assert!(matches!(s.reply, Some(Message::HelloReject(_))));
        assert_eq!(s.close, Some(CloseReason::VersionMismatch));
        assert!(
            r.on_message(&hello(json!([1]))).close.is_some(),
            "closed responder stays closed"
        );
    }

    #[test]
    fn pre_handshake_request_and_post_handshake_hello_close() {
        let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
        let s = r.on_message(
            &json!({"type": "request", "id": 1, "method": "broker.capabilities", "params": {}}),
        );
        assert!(s.reply.is_none() && matches!(s.close, Some(CloseReason::Protocol(_))));

        let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
        r.on_message(&hello(json!([1])));
        let s = r.on_message(&hello(json!([1])));
        assert!(s.reply.is_none() && matches!(s.close, Some(CloseReason::Protocol(_))));
    }

    #[test]
    fn never_panics_on_junk() {
        let junk = [
            json!(null),
            json!(1),
            json!("x"),
            json!([]),
            json!({}),
            json!({"type": 5}),
            json!({"type": "response", "id": 1, "result": 1}),
        ];
        for j in junk {
            let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
            let _ = r.on_message(&j);
            let mut r = Responder::new("b", SUPPORTED_PROTOCOL_VERSIONS);
            r.on_message(&hello(json!([1])));
            let _ = r.on_message(&j);
        }
    }
}
