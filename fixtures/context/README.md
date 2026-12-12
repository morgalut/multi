# Authored scoped-context fixture

`corpus.json` contains eight small, deliberately distinguishable TypeScript source texts. Code is parsed as syntax only and never executed. `calibration.json` has three tasks; `heldout.json` has four different tasks fixed before retrieval was wired. Expected paths are used only by assertions/scoring, never by retrieval or packing. Keywords/comments make this a small conformance fixture, not a representative software benchmark.

Run from packages/runtime:

```
../../node_modules/.bin/vitest run --config vitest.config.ts test/context-baseline.test.ts test/context-benchmark.test.ts
```

The baseline compares source-read counts and identical captured bytes, with/without the shared cache. Retrieval uses real SQLite FTS5 and syntactic symbols. It compares a complete whole-file evidence packet against deterministic optional retrieval under a fixed byte/item budget, keeping the same required instruction. Metrics: expected-path recall/selected-path precision, serialized payload bytes, single-run elapsed milliseconds. No inference, tokens billed, provider cost, end-to-end task success or statistically meaningful latency/RSS improvement is measured. Evidence is written to `/tmp/agentstudio-stage09-{baseline,cached,retrieval}.json`; the completion report retains the final observations.
