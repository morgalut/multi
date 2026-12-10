//! Shared TS/Rust conformance fixtures (`protocols/fixtures`, see protocols/README.md).
//! Expectations are the same as for the TypeScript contracts.

use std::path::PathBuf;

use agentstudio_native_core::framing::{FrameDecoder, FrameErrorReason};
use agentstudio_native_core::negotiate::negotiate_version;
use agentstudio_native_core::protocol::{parse_handshake_message, parse_session_message};
use serde_json::Value;

fn fixture(name: &str) -> Vec<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../protocols/fixtures")
        .join(name);
    let text =
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    let doc: Value = serde_json::from_str(&text).expect("fixture is JSON");
    assert_eq!(doc["version"], 1, "{name}: fixture version");
    let cases = doc["cases"].as_array().expect("cases array").clone();
    assert!(!cases.is_empty(), "{name}: no cases");
    cases
}

fn hex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "odd hex length");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

#[test]
fn messages_fixture() {
    let mut checked = 0;
    for case in fixture("messages.json") {
        let name = case["name"].as_str().expect("name");
        let input = &case["input"];
        let valid = match case["phase"].as_str() {
            Some("handshake") => parse_handshake_message(input).is_ok(),
            Some("session") => parse_session_message(input).is_ok(),
            other => panic!("{name}: unknown phase {other:?}"),
        };
        let expect_valid = match case["expect"].as_str() {
            Some("valid") => true,
            Some("invalid") => false,
            other => panic!("{name}: unknown expect {other:?}"),
        };
        assert_eq!(valid, expect_valid, "case {name}");
        checked += 1;
    }
    assert_eq!(checked, 20);
}

#[test]
fn frames_fixture() {
    let mut checked = 0;
    for case in fixture("frames.json") {
        let name = case["name"].as_str().expect("name");
        let max = case["max"].as_u64().expect("max") as usize;
        let bytes = hex(case["hex"].as_str().expect("hex"));
        let expect = case["expect"].as_str().expect("expect");

        // Whole input in one chunk.
        let mut d = FrameDecoder::new(max);
        let whole = d.push(&bytes);
        // Same input byte by byte: identical outcome (header cap checked before any body byte).
        let mut d2 = FrameDecoder::new(max);
        let mut split: Result<Vec<Value>, _> = Ok(Vec::new());
        for b in &bytes {
            match d2.push(std::slice::from_ref(b)) {
                Ok(v) => split.as_mut().expect("still ok").extend(v),
                Err(e) => {
                    split = Err(e);
                    break;
                }
            }
        }

        for (label, result, dec) in [("whole", whole, &d), ("split", split, &d2)] {
            match expect {
                "frames" => {
                    let frames = result.unwrap_or_else(|e| panic!("{name}/{label}: {e}"));
                    assert_eq!(
                        frames.len() as u64,
                        case["count"].as_u64().expect("count"),
                        "{name}/{label}"
                    );
                    assert_eq!(dec.pending(), 0, "{name}/{label}");
                }
                "incomplete" => {
                    let frames = result.unwrap_or_else(|e| panic!("{name}/{label}: {e}"));
                    assert!(frames.is_empty(), "{name}/{label}");
                    assert_eq!(dec.pending(), bytes.len(), "{name}/{label}");
                }
                "oversize" | "invalid_utf8" | "invalid_json" => {
                    let want = match expect {
                        "oversize" => FrameErrorReason::Oversize,
                        "invalid_utf8" => FrameErrorReason::InvalidUtf8,
                        _ => FrameErrorReason::InvalidJson,
                    };
                    let err = result.expect_err(name);
                    assert_eq!(err.reason, want, "{name}/{label}");
                    assert_eq!(
                        dec.poisoned(),
                        Some(want),
                        "{name}/{label}: decoder poisoned"
                    );
                }
                other => panic!("{name}: unknown expect {other}"),
            }
        }

        // Poisoned decoders keep failing with the original reason.
        if expect != "frames" && expect != "incomplete" {
            let err = d.push(&[0, 0, 0, 2, b'{', b'}']).expect_err("poisoned");
            assert_eq!(
                Some(err.reason),
                d.poisoned(),
                "{name}: poison keeps reason"
            );
        }
        checked += 1;
    }
    assert_eq!(checked, 10);
}

#[test]
fn handshake_fixture() {
    let mut checked = 0;
    for case in fixture("handshake.json") {
        let name = case["name"].as_str().expect("name");
        let list = |k: &str| -> Vec<u64> {
            case[k]
                .as_array()
                .expect(k)
                .iter()
                .map(|v| v.as_u64().expect("non-negative integer"))
                .collect()
        };
        let got = negotiate_version(&list("offered"), &list("supported"));
        let want = if case["expect"] == "reject" {
            None
        } else {
            Some(case["expect"]["ack"].as_u64().expect("ack"))
        };
        assert_eq!(got, want, "case {name}");
        checked += 1;
    }
    assert_eq!(checked, 4);
}
