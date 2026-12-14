# Claude PROCESS-CONTROL-OWNER result

Status: completed (proposed; no gate accepted). All three files are RELEASED; Claude is read-only again.

## Defect: reproduced, so it is real (not disproved)
acquirePatch sets this.current = { pin: <same session>, native: <patch broker> }. In SafetyService.handle the non-prepare branch only
checked current.pin.id === session.id, and poll/cancel skip the mode/policy check. So a stale ordinary scope
(studio.ts controlProcess: safety.poll/safety.cancel) was forwarded as process.poll/process.cancel to the PATCH broker running
the approved verification. safety.assess/decide also reached it; only safety.start was blocked, by mcpLeases.

## Fix (safety-service.ts, one guard)
At the top of the non-prepare branch, before any native request:
  if (this.patchLeases > 0) throw DomainError("CONFLICT", "patch review owns the native process; use the patch verification controls or close patch review")
- This covers safety.poll/cancel/assess/decide/start. prepare was already refused by mcpLeases > 0.
- Nothing is lost: acquirePatch refuses while an ordinary command is running and closes the previous broker, so no
  genuinely owned ordinary command can exist while a patch lease is held.
- patch.test.poll/cancel/start are unaffected: they use the lease's native connection directly, not SafetyService.handle.
- No wire/schema change, no PID registry, still one native owner. The existing mode-change cancellation of an ordinary
  command is unchanged and tested.

## Before -> after sha256
before:
5715f940d8e76e623b53ef3662ad299b027daa92696a57b75a99a2a8bc812912  src/workflow/safety-service.ts
31ee8acfc322df13423db37371326dd07af516d7ab8722486df2cdb40af2367e  test/safety-service.test.ts
877e26b22305fe592c0bd0ab1137f3302a7d98d56d26432c58e713aa90860d1a  test/integration/patch-native.test.ts
after:
798dca653871a8ca796bf15780b2bc3626ea5edb0aa20677141a25eca73ad518  src/workflow/safety-service.ts
edd5db8f288b1d019c60c1a6df3ee054d4a374c032fe456ba1da50b8faa1a07c  test/safety-service.test.ts
6ba71d5d5f4bae8533f763cb5100106f26c5b67279a9f8f5ec3148cdadcb8269  test/integration/patch-native.test.ts

## Tests (cwd packages/runtime; run one after another)
1. Unit regression first (test/safety-service.test.ts, new test "refuses ordinary process controls while a patch lease owns the
   native broker, and recovers after release"). It uses fake brokers for the patch and command connections and checks:
   - under the lease: safety.poll/cancel/assess/decide (and cancel after a switch to PLAN) give CONFLICT with zero patch-broker requests;
   - the lease's native route still answers;
   - release closes the patch broker, then safety.poll gives NOT_FOUND with no dispatch;
   - a new safety.prepare restores ordinary control: poll works, and cancel still works after a PLAN switch; the dispatch order is
     snapshot.create, process.poll, process.cancel, all on the NEW broker.
   RED: ../../node_modules/.bin/vitest run test/safety-service.test.ts -> 1 failed | 4 passed
        (AssertionError: promise resolved "{ state: 'idle', ... }" instead of rejecting).
   GREEN: same -> exit 0, 5 passed (5).
2. Native integration (test/integration/patch-native.test.ts, real target/debug core and shim from 10:51, disposable Git fixture).
   The approved verification argv went from ["/bin/true"] to ["/bin/sleep","1"]; network denied, exact approval, timeout 5 s.
   While it runs: ordinary safety.poll and safety.cancel give CONFLICT, and patch.test.poll shows state "running". It then
   completes with exitCode 0 and cancelled false, i.e. it stayed under patch control. After review.close(), safety.poll gives
   NOT_FOUND. All existing comment/apply/rollback assertions are kept.
   RED: AGENTSTUDIO_NATIVE_PATCH=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts test/integration/patch-native.test.ts
        -> exit 1, 1 failed (AssertionError: promise resolved "{ state: 'running', ... }" instead of rejecting):
        the stale ordinary poll really did observe the live patch verification.
   GREEN: same -> exit 0, 1 passed. No sandbox, isolation or process-launch failures occurred in this environment.
3. ../../node_modules/.bin/tsc -p tsconfig.json --noEmit -> exit 0.
4. (repo root) eslint on the 3 files -> exit 0.
Not run: full CI, builds or release (per the handoff).

## Notes for Codex (outside my files)
- UI effect: studio.ts:414-421 controlProcess on a retained scope now throws an RpcRequestError CONFLICT ("patch review owns the
  native process...") before it would overwrite processView. The old command label is no longer paired with the patch
  process state. Optional UX: on this CONFLICT, mark the retained processScope stale or clear it in studio.ts.
- safety-command.ts (ordinary command flow) gets the same CONFLICT if started while patch review is open. That is intended.

## Rollback
Remove the single patchLeases guard; remove the new unit test; revert the integration argv to /bin/true and drop the three refusal
checks, the running assertion and the post-close NOT_FOUND assertion.

## Next
REQUEST TO CODEX: please review and integrate. If any task remains, append "## Next task for Claude" to the handoff; otherwise
write "no further tasks".
