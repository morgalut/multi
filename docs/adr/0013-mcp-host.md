# ADR 0013 — MCP host: SDK client, broker-sandboxed STDIO, broker-authorized tool dispatch

- Status: **accepted** by the owner on 2026-12-09 with the reported Stage 04 candidate; explicit next-stage direction followed the acceptance question. See `docs/STATUS.md` for source/artifact identity.
- Date: 2026-12-09
- Related: DESIGN §7 (MCP), §3 (receipts), ADR 0010 (scoped runtime), ADR 0011 (journal boundary), ADR 0012 (egress transport).

## Decisions (proposed)

1. **SDK.** Use the official TypeScript MCP SDK client package `@modelcontextprotocol/client`, pinned exactly at **2.4.0**.
   - 2.5.0 is one day old. pnpm's minimum-release-age guard would have needed an exclusion, which I declined to add.
   - `@modelcontextprotocol/server` 2.4.0 is a dev dependency, used for test fake servers only.
   - The SDK's `./stdio` transport and `cross-spawn` are banned by ESLint and an architecture test: they would start servers outside the sandbox.
2. **Local STDIO servers run only inside the native sandbox.**
   - The runtime builds a `McpLaunchRequest` showing exact argv, literal env, secret-env *names*, read-only mounts and workspace access, with network always denied.
   - The user approves that exact request, the broker issues a single-use receipt, and `launch` consumes it.
   - The broker starts the server under Bubblewrap with the Stage 02 profile (seccomp, limits, no network) plus the approved read-only binds, and optionally a read-only workspace snapshot at `/work`.
   - The broker relays stdout and stdin over the private fd-3 channel as bounded frames. The runtime wraps that relay in an SDK `Transport`.
   - Secret env values reach the broker only at `launch` and are never journaled.
   - Workspace MCP config files are never executed. `mcp.import.preview` only parses content the extension read and returns a preview; the user explicitly upserts the entries they accept, and every launch still needs approval.
   - *Limitation:* most real-world servers need an interpreter (node, python). They work only if the user approves read-only mounts of that interpreter and its libraries. Stage 04 proves the path with a static fake server.
3. **Remote servers (Streamable HTTP)** use the SDK transport with a custom `fetch` built on the ADR 0012 egress transport:
   - exact-host allowlist, TLS for non-loopback hosts, same-origin redirects only;
   - loopback only with explicit `allowLoopback`;
   - provider credentials are never forwarded to MCP servers.
   - OAuth follows the MCP authorization spec through the SDK's auth helpers: PKCE, browser via `vscode.env.openExternal`, callback through the extension's URI handler. Tokens live in SecretStorage and reach the worker in memory only.
4. **Tool identity and invalidation.**
   - Tools get a provider-safe namespaced id `mcp__<server>__<tool>`.
   - Each tool has a `schemaHash`: sha256 of canonical {name, description, inputSchema, annotations, outputSchema}; absent description/annotations/outputSchema normalize to empty string/empty object/null. Including outputSchema prevents an output-validation change from retaining an old approval.
   - A schema change, or a tool disappearing, clears the user's classification and invalidates every outstanding approval for it.
   - Arguments are validated against the tool's inputSchema before any authorization.
5. **Policy, decided deterministically by the broker.** Server annotations are untrusted hints, shown in the UI but never used to authorize.

   | Mode | read_only (user-classified, current schema) | unknown / mutating |
   |---|---|---|
   | PLAN, REVIEWER | AUTO: allow; MANUAL: approval per call | **deny** |
   | CODE, ORCHESTRATOR | AUTO: allow; MANUAL: approval per call | approval per call, always (never blanket-allowed) |

   - `authorizeDispatch` consumes the receipt and journals the dispatch immediately before the call. `recordOutcome` journals the result.
   - A `tools/call` is never retried automatically. A lost response is `UNKNOWN_OUTCOME`.
6. **Server-initiated requests are denied.** The client declares no sampling, elicitation or roots capability. Any server request gets a JSON-RPC error and an `mcp.server_request_denied` event. Unknown notifications are ignored and logged.
7. **Agent loop (direct providers).**
   - The gateway sends tool definitions only for tools the current mode could ever allow.
   - A tool request goes through validation, then policy, then approval if needed, then authorization and dispatch.
   - The result is fed back as an untrusted `tool` message.
   - Limits: at most 8 tool rounds per run and 4 calls per round.
   - Tool output cannot change policy or approvals; text inside a result that asks for more access has no effect.
8. **Scoped read cache.** Only `read_only` tool results and resource reads are cached, keyed by (workspace, server, tool, schemaHash, argumentsDigest) with a short TTL. A schema change or a disconnect clears the cache.
9. **Protocol.** Runtime protocol **v4** = v3 + `McpRuntimeMethods` + the `mcp.*` event kinds. v1–v3 stay frozen.

## Consequences

- Every MCP side effect passes one deterministic policy point, the broker, and leaves journal evidence.
- Local servers are only as capable as the approved mounts allow. That is deliberate: isolation over convenience.

## Codex implementation constraints (2026-12-09, proposed)

- The existing Rust `Authorization` engine owns MCP tool schema/classification state and reuses its command receipt records. Schema registration cannot set a trusted classification. Schema changes, disconnect and reclassification revoke pending receipts; A → B → A cannot resurrect a receipt. Each automatic read dispatch also consumes an action identity once.
- `mcp.dispatch` returns permission only after the existing native journal durably records it. `mcp.outcome` accepts one outcome only for the exact dispatched request, including after expiry/disconnect. Native journal rows contain request hashes and identity, never tokens, argument bodies or result bodies. The runtime's existing SQLite writer owns configuration and schema-bound user-policy inputs (migration 4); no second workflow database owner was added.
- The SDK client is pinned to its explicit legacy negotiation mode for the initial implementation. Sampling, roots, elicitation and all other server-initiated requests are refused before SDK handlers. `inputRequired.autoFulfill` is disabled; exact `toolDefinition` is passed to `callTool` to prevent its schema-mismatch refetch/retry. HTTP auth-provider retries, scope escalation and SSE reconnection are disabled. OAuth completion must be explicit and must not replay a prior tool call.
- HTTP uses the existing egress transport with an MCP-only credential vault, exact endpoint validation and bounded response streams. All redirects are refused in this initial profile, including same-origin redirects, so a redirect cannot automatically repeat an approved mutation. Configure the final endpoint explicitly. Provider credentials are never a fallback for MCP. MCP SecretStorage integration must likewise use its own physical namespace, even though wire references use the shared reference grammar.
- Input/output schemas use the SDK's AJV implementation only after a bounded profile check: at most 32 KiB, depth 16, 256 schema nodes and 64 properties per object. References, regexes, formats, composition and unrecognized semantics currently disable the tool instead of being ignored. This compatibility restriction must be shown clearly when discovery fails.
- Import parses bounded user-provided JSON into disabled entries only. It performs no file I/O, interpolation, networking, persistence or launch. Inline secrets/authentication, loader variables and unsupported fields are omitted with warnings; loopback imports require explicit manual configuration. Local imports receive no implicit interpreter mounts or workspace access.
- Verified read results can be cached for five seconds, at most 64 per connection, keyed by snapshot/config/auth scope, workspace/session, mode/policy version, server/tool/schema and arguments. Cache hits still require current broker authorization. Refresh, classification changes and close clear the cache. Mutating/unknown/error/unknown-outcome results are never cached.
- Local launch and the relay now reuse the existing receipt engine, private broker connection, shim, seccomp profile and journal. Explicit file mounts are read-only, opened without symlink traversal, and restricted to `/tools/...`; directories, `/proc`/`/sys`/`/dev`, original-workspace paths and broker scratch-parent paths are refused. Arbitrary interpreter installations are not automatically mounted. The proven fixture is a Rust executable with the profile's exact runtime libraries; compatible static executables also fit the profile.
- Local servers have a five-minute lifetime, 1 MiB total output allowance, 32 KiB native relay queues, 64 KiB JSON-RPC frames, and at most eight simultaneous channels per broker. Overflow, malformed protocol, unsupported files, cancellation and loss of broker IPC stop the connection. Reconnect requires a new launch approval. Secret environment values travel in an anonymous Bubblewrap argument descriptor, never host argv or journal records; stderr bodies are retained only inside the bounded native result and are not relayed to UI/model content.
- The extension now offers protocol v4, a native MCP tree (tools/resources/prompts), configuration/import/connection/classification/credential commands, and live exact-request approval. Replayed events do not reopen approvals; session/workspace/policy changes invalidate the UI decision. MCP SecretStorage uses a separate physical namespace keyed by server identity and transport digest, preventing provider-key fallback or inherited credentials after an endpoint change.
- OAuth is an explicit SDK-driven public-client authorization-code/PKCE flow with issuer validation, random single-use state, a five-minute callback window and VS Code URI callbacks. Dynamic registration, token exchange and refresh use the existing bounded egress transport, configured authorization hosts, and no redirects; authentication is not installed as a transport retry callback. Tokens/client registration are kept in MCP SecretStorage, with worker copies in memory only. Refresh is explicit and does not open a browser or replay an MCP tool call. Unsupported registration mechanisms, confidential clients, non-Bearer token types, unapproved authorization hosts and unsupported callback schemes fail closed. This is a deliberately restricted compatibility profile, not universal OAuth-server support. Normative reference: [MCP authorization, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization); APIs were checked against the installed pinned SDK 2.4.0 declarations.
- Stage 04 remains proposed for human review. Full current evidence and declared skips are in [the completion report](../reviews/STAGE-04-COMPLETION-REPORT.md).
