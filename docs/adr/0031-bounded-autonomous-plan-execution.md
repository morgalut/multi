# ADR 0031 — Per-run autonomous approved-plan execution

Status: proposed. This does not accept a production security gate.

The owner requested an optional mode that continues assigned work until completion with proof. Existing orchestration already schedules an approved finite DAG with call, token, cost, concurrency, retry and wall-clock limits. Native command authorization explicitly has no automatic scoped rule, even with execution policy AUTO. Orchestration workers have no command/tool authority. A model verdict cannot establish execution proof.

## Implemented increment

A per-run **Autonomous: approve and run bounded plan** action is available from chat Tasks and the command palette. It is off by default: ordinary plan approval still requires explicit Start. Its exact approval dialog discloses automatic start and the immutable plan's limits. The trusted UI starts that same approved run once, preserving session, workspace, policy, model and editor guards. No second scheduler, registry, event pipeline, receipt type or public schema is added. The existing runtime persists task timestamps, identities, results, usage and terminal state. The UI reports counts and the remaining verification gates rather than claiming successful project execution.

Denied, stale, missing or unaccepted consent prevents start. An uncertain dispatch is never resent. Existing runtime cancellation, timeout, retry ceilings and restart interruption remain authoritative. Enabling this action grants no additional tasks, tools, commands, network, file scope, model fallback or original-file authority. It stops at merged-edit approval or failure; scratch integration, exact revision test authorization, standalone review and original Apply remain explicit.

## Blocked remainder and required next decision

This increment does **not** implement unrestricted unattended repair/test loops, user-editable skill/tool/process agents, or arbitrary background command execution. Calling it full autonomous task completion would be misleading. Those paths remain unavailable until a reviewed broker change can represent a human-issued scoped run grant: pinned task/base/policy identities, allowed exact executable/argv patterns with deterministic effect classification, scratch-only writes, denied/default network, finite attempts/time/cost/output/resources, revocation and expiry, and durable actual command evidence. Unknown effects must ask or deny. Each generated revision must be tested and original Apply still requires exact revision approval. Reuse the native authority owner; do not emulate user clicks or mint one-shot approvals on behalf of the user. The grant's protocol and negative live escape/replay/restart tests need a separately reviewed security gate before enabling unattended commands.

The original requested multi-agent template library is a separate unfinished increment; configuration data cannot grant process authority. This ADR records the conflict between requested unrestricted continuation and the current native capability, rather than weakening it.
