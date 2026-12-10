# ADR 0005 — Provider authentication

- Status: **accepted** by the user (project owner) on 2026-12-08 as part of Stage 00 acceptance.
- Date: 2026-12-08
- Stage: 00 (discovery), part C
- Evidence: official pages listed below, fetched 2026-12-08. No logins were performed.

## Context

DESIGN §5 lists connection classes (fake, OpenAI-compatible, Ollama/local, Anthropic/Gemini/OpenRouter, free APIs, Codex/ChatGPT subscription, Claude Pro/Max, other plans) and requires that only documented permitted integrations are offered, subscription tokens are never stolen or proxied, and credentials live in SecretStorage (§3.3). Building this project with Claude Code/Codex is distinct from using subscriptions inside the finished extension.

### Anthropic

- https://code.claude.com/docs/en/legal-and-compliance (§ "Authentication and credential use"): "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users."
- Same page: "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow." It also permits customers to provision their own API keys "provided the resulting usage is billed to the key owner".
- Same page ("Can customers offer Claude Code in their products?"): running the unmodified Claude Code binary in a product requires the Commercial Terms and that "Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential". This concerns hosting the Claude Code binary (a harness), not a direct-API provider adapter.
- https://platform.claude.com/docs/en/manage-claude/authentication: Console credential paths are "CLI sign-in, Workload Identity Federation, App Attest, or a Developer API key"; cloud platforms (AWS, Google Cloud, Microsoft Foundry, Amazon Bedrock) use the platform's own credentials. "If `ANTHROPIC_API_KEY` is set, the SDK and the CLI use it and don't look for a CLI sign-in or Workload Identity Federation."

### OpenAI / Codex

- https://learn.chatgpt.com/docs/auth?surface=cli: Codex supports "Sign in with ChatGPT for subscription access" and "Sign in with an API key for usage-based access"; "Codex caches login details locally in a plaintext file at `~/.codex/auth.json` or in your OS-specific credential store."
- https://learn.chatgpt.com/docs/app-server: App Server is "the interface Codex uses to power rich clients (for example, the Codex VS Code extension)". Auth modes: `apikey`, `chatgpt` ("Codex owns the ChatGPT OAuth flow, persists tokens, and refreshes them automatically"), and `chatgptAuthTokens` ("experimental and intended for host apps that already own the user's ChatGPT auth lifecycle").
- Same page (Auth endpoints): "If you've built a local or open-source application using Codex app-server authentication, you can continue using it, though we recommend migrating to Sign in with ChatGPT so users have greater control over and visibility into their usage. … App-server authentication has never been permitted for commercial or hosted services."
- Same page: "If you are developing a new Codex integration intended for enterprise use, please contact OpenAI to get it added to a known clients list." "WebSocket transport is experimental and unsupported."
- https://developers.openai.com/siwc (linked from the app-server page): "Let users sign in with ChatGPT and use their ChatGPT plan for eligible AI requests in your app." Requires requesting a client ID and callback URLs. The sidebar lists "Preview limitations"; GA/preview status and binding terms were **not determined** today.

### Google Gemini, OpenRouter, Ollama

Not re-verified today. Treat as API-key (Gemini, OpenRouter) or explicit local endpoint (Ollama) pending stage 03 recheck of official docs.

## Decision (proposed)

1. **v1 authentication = user-supplied API keys stored only in VS Code `SecretStorage`** (`ExtensionContext.secrets`), plus explicitly configured local no-auth endpoints (Ollama / OpenAI-compatible on an allowlisted localhost address), plus the deterministic fake provider. VS Code API docs: SecretStorage "will be stored encrypted. The implementation of the secret storage will be different on each platform and the secrets will not be synced across machines." (https://code.visualstudio.com/api/references/vscode-api.md, fetched 2026-12-08).
2. **Anthropic:** API key (Console) or a supported cloud provider credential only. **No Claude.ai / Pro / Max / Ultra subscription login**, no reading of Claude Code's stored credentials, no proxying of subscription tokens. The extension does not read `ANTHROPIC_API_KEY` or other ambient env credentials implicitly; any env import is an explicit user action that copies to SecretStorage.
3. **OpenAI:** API key only in v1. **No Sign in with ChatGPT, no Codex App Server, no reading of `~/.codex/auth.json`.**
4. **Codex App Server / Sign in with ChatGPT deferred to stage 10**, gated on: a fresh terms recheck (the extension may be distributed publicly — "commercial or hosted" status must be assessed by a human), SIWC client-ID/eligibility requirements, harness containment per DESIGN §5, and `clientInfo.name` registration if enterprise use is intended.
5. **Claude Code as an external harness** (unmodified binary, user's own credentials via Anthropic's flow) is out of v1 scope; evaluate in stage 10 under the "Can customers offer Claude Code in their products?" conditions.
6. Credentials are never written to SQLite, settings, workspace files, logs, prompts or MCP servers; `model_connections` stores only a SecretStorage reference key. Billing class per connection: `metered` (API key), `local`, `free_quota`, `unknown`; `subscription` unused in v1.

## Alternatives

- Offer Claude subscription OAuth in-extension: **prohibited** by Anthropic's published policy (quotes above). Rejected.
- Codex App Server with `chatgpt` auth now: documented for local/open-source apps but "never been permitted for commercial or hosted services"; distribution model of this product is undecided; harness containment unproven. Deferred.
- Store keys in settings.json / SQLite / `.env`: violates DESIGN §3.3. Rejected.
- OS keychain via a native module directly: duplicates SecretStorage, adds native deps. Rejected.

## Consequences

- Users without API keys or local models can only use the fake provider in v1.
- No subscription billing path in v1; UI must state this clearly rather than silently routing to metered APIs.
- Stage 10 must recheck all quoted terms; they can change without notice ("Anthropic reserves the right to take measures to enforce these restrictions and may do so without prior notice").
- SecretStorage behaviour on Linux depends on the desktop keyring backend — fallback behaviour unknown and must be tested at stage 03 (fail closed: if no secure store, do not persist the key).

## Evidence

URLs above, each fetched 2026-12-08; app-server text additionally extracted from raw HTML via `curl` to confirm exact wording. No accounts accessed.
