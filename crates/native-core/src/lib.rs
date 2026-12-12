//! Agent Studio native core — stage 01.
//!
//! This crate implements the `agentstudio.rpc` v1 wire protocol (ADR 0003) and a **fake** broker
//! that negotiates a version and reports capabilities but exposes NO privileged operations
//! (no process spawning, no file writes, no sandbox). The TypeScript package
//! `packages/contracts` is the normative contract; shared fixtures live in `protocols/fixtures`.
#![forbid(unsafe_code)]

pub mod authorization;
pub mod broker;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod cgroup;
pub mod framing;
pub mod negotiate;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod patch;
pub mod protocol;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod safety_server;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod sandbox;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub mod seccomp;
#[cfg(target_os = "linux")]
pub mod workspace;

/// Held by every process spawn in this crate. The sandbox briefly clears close-on-exec on its
/// seccomp program pipe so Bubblewrap can inherit it; without `unsafe` `pre_exec`, this lock is
/// what keeps that descriptor from leaking into a concurrently spawned child.
#[cfg(target_os = "linux")]
pub(crate) static SPAWN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
