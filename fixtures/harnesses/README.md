# External harness reference fixtures

`codex-schema-reference.json` records the offline CLI0.175.0 schema hashes and command. Generated schema files stay under `/tmp/agentstudio-stage10-codex-schema`; no account data or upstream schema bundle is copied into the product. The raw schema distinguishes this tested subset from newer web documentation.

`codex-text-turn.jsonl` is an authored synthetic public-text transcript using reference field names. It is not captured live model output. Tests replay fragmented bytes, reconcile final items/text, and keep usage unknown when the starting cumulative totals are unverified. Other adversarial fixtures are constructed inline in `harness-*.test.ts`: unknown/hidden actions, permission/token requests, changed pins, malformed/deep/oversized input, cancellation/EOF, failed initialization, account-state changes, quota and billing isolation.

Run from packages/runtime:

```
../../node_modules/.bin/vitest run --config vitest.config.ts test/harness-*.test.ts
```

The classes are conformance primitives with injected channels or pure data only. No production launcher, real account, external token import or provider route is available. A successful fixture never establishes native containment. See docs/PROVIDERS.md and ADR0019 for the missing broker bridge and enablement gate.
