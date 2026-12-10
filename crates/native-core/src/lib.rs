//! Agent Studio native core — stage 01.
//!
//! This crate implements the `agentstudio.rpc` v1 wire protocol (ADR 0003) and a **fake** broker
//! that negotiates a version and reports capabilities but exposes NO privileged operations
//! (no process spawning, no file writes, no sandbox). The TypeScript package
//! `packages/contracts` is the normative contract; shared fixtures live in `protocols/fixtures`.
#![forbid(unsafe_code)]

pub mod authorization;
pub mod broker;
pub mod framing;
pub mod negotiate;
pub mod protocol;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod safety_server;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod sandbox;
#[cfg(target_os = "linux")]
pub mod workspace;
