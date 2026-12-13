# Providers and external harnesses

Checked2026-12-10. These describe this build's capabilities, not account entitlements. No implicit subscription/API substitution or cloud fallback.

| Route | Build behavior | Credentials/billing |
|---|---|---|
| Fake/local and existing direct APIs | Existing model gateway/egress/usage path retained | Explicit connection and model selection |
| Anthropic direct API | Existing adapter retained | User-configured API credential; no Claude subscription login |
| Codex App Server | Pinned reference tested through experimental native bridge; **production launch disabled** | Native browser-login protocol documented; no account access in this build; subscription cost remains unknown |
| ACP | Protocol assessed; **production launch disabled** | No trusted auth/containment proof from agent metadata |
| Claude Code | **Not offered** | No imported OAuth/subscription credentials |

**Agent Studio: External Harness Compatibility** reports the experimental bridge and outstanding production tool/account-isolation review. Inspection does not start a harness, log in or change the selected model. Its activity entry survives restart. Reference CLI0.175.0 describes the tested schemas, not a detected installation. There is no enable toggle or executable harness provider entry.

## Official sources and assessed limits

Codex App Server is a documented embedding interface with native account login. We generated the installed reference binary's schemas offline instead of assuming the web documentation exactly matches it. Native browser sign-in remains the only prepared account-flow variant; no existing client's credential files or external tokens are imported. [App Server](https://learn.chatgpt.com/docs/app-server), [authentication](https://learn.chatgpt.com/docs/auth).

ACP's transport and permission callbacks do not themselves sandbox an agent. Its agent metadata is self-reported and permission handling belongs to the agent/host; a separate verified containment layer is required here. An ACP “plan” mode is not an Agent Studio permission grant. [ACP security](https://agentclientprotocol.com/protocol/v1/security), [session modes](https://agentclientprotocol.com/protocol/v1/session-modes), [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls).

Anthropic documents commercial conditions for embedding its unmodified CLI and separate credential-use rules. Those conditions do not change this repository's explicit API-only integration scope or authorize using another client's subscription credentials. The direct adapter uses the existing API credential/transport path. [Legal/compliance](https://code.claude.com/docs/en/legal-and-compliance), [API authentication](https://platform.claude.com/docs/en/manage-claude/authentication).

The private native bridge now supports an explicitly approved, pinned reference with bounded scoped input and a parent-owned text-only provider relay. Actual isolated reference tests verify complete terminal journal reconciliation without reading account files or exposing real keys to the child. See [bridge evidence](reviews/NATIVE-HARNESS-BRIDGE-PLAN.md) and [current completion report](reviews/FINAL-STAGES-COMPLETION.md). Ordinary execve/self-execution is not universally mediated; general binary/tool support, subscription login and production activation remain unapproved. Protocol fixtures and private reference success cannot enable a public provider route.

Separate direct-API checks on2026-12-10 authenticated both supplied providers and passed one completion canary plus two small smoke cases each using `gpt-6-luna` and `claude-haiku-5-5`. These are basic request/stream/usage checks, not a coding-quality ranking or full strategy benchmark. Official `https://api.openai.com` connections now send `max_completion_tokens`; other compatible hosts retain `max_tokens`. An actual HTTP400 `unsupported_parameter` response reproduced the old OpenAI field mismatch before its regression fix. The earlier owner-authorized$3 cohort remains historical evidence. The owner then added$3 (combined$6 ceiling); five cloud and one installed local-only real-code strategies succeeded as documented in [evaluation results](EVALUATION.md). The current ledger retains failed/unknown holds and uses conservative completed-usage settlements; it is separate from provider invoices. [Follow-up evidence](reviews/REMAINING-WORK-REPORT.md).

## Context and log integration

The existing scoped context assembler and immutable writer plans remain the source of task inputs; harness code cannot replace a context digest, request broader scope, resolve feedback, approve original writes or launch child agents. Prepared turn input must exactly match the pinned SHA256 of the complete UTF-8 context text; it is never silently trimmed. Thread/turn parameters pin a read-only scope/model and user approval routing, but these values are defense in depth, not containment proof. Unknown permissions, hidden actions and mismatched final item/text snapshots fail closed. Reasoning is omitted; only observable actions and public text enter normalization. New status events contain reference version and reason codes, with no login URLs, tokens or raw provider messages.

Last-request token statistics are not treated as whole-turn usage. Without a verified cumulative baseline, usage stays null; billing/cost does not become free or zero. Account changes, unauthorized requests, expired auth, quota and model errors stop rather than falling back to API billing. No real provider calls are made by compatibility inspection.
