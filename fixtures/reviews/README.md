# Authored reviewer/correction fixtures

These are isolated synthetic examples for `docs/CORRECTIONS.md`, not defects in Agent Studio or an arbitrary repository. The production static adapter reads supplied text/AST only; it never imports these executable fixtures, reads labels, evaluates project code or launches commands.

Each `vulnerable.ts` and `fixed.ts` pair describes a declared contract. `labels.json` is separate evaluation input consumed only by tests. The current static rules intentionally recognize narrow patterns; a valid citation is not proof of a semantic security/performance defect. Findings therefore remain `supported`, never `reproduced` merely because a pattern matched. Fixture reproduction results are engineering evidence for these authored cases only.

- R001: a decode-only protected route admits a genuinely expired signed token; the fixed route uses the pinned official JOSE library for signature, required `exp`, issuer/audience and algorithm checks, with a controlled clock and zero skew. The test-only deterministic key is not a real credential; no custom cryptography is implemented.
- R002: two actual SQLite connections synchronize both reads before replacements, losing one increment. The fixed parameterized atomic increment retains both. Tests also cover constraint failure, a conflicting lock and rollback. These disposable databases are separate from the runtime-owned metadata database.
- R003: a mock deterministic embedding provider measures invocation counts, exact vector equality, cold/warm observed latency and RSS. Scoped bounded reuse/singleflight includes every declared key input; failed/non-finite results do not poison cache and follower cancellation does not cancel the shared producer. There is no production embedding integration or cross-process cache claim. The timing test writes actual observations to `/tmp/agentstudio-stage07-fixture-metrics.json`; no latency, RAM or real-model quality gain is assumed.
- R004: equivalent same-contract name validators retain behavior after a narrow extraction. The distinct-contract case deliberately stays separate despite equal current text; it is a no-change/false-positive control.

Run from `packages/runtime`:

```sh
../../node_modules/.bin/vitest run --config vitest.config.ts test/reviewer-fixtures.test.ts test/reviewer-analyzers.test.ts
```

The nine-case authored static set measures candidate-level precision/recall only. It is not held-out or representative of general review accuracy. No real credentials, provider requests, project execution, source edits or product memory promotion occur in these tests.
