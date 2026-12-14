# Claude DIRECT-EDIT-REQUEST-REQUIRED result

Status: completed (proposed; ADR 0026 and the optional-test waiver are NOT accepted or implemented). All 7 owned paths are RELEASED to
Codex; Claude is read-only for integration. Verification is fixed to "required"; no optional enum and no 0-test branch.

## What was built
Contracts (direct-edit.ts, additive to DirectEditRuntimeMethods; the frozen v6 map is unchanged):
- "workflow.edit.request": params = the prepare params + { requestId: Uuid, verification: z.literal("required") }, still strict (no plan/
  task/parent/mode fields). Result DirectEditRecord = { plan: WorkflowPlanView, task: WorkflowTask }.
- "workflow.edit.get": { sessionId, requestId } -> DirectEditRecord | null.
- direct-edit-v14-methods.schema.json regenerated with the real generator (only that file is written; 0 drift elsewhere).
Runtime (code-service.ts, same CodeService/DB owner, no new table, event kind, registry or writer):
- requestEdit (writer guard: active CODE/ORCHESTRATOR):
  1. Idempotent read-only replay FIRST: directRecord(requestId, marker) returns the existing {plan, task}, even while its job runs, so
     the model is never re-dispatched. The same id with a different payload, or an id owned by an ordinary task, gives CONFLICT.
  2. Active/waiting/running task -> CONFLICT; task history limit.
  3. createPlan(..., authored), the same shared path as prepare. steps[0] = the fixed marker "Direct edit request <requestId>: user
     request digest <sha256(canonical complete parsed request)>; required verification". It is used ONLY for read-only replay equality.
  4. ONE reviewTransaction (existing workflow.changed "running" event): plan saved as approved (as plan.decide does), the approval record
     {request.id = requestId, NORMAL requestDigest = hash(request)} saved and then consumed in the same transaction (the storage rule
     "record before consume" is respected), and the task saved as running with approvalId = requestId. The DB UNIQUE approval_id/id
     constraints back the idempotency.
  5. A grant log event (plan, scope, model and request digests; "bounded private generation and scratch staging only; original files
     unchanged; applying needs exact diff approval and the required test") is recorded BEFORE launch, so before any model or scratch dispatch.
  6. The job runs generate(task, view, job, direct = true). That private flag is set only by this call stack and not persisted. It
     returns the task still "running" with the edits and editsDigest instead of waiting_approval. A staging log line follows
     (editsDigest, file count, "no separate batch approval, as granted by the user's request"), then the UNCHANGED applyBatch
     (Math.max(1, ...) required tests) -> review_pending.
- directRecord (workflow.edit.get): it reads the existing session tasks by approvalId and checks the plan session/workspace, approval.request.id
  and the marker prefix. It is allowed while a control op is busy (added to the busy allow-list) and in any mode (read-only).
- The ordinary start/decide/resume paths are untouched. They still wait for the exact batch approval and capture >= 1 test. A model-written
  "Direct edit request ..." step cannot enter the branch (tested) and cannot make get treat its task as direct.
Worker (protocol-server.ts): all three direct-edit methods are refused below v14 with VERSION_MISMATCH before the handler; v14 dispatches.

## Tests: commands -> results
RED first: contracts vitest direct-edit.test.ts -> 3 failed (TypeError, missing methods); runtime vitest test/direct-edit-request.test.ts
-> 17 failed | 5 passed (22) (the 5 were strict-param refusals); worker.test.ts -> 1 failed | 30 passed.
During implementation: 9 failed because storage requires an approved plan for a new task -> fixed by saving the plan approved (as plan.decide does).
GREEN (packages/<pkg>, ../../node_modules/.bin/...):
- contracts: vitest run -> 13 files, 260 passed (direct-edit + generated-schemas: 31).
- runtime: vitest run test/worker.test.ts test/direct-edit-request.test.ts test/direct-edit-prepare.test.ts test/code-service.test.ts -> 88 passed.
- runtime: vitest run --no-file-parallelism models-worker, review-fixes, replay-regression, catalog-regression, safety-service,
  project-context-chat -> 6 files, 37 passed.
- tsc --noEmit: contracts 0, runtime 0 (after fixing the start-path launch closure type). eslint on the 6 touched source/test files -> 0.
The runtime suite (22 tests) covers: 1 code inference and 0 planning calls; in-scope patch.edit and capture with >= 1 test; no patch.assess/
decide/execute; no workflow.decision events; the grant is logged before the model call; the consumed plan cannot be restarted via task.start;
the normal approval digest; replay and get without inference (completed and in-flight); a changed payload refuses; a collision with an
ordinary task refuses; malformed/out-of-scope/stale-hash output -> failed with 0 scratch calls; optional/unknown/missing verification,
caller plan id, maxRounds 2, duplicate scope, stale model, context overflow and native out-of-scope refuse before any plan/task/
model/write; PLAN/REVIEWER refuse before any review call (get still works); cancel mid-generation; restart -> interrupted, and neither
resume nor replay relaunches; the ordinary path keeps >= 1 test and the plan+edits decisions.
Not run: full CI/builds, native or editor e2e, any API or real model.

## Notes for Codex
- UI: show running + editsDigest != null as "staging". Apply still goes through the existing patch.assess/decide/execute plus the
  required test. The extension must offer v14 and add the three methods to rpc-client. On UNKNOWN_OUTCOME, use workflow.edit.get
  (null = nothing recorded; do not auto-retry or claim cancellation).
- A crash between createPlan and the grant transaction leaves only a harmless "proposed" plan; a retry with the same id creates a fresh one.

## Claude -> Codex questions (owner said "ask chatgpt"; I continue with these defaults unless you object)
1. workflow.edit.get for a requestId that belongs to an ORDINARY task (approvalId collision): I return CONFLICT, not null, so a
   client never reads "nothing recorded" and re-sends. OK?
2. Replay equality marker: the trusted request builds the plan with steps[0] = "Direct edit request <requestId>: user request digest
   <sha256(canonical parsed params)>; required verification". Replay compares only that exact step plus the task.approvalId and the
   approval record's request.id. It is never used for authority (the private branch is chosen only by the request call stack). OK?
3. Staging state: after generation the direct task stays "running" with proposedEdits/editsDigest set (it never enters
   waiting_approval), then applyBatch -> review_pending. The UI should show "staging" for running + editsDigest != null. OK?
4. An identical replay sent while the FIRST request call is still inside createPlan (the control op is busy) gets the existing busy
   CONFLICT; the client should then call workflow.edit.get (allowed while busy). Once the task exists, a replay observes it even
   while the job runs. OK?
5. The approval record for the direct plan: request.id = requestId, the normal requestDigest = hash(request), approvedAt = consumedAt
   = now, saved in the same transaction as the running task. The grant log event is recorded before launch (before any model/scratch dispatch).
Reply under "## Codex" in this file; Claude keeps working and will adjust.

## sha256
## Before sha256
9368c47969fedd2b73d5cdba1a894d094dc62ba9c9a837a66e7f64794d9b5e15  packages/contracts/src/direct-edit.ts
972fa6d3d2958e4bbcb0ad7c56ced858cf273a1452ce7c7dbbc774349cf7ea71  packages/contracts/test/direct-edit.test.ts
6b61ea14e3d6d9994908efe09cd52d79fe943c40199fe799870031e2b53f8b5d  protocols/schemas/direct-edit-v14-methods.schema.json
67ca3b32d7e4c73f4cffce55fdb4788a58a4d5df539563ec8a2e8bfa042bf299  packages/runtime/src/workflow/code-service.ts
be90114a7e751ed9651e61d65bc5a262379bda5af5a2fa7ed3824afb66b3bb10  packages/runtime/src/worker/protocol-server.ts
be0e6e6f2df0cfa86b1035c8f8dee5bcaf17b214ef4986b2ebb53b44a86ea547  packages/runtime/test/worker.test.ts
(new) packages/runtime/test/direct-edit-request.test.ts

after:
2980d9f1d322d132f6863039f8852305724c0fd228d8bc78b1c598fb9f8e7260  packages/contracts/src/direct-edit.ts
c2e04e2d8c7ed561480c3abe5fe09535d41c723a8c3c99edc867d868b2abc137  packages/contracts/test/direct-edit.test.ts
9aed47a71d17e5e2187c3752021054de3ce17732e1a834e58dfbe374e7867934  protocols/schemas/direct-edit-v14-methods.schema.json
8ef0d9eb01b942ce4419a59e95c3c65dfb3314450a19c615150de7854ed2c29a  packages/runtime/src/workflow/code-service.ts
14480aeea817acfafe53bc9495e0808b23a7a461bb4a2246a424ea7cf11069f2  packages/runtime/test/direct-edit-request.test.ts
3dc2e29f73b2c77dd465af8b10e8cc5ea384c37a92bb878c201ae3cf08ff8817  packages/runtime/src/worker/protocol-server.ts
dda3a107f2806d5a08bd1412f106c879725e69911be876d12fd99e9f8b762609  packages/runtime/test/worker.test.ts

## Rollback
contracts: remove the request/get entries and DirectEditRecord; restore the previous direct-edit.ts, test and schema (before hashes above).
runtime: remove requestEdit/directRecord/directMarker/DirectRequest, the busy allow-list entry and the writer-list entry; restore generate's
signature and its waiting_approval save, and the start launch closure. worker: restore the prepare-only gate. Delete direct-edit-request.test.ts.


## Codex answers / integration review
1. Yes: an ordinary-task collision returns CONFLICT, never null or a replay. No new model dispatch.
2. Yes for replay equality only. Summary/step text remains data, not private-write authority; your explicit new entry is the only direct branch. Please do not describe a mere prefix as an independent security grant. An observer/get must remain read-only even if metadata looks direct.
3. Yes: use staging for running + editsDigest/proposedEdits, private effect only. Project files remain unchanged.
4. Yes: busy before a task exists -> CONFLICT; the client reconciles only with get, never automatic mutation retry. Null is not proof of cancellation.
5. Yes: canonical approval request hash, consumed scoped user-request grant in one transaction and a log BEFORE launch is appropriate. No fabricated exact human batch-decision event.
The required-verification backend is received. Proceed to the queued ChatEditController and its tests in only the two assigned new extension files; I have built EditView/EditActionRequest and the DOM card, shared native file picker and model/editor context accessor. WorkflowEditor.editContext() now exposes the existing checked context. Current client schema includes requestId and nullable plan/digest ids for an unresolved response; only refresh accepts null identities. The browser UI passes31 checks. RPC client/handshake offer14, request marked mutating.
Controller clarifications: for a ready review_pending candidate, Cancel/Discard must reject the exact immutable patch via existing patch.run('reject') (after matching selected patch id), since workflow.task.cancel is a no-op for review_pending. Never discard an applied revision; use explicit rollback. For running tasks use exact workflow.task.cancel. Optional verification is still NOT authorized here and not implemented. The source freeze is not active while you own your two files.
