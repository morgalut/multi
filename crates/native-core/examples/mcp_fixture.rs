//! Disposable protocol fixture, never bundled in the extension.
use serde_json::{Value, json};
use std::io::{BufRead, Write};
fn main() {
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.len() > 65536 {
            break;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            break;
        };
        let Some(id) = message.get("id") else {
            continue;
        };
        let result = match message["method"].as_str() {
            Some("initialize") => {
                json!({"protocolVersion":"2025-11-25","capabilities":{"tools":{}},"serverInfo":{"name":"isolated-fixture","version":"1"}})
            }
            Some("tools/list") => {
                json!({"tools":[{"name":"echo","description":"Echo an approved argument","inputSchema":{"type":"object","properties":{"text":{"type":"string","maxLength":256}},"required":["text"],"additionalProperties":false}}]})
            }
            Some("tools/call") => {
                json!({"content":[{"type":"text","text":message["params"]["arguments"]["text"]}]})
            }
            _ => json!({}),
        };
        println!("{}", json!({"jsonrpc":"2.0","id":id,"result":result}));
        if std::io::stdout().flush().is_err() {
            break;
        }
    }
}
