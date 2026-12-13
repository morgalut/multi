# Stage 08 authored orchestration fixture

`packages/runtime/test/orchestrator-scheduler.test.ts` constructs two immutable files (`a.ts`, `b.ts`), two disjoint fake writers with distinct model IDs and one explicitly distinct fake judge. Every inference receives only its declared files and dependency summaries. These models expose no filesystem, process, MCP, original-write or approval capability. Each writer has its own bounded virtual text workspace based on the captured immutable revision; this is not a Git worktree or a process sandbox. Native materialization remains serial after exact human batch approval.

The timed comparison uses the same three 40 ms mock calls under concurrency 1 and 2, asserts equal final edits, and measures actual elapsed time plus peak simultaneous callbacks. It writes observations to `/tmp/agentstudio-stage08-scheduler-metrics.json`. A single RSS sample is reported, not peak memory or improvement. This proves the fixture's scheduling and result integrity, not provider performance or coding/reviewer quality.

Conformance cases cover invalid/cyclic/deep DAGs; stable order; isolated scopes; read/write overlap serialization and deterministic conflict refusal; dependent rebasing; exact before hashes; independent judge rejection; atomic global and per-connection call/token/cost reservations; unknown-usage reservation consumption; explicit unknown-cost denial; provider and shared local-resource concurrency; bounded explicit-target escalation; pause/resume; cancellation and terminal persistence after all active calls settle. Unknown cost is retained as consumed budget allowance, never asserted actual zero or measured spend. `ledger.calls` counts reserved inference attempts and can include an application preflight rejection before a provider request.

Provider limits are explicit cumulative caps for this run. They do not discover external quota, implement a rolling provider rate window or know another application's usage. A remote rate-limited retry uses bounded abortable backoff; current gateway error normalization does not expose provider Retry-After to this scheduler. Hidden gateway retries/fallback are disabled for orchestration so every application retry obtains a new reservation. Unknown or partially produced failures remain uncertain and are not silently replayed.

Run from `packages/runtime`:

```sh
../../node_modules/.bin/vitest run --config vitest.config.ts test/orchestrator-scheduler.test.ts
```

There are no live endpoints, real credentials or production benchmark claims in this fixture.
