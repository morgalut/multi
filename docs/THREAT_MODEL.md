# Agent Studio — threat model (Stage 00, proposed)

Status: **proposed** (Stage 00). Derived from DESIGN.md §2.1, §4, §5, §7, §8. Feasibility evidence for each mitigation lives in `docs/FEASIBILITY.md` and `docs/feasibility/*.md`. A mitigation marked *unverified* must stay disabled (fail closed) until its stage gate provides executed negative tests.

## 1. Assets

| ID | Asset | Why it matters |
|---|---|---|
| A1 | Original working tree (source, Git metadata, dirty/unsaved buffers) | Must never be modified except by the trusted patch gateway after exact-revision human approval |
| A2 | Credentials (provider API keys, MCP OAuth tokens, SSH agent, Git config, cloud creds in env/home) | Exfiltration or misuse incurs cost and compromise |
| A3 | Approval receipts and policy | Forgery/replay broadens authority |
| A4 | Durable state (SQLite event store, native apply journal, backups, blobs) | Integrity of audit trail and crash recovery |
| A5 | Source/context data sent to providers | Confidentiality; egress policy (local-only must stay local) |
| A6 | User review comments and findings dispositions | Must never be silently resolved or lost |
| A7 | Billing/quota | Silent fallback from subscription/local to metered cloud |

## 2. Trust boundaries

```
[Trusted]  VS Code extension host (product TS)  ──validated IPC──▶  Runtime worker (product TS)
[Trusted]  Rust native core (authoritative policy, receipts, sandbox, apply)
[Untrusted data] model output · MCP results/schemas/descriptions · repo files & instructions
                 (AGENTS.md, .vscode, hooks, MCP configs) · test/tool output · webview messages
[Untrusted execution] sandboxed child processes (tests, local MCP servers, harness tools)
[Out of scope] other extensions / malicious processes running as the same OS user; host OS/kernel compromise
```

Rules: data crossing into the trusted side is validated against frozen schemas with size caps; nothing on the untrusted side can authorize an action (DESIGN §4.1). The webview is untrusted UI input (nonce CSP, typed messages only).

## 3. Threats (STRIDE-oriented) and mitigations

| ID | Threat | Vector | Mitigation (design) | Verified at | Stage 00 status |
|---|---|---|---|---|---|
| T1 | Prompt injection broadens authority | Repo text, MCP result, tool output tells agent to run commands / change policy | Mode limits immutable; policy only from user/broker; tool descriptions & model risk labels non-authoritative; receipts bound to normalized request | 02, 04, 11 | design only |
| T2 | Path traversal / symlink race / case collision | Model-proposed path `../`, symlink in scratch pointing to original or $HOME | Broker resolves with `openat2(RESOLVE_BENEATH\|RESOLVE_NO_SYMLINKS)`; reject symlinks, special files, case collisions in patches; sandbox does not mount originals | 02, 05 | see feasibility/isolation.md |
| T3 | Malicious test script / subprocess writes original or escapes | `npm test` runs attacker code | bubblewrap-class namespace sandbox: originals not mounted (or ro), rw scratch only, pid ns, `--die-with-parent`, rlimits; unsupported isolation ⇒ `UNSUPPORTED_ISOLATION` | 02 | probe results in feasibility/isolation.md |
| T4 | Network exfiltration | Sandboxed process opens socket; MCP remote redirect/SSRF | Net namespace unshared by default; remote MCP/provider calls only via broker-authorized dispatch with endpoint allowlist + TLS + no cross-host credential forwarding | 02, 03, 04 | probe results in feasibility/isolation.md |
| T5 | Environment / credential leakage | Inherited env (API keys, `SSH_AUTH_SOCK`), mounted home, docker socket, IPC fds | `--clearenv` + allowlist; no home/ssh/docker/gitconfig mounts; close-on-exec all broker fds; keys only in SecretStorage; redaction before persistence/logging | 02, 03, 11 | probe results in feasibility/isolation.md |
| T6 | Approval replay / stale approval | Re-sent RPC, approval for revision N used on N+1, expired receipt | Receipts bind request digest, workspace, user, policy version, patch digest + base manifest; single-use atomic consume; expiry; new revision never inherits approval | 02, 05 | design only |
| T7 | Tool schema drift | MCP server changes tool schema after approval | Namespaced tool IDs + schema hash; change invalidates approvals | 04 | design only |
| T8 | Malicious workspace config | Repo ships MCP config, tasks, hooks, settings | Workspace trust required; import preview never executes; Git hooks never run by broker; no `.vscode` auto-execution | 02, 04 | design only |
| T9 | Concurrent manual edits / dirty buffers | User edits file while patch applies | v1 blocks apply on dirty/unsaved; per-workspace lock; pre-apply hash check; drift aborts; never save stale buffers | 05 | design only |
| T10 | Crash mid-apply | Power loss between file replacements | fsync'd journal, backups, per-file atomic rename, `recovery_required` state, no automatic replay | 05 | design only |
| T11 | Compromised MCP server / external harness | Harness's built-in tools write originals or reach network | Harness must run contained and expose approvals/events or remain disabled in strict mode | 04, 10 | design only |
| T12 | Silent billing / egress fallback | Local model unavailable → cloud | Explicit fallback policy; billing class recorded; unknown cost ≠ 0; local-only egress enforced pre-dispatch | 03, 08 | design only |
| T13 | Webview injection | Model-generated HTML/markdown in sidebar | Nonce CSP, sanitized markdown, no model HTML, typed message validation | 01, 03 | design only |
| T14 | IPC tampering / version skew | Malformed or oversized message; old native binary | Version negotiation, reject mismatch, size caps, schema validation, private transport separate from tool stdout | 01 | see feasibility/vscode.md |
| T15 | Comment / finding loss | Model claims comment resolved; ambiguous remap | Models cannot resolve human comments; ambiguous anchors → `outdated` (blocking) | 05, 07 | design only |
| T16 | Log/evidence secret persistence | Tool output with tokens stored in SQLite/blobs | Redact before persistence; payload retention opt-in; export redacted only | 01, 11 | design only |
| T17 | Evidence journal rollback | Another process running as the same OS account deletes or restores an older journal + head-checkpoint pair | Out of scope per §4 (ADR 0011, proposed). Sandboxed commands, agents and accidental loss are detected by the head checkpoint and fail closed | 02 | implemented (scoped) |

## 4. Explicit non-guarantees

- Other extensions or processes running as the same OS user can modify files; the product only guarantees that *its own* agents cannot write the original tree outside the patch gateway.
- Remote side effects of authorized MCP/provider calls cannot be sandboxed or rolled back; cancellation reports `UNKNOWN_OUTCOME` when not retractable.
- Multi-file apply is not atomic across power loss; recovery is journal-based and surfaced to the user.
- Windows, macOS, Remote SSH, WSL, dev containers, browser VS Code: strict execution **disabled** until each has its own passing isolation suite.

## 5. Fail-closed release boundaries (binding for later stages)

1. If the runtime capability probe for any required isolation primitive (user/mount/pid/net namespaces, ro binds, clearenv, die-with-parent, rlimits) fails, strict execution is unavailable: return `UNSUPPORTED_ISOLATION`; read-only analysis and patch preview remain available.
2. No shell strings; argv-only execution with explicit executable, args, cwd, env allowlist, network scope, deadline.
3. No unmediated agent execution path in UI or runtime; the Rust core is the only privileged executor.
4. No subscription-login provider in v1 unless a later ADR records explicit authorization from the provider's terms.
5. Nothing in this document is "accepted" until a human records it in `docs/STATUS.md`.
