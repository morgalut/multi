# Final real-code test example

Status: proposed test evidence, no original-source application or human source approval.

The two-file buggy baseline scored5/8 and failed actual Node execution. Five fresh cloud strategies produced8/8 proposals verified by actual Node tests. The independent local attempt scored7/8 and incorrectly retained `total > 50`;its judge accepted it. An explicitly linked feedback correction produced the correct candidate below but its judge rejected it. Independent Node verification passes that candidate without overriding the scheduler's rejection.

Cloud single-strategy proposal (preserved exact source):

```ts
export function clampQuantity(value: number): number { return Math.min(10, Math.max(0, value)); }

export function shippingFee(total: number): number { return total >= 50 ? 0 : 5; }
```

Trusted behavior checks cover quantity-3,0,4.5,13 and shipping0,49.99,50,50.01. Source is first restricted to pure bounded expressions, then transpiled with pinned TypeScript6.0.3 to scratch `.mjs`;Node22.22.1 executes the fixed trusted tests. Corrected cases each report one passing TAP file containing eight assertions, not eight separately named Node test cases. Original `.ts` proposals are retained; no source is applied.

[Actual Node exits/paths/hashes](evidence/final-run/real-code/node-proof.json), [retained model results and failure](evidence/final-run/real-code/live-quality-results.json), [full verification](FINAL-STAGES-COMPLETION.md). The correction uses observed test feedback, so it is not reported as an independent/held-out local benchmark.
