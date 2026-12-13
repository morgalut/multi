# ADR 0015 — Approved single-model PLAN/CODE workflow

Status: accepted by the owner on 2026-12-09, replying "yes approve continue" to the concrete Phase06 candidate and ADR acceptance request. Identities are recorded in STATUS.md.

## Decision

Runtime protocol v6 adds immutable plan revisions, exact human plan approval and bounded single-task execution. Reuse the existing runtime model gateway, SQLite unit of work/event owner, native scratch/revision gateway and editor patch review. No second model registry, command runner, policy engine, database writer or original-apply interface is introduced.

A plan binds instruction, declared paths, acceptance criteria, snapshot/base identity, selected model/capability/configuration identity and explicit budgets. Model output is untrusted bounded structured JSON. Generating or inspecting a plan in PLAN/REVIEWER cannot write scratch or original source. Execution requires CODE/ORCHESTRATOR, the current exact approved plan and fresh checks of its snapshot/model/session/policy. A mode switch from PLAN to CODE requires a fresh approval assessment; it does not silently transfer a past execution permission.

Code generation assembles a bounded context packet of scoped immutable files, accepted plan, human feedback and limits. Validated text JSON edit rounds support models that do not advertise function tools or native structured output; parsing does not claim such provider capabilities. The existing gateway enforces provider credentials, egress, cancellation and limits. No implicit fallback or provider scope widening is authorized by this workflow. All generated edits are checked against the approved scope and before-hashes as a complete batch, and are accumulated virtually before native scratch writes.

The initial profile always asks the human to approve the exact generated scratch-edit batch, including in Auto. This makes plan approval and model mutation approval distinct. A trusted runtime transition binds the complete edit batch, plan/base/model/session/current policy and editor state before translating it to the existing scratch gateway. Models cannot access approval, comment resolution, test decision or original apply methods. Native commands still require their existing separate exact approvals.

Only after that batch gate does the service reconstruct approved scratch, edit, capture the complete diff and hand a new immutable revision to the Phase 05 editor. Mandatory native verification and human patch review/apply remain unchanged. A correction carries prior patch feedback and revision ancestry; the model cannot self-resolve comments. New revisions invalidate old test evidence and receipts.

## Persistence, cancellation and restart

Plan revisions and approvals are immutable records within the existing runtime database. Task state changes and metadata-only events use the existing transaction/event pipeline. Persist before dispatch; pin current authority/model/base around asynchronous work; cancellation stops subsequent dispatch. A failure after possible native mutation is unknown until reconciled, and never causes an automatic retry.

Restart preserves plans, task state and feedback. A formerly running or applying task must be marked interrupted/reconciled for inspection rather than automatically re-running a provider request, scratch edit, verification command or source apply. Resume is explicit and cannot broaden the previous plan or discard source/user comments. The initial implementation permits one task at a time and uses the existing exclusive native scratch lease; multi-agent scheduling and independent write workspaces belong to later phases.

## Verification

The required vertical slice uses the built-in deterministic fake provider through the real gateway, without API credentials or network calls: create a plan, switch to CODE, review and approve its exact identity, generate scoped virtual edits, approve the edit batch, test the captured revision, request a correction, retain/resolve feedback and apply only through Phase 05. Real editor and native fixtures must demonstrate source preservation before approval and restart continuity.

Add regressions for stale plan/base/model/configuration, malformed/oversized output, out-of-scope or conflicting edits, token/time/round limits and unknown usage, cancellation/mode changes during inference/approval, immutable persistence and restart without duplicate mutations. Record actual commands/results and scope limits in the completion report. This ADR does not accept a future stage gate or claim arbitrary project toolchains are available inside the existing minimal sandbox.
