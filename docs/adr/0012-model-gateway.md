# ADR 0012 — Model gateway: one egress-enforcing transport, credentials by reference

- Status: **accepted** by the project owner on 2026-12-09, with Stage 03.
- Date: 2026-12-09
- Related: DESIGN §3 (ModelBinding), §4 (credentials), §5 (model gateway), ADR 0005 (authentication), ADR 0006 (storage).

## Context

Stage 03 adds direct model providers: fake, OpenAI-compatible, Ollama, Anthropic, Gemini and OpenRouter. DESIGN §5 requires all of the following:
- explicit endpoint allowlists;
- TLS for remote hosts;
- no credential forwarding to other hosts;
- redacted diagnostics;
- bounded retry for safe failures only;
- no silent fallback from local to cloud or from subscription to paid API;
- honest billing labels, with unknown cost never reported as zero.

DESIGN §5 also names the "official SDK" for Anthropic, Gemini and OpenRouter.

## Decision (proposed)

1. **Single network path.** Every adapter calls the provider's documented HTTP API through one `HttpTransport`, bound to a single connection (`packages/runtime/src/models/types.ts`). The transport is the only provider code that reaches the network. It enforces:
   - the connection's exact-host allowlist;
   - `https` for any host that is not loopback;
   - manual redirects: following a redirect to another host or from https to http is `EGRESS_DENIED`, and the credential is never sent to the new location;
   - connect, idle-read and total timeouts;
   - bounded response sizes;
   - cancellation.

   Vendor SDKs are **not** used in Stage 03. Each SDK has its own HTTP stack, retry logic and redirect handling, which would bypass this single enforcement point. They would also add large dependency trees that need install scripts or network fetches. If an SDK is adopted later, it must route through this transport (a custom `fetch`) and needs a new ADR.
2. **Credentials by reference.**
   - SQLite stores only `credentialRef` (an `agentStudio.credential.<uuid>` key).
   - The extension reads the secret from VS Code `SecretStorage` and hands it to the worker with `models.credentials.provide` over the private fd-3 channel.
   - The worker keeps it in memory for the life of the process. It is never persisted, logged, echoed or included in errors.
   - Adapters never see the secret: they declare a `CredentialPlacement` and the transport attaches it only to allowlisted hosts.
   - Provider responses are redacted before they appear in any message.
3. **Data policy.**
   - A `local_only` connection must resolve to loopback, or to no network at all for `fake`.
   - A fallback must be configured explicitly per session. It may never widen egress (local_only → cloud_allowed) and is recorded in `model.run_bound` with `usedFallback` and the reason.
   - Without a configured fallback, a failure is surfaced, never rerouted.
4. **Capabilities.**
   - Capabilities are tri-state; anything not proven `supported` is disabled.
   - A model listing never implies tool support.
   - Direct providers never execute tools. Tool requests are validated and recorded as `model.tool_request` only.
5. **Accounting.**
   - Token counts come from the provider's usage reports; when the provider does not report them they are `null`.
   - Cost is computed only from user-entered per-connection prices. Otherwise it is `null` (unknown), never `0`.
   - The billing class is copied onto every usage record.
6. **Retries.** At most 2 retries, with exponential backoff, full jitter and `Retry-After` respected (capped), and only for 429, 5xx or connection failures that happen before any output event. Never after partial output, and never for 4xx other than 429.
7. **Protocol.** Runtime protocol **v3** = v2 plus `ModelRuntimeMethods` and the new event kinds. v1 and v2 shapes stay frozen; `Session` is unchanged, and the binding is read via `session.getModel`.

## Consequences

- Each adapter implements the provider's documented wire format itself. Replay fixtures in `fixtures/providers/` pin those formats, and opt-in live tests (explicit credentials and budget) detect drift.
- One place to audit egress. Provider-specific features that only exist in SDKs are unavailable until a later ADR.

## Implementation notes (Stage 03, 2026-12-09)

- **Loopback hosts:** `localhost`, IPv4 `127.0.0.0/8` literals, and `[::1]`. `*.localhost`, `0.0.0.0` and IPv4-mapped IPv6 addresses are not loopback. `localhost` relies on the OS resolver.
- **Timeouts:**
  - connect: 15 s (retryable);
  - idle read: 60 s;
  - total: the request's `timeoutMs`, capped at 30 min;
  - at most 3 same-origin redirects.
- **Retry:** at most 2 retries, only before any output. The delay is random, up to `min(8000, 500·2^(n-1))` ms. A `Retry-After` above 30 s means the error is surfaced instead of retried.
- **Output bounds:** 4096 max output tokens (or the model's reported maximum, if lower), 200,000 output characters, and 8192 characters of tool arguments in recorded events.
- **Context:** the system prompt pins the mode and policy version, followed by at most 20 prior finished turns. Total context is capped at 48,000 characters; the oldest whole turns are dropped first.
- **Built-in fake connection:** `fa4e0000-0000-4000-8000-000000000001`, model `fake-echo-1`, billing `local`, data policy `local_only`, no network. It cannot be removed.
- **Unbound sessions:** keep the exact v1/v2 event sequence. Sessions bound over v3 also get `model.run_bound`, `model.tool_request`, `model.retry`, `model.finish_reason` and `model.usage`.
- **Gemini `MALFORMED_FUNCTION_CALL`:** maps to finish reason `error`.
- **Extension:**
  - the handshake offers `[3, 2]` with native safety and `[3, 1]` without it;
  - model methods are refused locally below v3;
  - a key is provided only to the connection whose `credentialRef` names that connection's own id.
- **Live evidence:** the opt-in `packages/runtime/test/live/live-provider.test.ts` ran against local Ollama 0.40.21 with `qwen3:4b`, offline. With a 32-token cap: usage 17 in / 32 out, finish `length`, and no visible text, because the reasoning model spends the cap thinking and hidden reasoning is not surfaced. With a 600-token cap: finish `stop`, 193 output tokens.
