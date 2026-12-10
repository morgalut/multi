//! Exposes the compilation target triple so `hello_ack.peer.build` can carry the binary identity
//! (ADR 0003 §2). No network, no file writes outside Cargo's OUT_DIR conventions.
fn main() {
    let target = std::env::var("TARGET").unwrap_or_else(|_| "unknown-target".to_owned());
    println!("cargo:rustc-env=AGENTSTUDIO_TARGET={target}");
    println!("cargo:rerun-if-changed=build.rs");
}
