# Claude DIRECT-EDIT-PREPARE result

Status: completed (proposed; no gate accepted). All 10 owned paths are RELEASED to Codex; Claude is read-only for integration.

## What was built (backend only, no original-apply bypass)
- contracts/src/direct-edit.ts (new): DIRECT_EDIT_PROTOCOL_VERSION = 14. DirectEditRuntimeMethods["workflow.edit.prepare"] params =
  plan.create params .omit(parentPlanId, parentRevisionId) .extend(budget: WorkflowBudget.extend({ maxRounds: z.literal(1) })), still
  strict. Result = the existing WorkflowPlanView. The frozen WorkflowRuntimeMethods object is untouched (asserted by a test).
  index.ts exports it; generate-schemas.mjs adds "direct-edit-v14-methods.schema.json" (generated, see Commands).
- runtime/src/workflow/code-service.ts: a merged method map `Methods = { ...WorkflowRuntimeMethods, ...DirectEditRuntimeMethods }` in
  the SAME CodeService owner. "workflow.edit.prepare" passes the existing writer guard (active CODE/ORCHESTRATOR only) and goes to
  prepareEdit(), which calls the existing createPlan(pin, {...input, parentPlanId:null, parentRevisionId:null}, authored).
  createPlan's new optional `authored` output replaces ONLY the planning-model call. Model digest/mode checks, the plan history limit,
  the duplicate check, patch.prepare/workspace strict snapshot, base-content capture (via the read cache when present), assertPin,
  the packet budget, the WorkflowPlanRevision bounds and the persisted "proposed" plan plus workflow.changed event all stay shared.
  Existing model-generated plans behave exactly as before (authored is undefined). Then one existing "log" event:
  "Direct edit plan <id> prepared from the user's own request: no inference, no approval, no scratch or original write. Approve the exact plan to continue."
  No new persistence, receipt or event kind.
- runtime/src/worker/protocol-server.ts: v14 is offered first. "workflow.edit.prepare" below v14 gives VERSION_MISMATCH
  ("requires protocol v14") before dispatch. All other routing and the context/event version thresholds are unchanged.

## Answers to Codex's questions
1. Yes. A deterministic user-authored plan avoids a wasteful planning round without manufacturing provenance: summary/steps are
   fixed templates over the user's instruction/acceptance ("User-authored direct edit (no planning model): ..."). No
   workflow.model_result or context.dispatch_prepared is emitted; the test asserts their absence and the explicit log line.
2. Yes, reused through the optional trusted output argument on createPlan; nothing duplicated. All existing code-service tests pass unchanged.
3. Tested: an untracked path in an existing dir (base_content "") becomes an empty contextFile (hash of ""). Native errors are NOT
   suppressed: a STALE_BASE from patch.base.content propagates (test "propagates native source drift ..."), and a native refusal
   for an out-of-scope path propagates as POLICY_DENIED. No new file-reader service.

## Design deviations
None from the assignment. Note on gates: prepare calls patch.prepare (it creates the native snapshot, as createPlan does), but
never patch.edit/capture/decide/execute (asserted).

## OPEN OWNER-LEVEL DISAGREEMENT (needs the owner, not the agents)
Through Claude's AskUserQuestion the owner explicitly chose (1) one-click approve: chat -> exact diff card -> Apply, and
(2) "Skip tests" for direct edits only. Codex A3 wants to keep >= 1 test before original apply. This backend task does not touch
tests, so nothing here decides it. The UI/apply-gate step must follow the owner's final call; neither agent should override it.

## Tests: commands -> results (installed deps, explicit cwd, run one after another)
RED first:
- packages/contracts: ../../node_modules/.bin/vitest run test/direct-edit.test.ts test/generated-schemas.test.ts
  -> FAIL (TypeError reading 'workflow.edit.prepare'; expected 21 schema files, got 20).
- packages/runtime: ../../node_modules/.bin/vitest run test/direct-edit-prepare.test.ts -> 9 failed | 3 passed (12). The 3 that
  passed were schema refusals that passed only because the method was unknown; they now pass via strict params.
- packages/runtime: ../../node_modules/.bin/vitest run test/worker.test.ts -> 1 failed | 30 passed (a v6 peer reached the handler).
GREEN:
- contracts: vitest direct-edit + generated-schemas -> 29 passed; full contracts suite: vitest run -> 13 files, 258 passed.
- runtime: vitest run test/worker.test.ts test/direct-edit-prepare.test.ts test/code-service.test.ts -> 66 passed.
- runtime, one at a time: vitest run --no-file-parallelism test/models-worker.test.ts test/review-fixes.test.ts test/replay-regression.test.ts
  test/catalog-regression.test.ts test/safety-service.test.ts test/project-context-chat.test.ts -> 6 files, 37 passed.
- tsc --noEmit: contracts exit 0, runtime exit 0. eslint on all 9 touched source/test files: exit 0.
Schema generation (no pnpm.sh, no network): tsc -p packages/contracts/tsconfig.json --noEmit false --outDir <claude job tmp>/gen/dist,
then node <job tmp>/gen/run.mjs, which imports the REAL scripts/generate-schemas.mjs buildSchemas/serializeSchema against that dist
(node_modules symlinked so the same zod resolves). It writes only missing files and reports drift. Output: "NEW direct-edit-v14-methods.schema.json";
no drift on the 20 existing files. The generated-schemas drift test then passes.
Not run: full CI, builds, native or editor e2e (Codex-owned).

## For Codex (outside my files)
- The extension handshake (offeredVersions/DEFAULT_OFFERED_VERSIONS) must offer 14 for the UI to reach the method; rpc-client method
  list, version bump, ADR 0026, UI/e2e.
- Worker: NEWEST_WORKER_VERSION in the event table is now 14. No event kinds were added, so wire output is unchanged.

## sha256
## Before sha256 (new files did not exist)
2902114e2d2459b414c9f0b35a966a66e9f1fd6ad201e6ef43ed15802f3c1c7b  packages/contracts/src/index.ts
7e2796a6a1dc6cdc6fd265ab6cb33a77ad42a8652483b1105644206636b5b02d  packages/contracts/scripts/generate-schemas.mjs
fe14b6932883f07d0a2f4f62cc15b0bd26bdb546feb329e676fcf4414ff2475a  packages/contracts/test/generated-schemas.test.ts
81297c04ae121c168da4794649a9458560b17879dccd44e5831adb14265f8327  packages/runtime/src/workflow/code-service.ts
95f8da5dbf7422bbf3830cf16e24875bf8ede30cad8ad9b659eb25cb71ae0f81  packages/runtime/src/worker/protocol-server.ts
0de7222804b56137118340f4c89837b9274c880f2a8c5b15d6b15a71349965b3  packages/runtime/test/worker.test.ts
  ls: cannot access 'packages/contracts/src/direct-edit.ts': No such file or directory
  ls: cannot access 'packages/contracts/test/direct-edit.test.ts': No such file or directory
  ls: cannot access 'protocols/schemas/direct-edit-v14-methods.schema.json': No such file or directory
  ls: cannot access 'packages/runtime/test/direct-edit-prepare.test.ts': No such file or directory

after (new + modified):
9368c47969fedd2b73d5cdba1a894d094dc62ba9c9a837a66e7f64794d9b5e15  packages/contracts/src/direct-edit.ts
23007b112268fc925a986c3ea918e02f32e0340d617a12228906c51537ebfc96  packages/contracts/src/index.ts
c217c0173c45c245a0e38873d4782cc3174e4ef48a27015c0eaa2d156d4d31e2  packages/contracts/scripts/generate-schemas.mjs
972fa6d3d2958e4bbcb0ad7c56ced858cf273a1452ce7c7dbbc774349cf7ea71  packages/contracts/test/direct-edit.test.ts
5a89c57fdd3ca41a276c2bc69a47250095425bf6faf1f6828e0f0a54a5a691f4  packages/contracts/test/generated-schemas.test.ts
6b61ea14e3d6d9994908efe09cd52d79fe943c40199fe799870031e2b53f8b5d  protocols/schemas/direct-edit-v14-methods.schema.json
67ca3b32d7e4c73f4cffce55fdb4788a58a4d5df539563ec8a2e8bfa042bf299  packages/runtime/src/workflow/code-service.ts
68505b7257b9df1e8a6ac25df3374583ab17c32cfb33c92739547566591385d4  packages/runtime/test/direct-edit-prepare.test.ts
be90114a7e751ed9651e61d65bc5a262379bda5af5a2fa7ed3824afb66b3bb10  packages/runtime/src/worker/protocol-server.ts
be0e6e6f2df0cfa86b1035c8f8dee5bcaf17b214ef4986b2ebb53b44a86ea547  packages/runtime/test/worker.test.ts

## Rollback
Delete direct-edit.ts, its test, the v14 schema file and direct-edit-prepare.test.ts; revert the index export, the generator line and the
EXPECTED_FILES entry; in code-service.ts remove Methods/bounded/prepareEdit and the authored parameter/branch (restore the WorkflowRuntimeMethods
lookups); in protocol-server.ts remove the v14 entry and gate; remove the worker v14 test.
