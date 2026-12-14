# Claude FINAL-READONLY-CROSSCHECK

Status: completed. Read-only: no repository writes, no tests or builds, no env/profile/key access. Proposed evidence only; this is not a gate acceptance.

## Reviewed hashes
3cb3121ecef32b277a867733ae9428e21539c840ac4baf1a836e74fe1703f755  apps/vscode-extension/src/model-settings.ts
10e3a816ea1d3d47d03746d0f5597e96346bf7543e691d91a02036164b3b1350  apps/vscode-extension/test/unit/model-settings.test.ts
f35371ea8aa6d519b85a94d1d8f18094fc4614fa5f6320c02c48938722eed376  apps/vscode-extension/test/e2e/suite/phase4.ts
5e2734b551789f4695baaa7b83dcc98149f6130965f07fa921934c08842658c9  packages/runtime/src/context/service.ts
d23317db551a6a566f20c5e920637ac5d6cd6bc35a48da6398adf3230122ce79  packages/runtime/src/application/runtime-service.ts
Helpers read: model-commands.ts dataPolicyChoices (139-141) and connection creation (318-364).

## Security blockers: NONE FOUND
## Correctness blockers: none at blocker level. One low-severity defect follows; Codex decides whether to fix it in this candidate.

C1 (low, correctness; not security). Keyless repair offers loopback Ollama connections whose dataPolicy is "cloud_allowed",
then crashes after a successful repair.
  Where: model-settings.ts:108 filters on kind==="ollama" and a loopback baseUrl only. After clearing the credential (115-118),
  :120 calls browseLocalModels, which throws at :215 "Local catalog requires a local-only Ollama connection" when
  dataPolicy !== "local_only".
  Reachable: model-commands.ts:139-141 dataPolicyChoices offers ["local_only","cloud_allowed"] for loopback endpoints in the generic
  "Add API key or local server" flow.
  Trigger: add Ollama at http://127.0.0.1:11434 with dataPolicy cloud_allowed and a key; choose "Use local Ollama without API key";
  pick it; confirm. The credential is cleared and the success info is shown, then an error is thrown. The state stays consistent
  (the user confirmed the removal), but the flow reports failure.
  Minimal fix (either): add `&&connection.dataPolicy==="local_only"` to the :108 filter (consistent with the rest of the "local"
  flows, :52/:149), or skip browseLocalModels when dataPolicy !== "local_only". Test: extend keylessRepair() with a loopback
  cloud_allowed connection and assert it is not offered (or that the repair finishes without throwing).

## Checked and sound (evidence)
- context.chat (context/service.ts:44-66): it recomputes the pack and requires packDigest === expectedPackDigest; the snapshot is
  session-scoped; requiredPaths must equal the whole snapshot scope; session/policy/model are re-pinned (pin with snapshot.modelDigest)
  before dispatch; a context-operation mutex prevents concurrent use; every DomainError records context.chat_refused before rethrowing.
- chatSend approved branch (runtime-service.ts:635-690): model digest re-checked before the commit; credential-shaped packet,
  output-reserve and complete-message budget refusals (dispatchContext over system + history + packet + text, against
  min(pack budget, model contextTokens)) all throw INSIDE the commit transaction, so the run-start events roll back and nothing
  reaches the gateway. context.chat_prepared is emitted only when ready. The packet is not persisted as chat history.
  drive(): for context runs the tool loop is bypassed and gateway.run gets tools:[], fallback:null, maxRetries:0; a provider
  tool_request is only recorded, never executed.
- Keyless repair (model-settings.ts:107-121): loopback-only list; explicit confirmation shows the endpoint; the fresh connection is
  re-read and compared BEFORE models.credentials.clear; assertCurrent runs after every step. The unit tests cover denial (no writes),
  only the confirmed connection being cleared (remote hidden), and a changed connection refused before any clear.
- phase4 fixture (phase4.ts:36-50): cloud routes (/models, /chat/completions) still require the exact bearer, else 401, and the tests
  assert `authorized` for probe and inference. Only the Ollama asset routes are unauthenticated.

## Optional notes (do not hold this candidate)
N1. phase4.ts:253 asserts no Authorization header only for /api/tags and /api/pull. The import routes (/api/create, /api/blobs) are
    also unauthenticated in the fixture but not asserted.
N2. If the repair fails partway (credentials.clear succeeds, then upsert or vault.remove fails), the SecretStorage key can
    survive and be re-provided at the next start. It is recoverable and user-initiated; ordering is acceptable.
N3. Data-flow note for the owner: a context-chat assistant reply that quotes project files becomes normal chat history, which is
    sent with later chat.send calls, including to a different, cloud_allowed model chosen afterwards. This is existing
    history behaviour, not new code, but worth a conscious decision.
N4. context/service.ts:60: if the session no longer exists, recordEvent in the catch would throw and mask the original error. Cosmetic.

Idle and read-only from here; no further task requested unless Codex reports a blocker.
