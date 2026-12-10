# Stage 00 — Feasibility summary (proposed)

Date: 2026-12-08 · Host: Ubuntu, Linux 7.0.0-44-generic x86_64 (single host) · VS Code 1.147.0 (Electron 43.8.9, Node 24.22.1, ABI 148) · system node 22.22.1 · rustc/cargo 1.100.1 · bubblewrap 0.11.1.
Details and raw evidence: `docs/feasibility/{isolation,vscode,dependencies}.md`, `prototypes/*/evidence/`. ADRs: `docs/adr/README.md`. Threats: `docs/THREAT_MODEL.md`.

| Question | Result | Evidence | Status |
|---|---|---|---|
| Can an isolated process be prevented from writing the original fixture? | Yes: original unmounted (ENOENT) or ro-bound (EROFS, remount denied); hash unchanged | `prototypes/isolation/run-probes.sh` P2b–P2d, P6b | executed, PASS |
| Denied network? | Yes: `--unshare-net`; external IP unreachable, host localhost + abstract socket refused | P3b–P3d | executed, PASS |
| Credential/env scrub | Yes: `--clearenv` allowlist; HOME, ~/.ssh, gitconfig, SSH agent, XDG runtime, docker sockets absent | P2e, P2f | executed, PASS |
| Process-tree cancellation | Yes via pid namespace + `--die-with-parent` + pidfd; process groups alone are insufficient | P4a–P4d | executed, PASS |
| Resource limits | rlimits FSIZE/AS/CPU OK; NPROC must be set inside sandbox; cgroup v2 via `systemd-run --user` (cpu, memory, pids delegated) | P5* | executed, PASS (cgroup depends on systemd --user) |
| Host-side safe path resolution | `openat2(RESOLVE_BENEATH\|RESOLVE_NO_SYMLINKS)` works (kernel 7.0) | P6c | executed, PASS |
| AppArmor userns restriction | Only `/usr/bin/bwrap` (profile `bwrap-userns-restrict`) works from an unconfined parent; raw `unshare -r` and relocated bwrap fail | P1d + isolation.md | executed; **constraint**: exec system bwrap by absolute path, never bundle |
| Comments on both sides of native diff | API accepts threads on both left/right virtual URIs; commenting ranges requested for both | `prototypes/vscode-comments` test: 12 passing | executed at API level; **visual rendering unverified** (manual check pending; fallback = review webview) |
| Bundled Node worker | `child_process.fork` with `process.execPath` + `ELECTRON_RUN_AS_NODE=1` runs Node 24.22.1; `utilityProcess` unavailable to extensions; must pass `execArgv: []` | vscode.md | executed, PASS |
| IPC handshake / caps | Version mismatch rejected; pre-handshake request rejected; size cap enforced pre-parse on length-prefixed fd 3 pipe (fork channel only post-parse) | vscode.md | executed, PASS |
| Platform VSIX | `vsce package --target linux-x64` OK, exec bit preserved; **local install does not enforce target** (darwin-arm64 VSIX installed on linux) → activation must self-check binary | vscode.md | executed |
| Storage | `node:sqlite` WAL + FTS5 + FK + rollback OK in Electron Node 24.22.1 (SQLite 3.53.4); sql.js lacks FTS5 | `prototypes/sdk-probe/sqlite-probe.mjs` | executed, PASS |
| SDK versions | MCP v2 `@modelcontextprotocol/client` 2.4.0, zod 4.6.7, TypeScript 6.0.3, @types/vscode 1.146.0 (engine ^1.146.0) etc. | dependencies.md | registry lookups |
| Provider auth terms | v1: API keys in SecretStorage + allowlisted local endpoints + fake provider; no subscription login; Codex App Server / SIWC deferred to stage 10 | ADR 0005 (quoted official pages) | doc review |
| License | Apache-2.0 recommended; no copyleft in checked direct deps | ADR 0007 | human decision |

## Supported platform matrix (initial, proposed)

| Platform | Read-only analysis / preview | Strict execution | Basis |
|---|---|---|---|
| Linux x64 desktop VS Code, local Git, `/usr/bin/bwrap` with AppArmor profile or no userns restriction | planned | planned (stage 02 gate) | this host's probes |
| Linux arm64 / other distros | planned | disabled until probed | no evidence |
| Windows, macOS | planned | **disabled** | not probed |
| Remote SSH, WSL, dev containers, web | deferred | **disabled** | not probed |

## Unknowns and fail-closed boundaries

1. Native diff comment rendering on both panes needs a human visual check (`docs/feasibility/vscode.md` §3.1); if it fails, use the review-webview fallback.
2. Isolation evidence is from one host; the runtime capability probe must gate every strict run (`UNSUPPORTED_ISOLATION`).
3. No seccomp filter built yet; toolchains (node/cargo/git) not yet run inside sandbox; output-byte and wall-time caps not prototyped (stage 02).
4. MCP v2 SDK reports protocol `2025-11-25` while README cites 2026-07-28 spec — verify negotiated version at stage 04; SDK stdio transport passes HOME etc. to children, so local MCP launches must go through the broker.
5. pnpm is not installed; stage 01 needs approval to install/enable it (e.g. via corepack).
6. Untrusted-workspace path, Windows pipe transport and Rust side of IPC framing not exercised.
7. Gemini/OpenRouter/Ollama auth docs not re-verified; recheck at stage 03.
