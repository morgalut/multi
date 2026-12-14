# ADR0025 — Scoped project chat and existing execution controls

Status: proposed, 2026-12-14. Scope: owner-requested project context, model editing, collaboration, process display and keyless local Ollama. This decision does not activate external account harnesses or accept a production security gate.

## Decision

Reuse the existing context owner, runtime writer, workflow, orchestration scheduler and native broker. Add protocol13 `context.chat` and `context.chat_prepared`; retain older protocol contracts. An exhaustive event-kind/minimum-version table projects later payloads into generic log summaries for older peers on both live delivery and replay; immutable event identity and stored payloads remain unchanged. The request pins session, immutable snapshot, pack digest, selected model/configuration, mode/policy and 1–8 whole required files. The editor captures with local-retention consent, previews the exact pack and asks separately to attach it to one message. Runtime recomputes the approved pack, checks freshness and preflights the complete messages before dispatch. Credentials in selected source, overflow, stale state and unsupported peers refuse before inference. Context chat has no tools, retries or fallback. No source bodies enter the new summary events.

The native folder picker opens a new window. The supported capture target remains one trusted local Git folder with a clean base. File enumeration is bounded to257 paths and five seconds; preview retention is bounded to two documents. The UI accepts static action intents, never webview-supplied paths or command strings. Native checks remain authoritative for paths, symlinks, exclusions and source freshness.

Chat controls invoke the existing plan/edit/review/apply commands. Collaboration uses two distinct readers, a dependent writer and an independent judge; it does not introduce a second scheduler. A role-specific reader prompt prevents accidental edit output, while deterministic output validation still refuses any role violation. Models cannot approve their own plans or edits. Approval-required is a visible waiting state with a read-only plan action.

Process display observes one scoped isolated command through existing bounded polling. It retains bounded sanitized output and permits only that command's refresh/cancel controls. Mode changes may not authorize new execution but must not remove the ability to cancel the already-owned command. Session/workspace/runtime identity remains pinned. An interrupted worker leaves an uncertain outcome visible. Ordinary controls also refuse while a patch lease owns the replacement native broker; dedicated patch verification controls remain available. Registered credentials are scrubbed from both displayed argv and output through the existing redactor. No host terminal, arbitrary shell execution, daemon manager or new permission engine is added.

## Durable verification candidate

A live restart test exposed that a fresh broker snapshot retained the base but lacked the previously approved immutable candidate. Native `patch.test.assess` now restores that candidate only into a pristine private snapshot, before command approval. It verifies the latest review-pending revision, exact revision digest, unchanged original/base, every immutable blob, private file modes and beneath/no-symlink paths before writes. Unrelated scratch bytes, extra files, changed modes, forged/superseded revisions, active processes and original drift refuse restoration. Matching candidates are idempotent. Final digest and original freshness are checked again; a partial private preparation failure never executes a command. The existing journal records a durable intent after validation but before the first private write; failed journaling leaves scratch unchanged. It also records successful restoration and the runtime retains a preparation notice. Decide/start still require the exact candidate digest and command approval. Original apply and rollback approvals are unchanged.

## Local authentication

Loopback Ollama setup does not request an API key. A separately confirmed repair clears only the selected local connection's obsolete credential. Remote authentication and cloud/private model requirements remain unchanged. Download/import approvals and model-server prerequisites remain in the existing asset owner. [Ollama documents local authentication separately from cloud access](https://docs.ollama.com/api/authentication).

## Verification and recovery

Regressions cover versioning, complete-message budgeting, stale/secret-bearing source, path/intent injection, lost controls, role constraints, scratch restoration and approval presentation. Live checks use actual Ollama source extraction and actual four-task model output followed by native execution, review, apply, restart and rollback in an owned disposable repository. Invalid fixture inputs and earlier model/native failures are retained separately. No automatic retries or additional paid inference are used to finish a saved candidate.

On failure, retain the plan/revision and diagnostics; do not infer approval or retry an unknown command outcome. Remove a stale attachment and explicitly recapture it. Previous v12 peers keep ordinary chat but cannot use the new context command. Downgrading a package requires deliberate recovery, not the newer-only installer. UI colors follow VS Code theme tokens and are accompanied by text labels.

## References and limits

Interaction patterns were inspected in [Aider's commands](https://aider.chat/docs/usage/commands.html) and [OpenCode's permission documentation](https://opencode.ai/docs/permissions/). No third-party implementation, second policy engine or new dependency was copied. [VS Code workspace trust](https://code.visualstudio.com/api/extension-guides/workspace-trust) and native folder selection remain editor-owned. Linux x64 is the verified execution platform; other native platforms and external subscription account integration remain outside this decision.
