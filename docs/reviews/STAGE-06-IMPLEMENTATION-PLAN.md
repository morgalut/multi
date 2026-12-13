# Phase 06 — implementation preparation

Status: implementation authorized by the owner on 2026-12-09, responding "yes start phase 6" after the Phase 05 report and acceptance request. The Phase 05 source/package identities and ADR 0014 acceptance are recorded in STATUS.md. This document remains the bounded plan; actual implementation and verification are tracked separately. No Phase 06 acceptance is represented by this document.

## Smallest useful vertical slice

1. Add immutable plan revisions and explicit exact-plan approval through the existing session service, contracts and SQLite transaction/event owner. Pin session/workspace, mode/policy version, base manifest, selected model/capability version, read/write paths, acceptance criteria, command requirements and bounded token/time/correction limits. Superseding a plan invalidates prior approval. Model text and repository instructions cannot approve a plan.
2. Build a single-model task runner over the existing model gateway and bounded tool loop. Provide scoped reads and structured scratch edits through the existing native patch port. Keep source apply confined to Phase 05; do not give models its human review/resolve/approve endpoints. No raw shell strings, process-spawning adapter or second model registry.
3. Freeze an explicit bounded evidence/context packet: accepted plan, immutable snapshot references, scoped content hashes, human feedback and test requirements. Fail on required-context overflow. Preserve existing egress policy and explicit fallback rules.
4. After structured edits, capture the complete diff using the Phase 05 gateway. Require newly approved command verification against exact revision hashes. Hand the revision to native editor review/comment controls. A correction creates another revision and retains comment ancestry; it cannot self-resolve feedback or reuse old receipts/test evidence.
5. Persist task transitions and observable evidence using the existing event pipeline. On restart, reconcile native status and persisted references. Resume inspection/review, but do not replay edits, commands, provider mutations or original application automatically. Cancellation stops dispatch and records confirmed termination versus unknown outcome.

## Paths and boundaries

- packages/contracts: versioned plan/task/workflow contracts and generated schemas; do not change frozen v1-v5 semantics silently.
- packages/runtime/src/workflow: deterministic single-task state machine and bounded model/scratch orchestration, using existing ports.
- packages/runtime/src/persistence: append a migration and repositories over the existing runtime unit of work.
- apps/vscode-extension/src: native plan approval and task progress/cancel/resume commands, then patch-review handoff through the Phase 05 controls.
- fixtures and integration/E2E tests: synthetic clean Git repository and deterministic fake model; no API credentials or cloud service needed for the gate.

## Acceptance tests before implementation

- An approved plan, deterministic fake model, structured scratch edits, approved verification and human patch review complete one task; original hashes stay unchanged until exact original-apply approval.
- Superseded plan, changed snapshot, model/capability mismatch, out-of-scope edit, malformed model output, path escape and PLAN/REVIEWER writes fail closed.
- Mode/policy switch during provider/approval work stops further dispatch without broadening a pinned task's authority.
- Token/time/round/correction limits and unknown usage stop new calls; no fallback widens data egress.
- Cancellation and process/worker restart preserve comments and evidence without duplicate edits, commands or apply operations.
- A human correction creates a new immutable revision; stale approvals fail and mandatory tests rerun.

## Decision needed before code

Accept the concrete Phase 05 completion report/source identity and proposed ADR 0014 after its verification is complete. The owner's request authorizes Phase 06 work in sequence; it does not constitute advance acceptance of an unverified original-apply security gate.
