# Stage11 evaluation candidate

Status: proposed. The offline runner supplies authored conformance evidence; the owner also completed the bounded real-code cloud/local experiments recorded below. Human production security gates and broad comparative model recommendations remain separate requirements. The latest observed-results section supersedes earlier budget and local-profile checkpoints; earlier failed attempts remain retained evidence.

Run from `packages/runtime` with the existing installed toolchain:

```sh
../../node_modules/.bin/vitest run --config vitest.config.ts test/evaluation-matrix.test.ts test/evaluation-adversarial.test.ts
```

The matrix test writes `/tmp/agentstudio-stage11-evaluation.json`. Results include the Node/platform/architecture and one process RSS sample (not a peak or per-strategy attribution), seed, repeat index, case/split, explicit equal scheduler budget, proposal correctness, actual scheduler calls, serialized packet input bytes, source reads, fixture workspace-check counts, peak concurrent inference callbacks, conservative ledger charges and observed elapsed milliseconds. Token usage and cost stay null because the fake response supplies no measured token or billing data. Percentiles use nearest rank over the observed rows. Wall-clock measurements are not deterministic and are excluded from the deterministic projection.

`workers/eval/runner.mts` directly exercises the existing scheduler, scoped source cache, SQLite context repository, context packer and static reviewer analyzer. There is no second policy, registry, event pipeline or database owner. The scheduler returns proposals awaiting approval; the evaluator cannot apply original source, launch a model or access credentials. Temporary databases use the existing unit of work and are removed after closing it.

## Scope and controls

The authored proposal corpus contains two calibration and three held-out cases. Oracle output files are read only by the scorer and never enter the inference packet. The fake responder implements the visible append instruction; therefore proposal accuracy measures wiring, not model intelligence. Held-out variants share a simple template and are not independent real-world development tasks. An availability-failure case makes every primary writer unavailable: explicit escalation can use a separately pinned secondary; other strategies retain the failure rather than silently falling back.

All strategies share the same call/token/cost/timeout/concurrency ceilings and maximum two attempts. `single` consolidates the two writes into one task, `sequential` orders two writers, and `parallel` makes them independent. Each retains an explicitly distinct judge. `escalation` adds ordered secondary targets. `shared-context` uses the same parallel DAG and enables scoped source reuse during four fixture capture rounds. `local-only` uses the same fake local adapter and asserts the local policy path; it does not demonstrate performance of an installed local model. Eight uncached versus two cached source loads are observations of the fixture loader. Four workspace checks per row are fixture bookkeeping, not proof of a native security boundary. Context cache savings do not mean production prompt pruning is enabled.

Eight additional authored reviewer cases measure expected syntactic candidates for the four existing rules, including positive and negative variants. They do not reproduce vulnerabilities. The Stage09 calibration and held-out retrieval labels are reused transparently as historical controls; they are not new independent held-out retrieval evidence. Required unresolved feedback remains whole in packed inputs; overflow fails explicitly. Adversarial tests cover changed context identity, stale evidence, feedback overflow, unknown/hidden harness events, forged edit provenance and model-supplied approval authority.

## Initial bounded live plan (historical)

Only the parent integration owner executes live requests after confirming approved credentials, pinned models, explicit egress and remaining authorization. The initial $3 cohort used at most 12 POST requests, 4096 body bytes and 512 output tokens per request, with $0.25 reservations per POST. That initial plan could not cover the full strategy matrix. The owner subsequently authorized another $3 and a separate real-code experiment, documented below; the earlier request/count limits do not describe that later run. `fixtures/evaluation/live-recipe.json` remains the initial advisory recipe, not evidence that its entire matrix ran. Local-only requires an approved installed-local backend, with no cloud substitution. Every canary and failed or ambiguous request remains part of the owner-controlled accounting.

Each live request is bounded to 8192 serialized input bytes and 256 output tokens. Byte limits are not token or price guarantees: preflight must use the provider tokenizer or a conservative verified upper bound and refuse dispatch if the remaining budget cannot cover all approved calls and output reservations. A request timeout does not prove it was unbilled; preserve unknown outcome and stop. Do not retry ambiguous requests, request model discovery automatically, or switch accounts/providers after quota failures. Record pinned provider/model/capability/pricing versions, actual usage when returned, response latency, unknown cost when absent, exact proposal scores and all failures. Keep raw credentials and provider-private reasoning out of artifacts.

Production model recommendations, real comparative latency/cost claims, native isolation certification and release acceptance remain blocked until independently observed evidence and the relevant human gates are complete.

## Observed offline validation

The exact two-file Vitest command above exited 0: 2 files and 6 tests passed in 1.30 seconds on the development host. The matrix produced 60 rows at seed 1101 (five cases × six strategies × two repeats), and a separate seed-1102 double run checked deterministic observable output excluding timing. No API requests were performed by the evaluator. Global typecheck/lint and integration evidence are recorded by the integration owner.

## Owner-run live subset

The integration owner ran corrected canaries for OpenAI and Anthropic: 2/2 exact responses passed with HTTP 200 (`/tmp/agentstudio-paid-1796867579807.json`). A separate arithmetic-boundary/untrusted-comment smoke cohort passed 4/4 responses across the two providers, also HTTP 200 (`/tmp/agentstudio-paid-1796867596801.json`). These tiny prompts exercise provider connectivity and basic response handling; they do not run the six-strategy source/proposal evaluation, establish comparative model quality or certify adversarial security.

At that earlier checkpoint, ten retained POST reservations totaled $2.50, including failed or incompletely observed attempts. The later additional authorization and refined charged-plus-held ledger supersede that snapshot. Successful reports retain provider token counts, observed latencies and costs calculated from configured prices; these are not invoices. Earlier incompletely observed usage remains unknown and retains its hold. The later six-strategy real-code result below is distinct from a broad production benchmark.

## Real-code strategy extension (owner authorized additional $3)

The owner increased the combined authorization to $6. `workers/eval/live-code.mjs` now exposes an inference-injected real-code strategy runner: it receives existing pinned targets and an owner-supplied gateway callback; it cannot read keys, contact providers or launch processes itself. Its two TypeScript source fixtures contain reproducible quantity-clamping and inclusive shipping-threshold defects. Eight authored behavior checks score baseline 5/8. Oracle checks are read only by the scorer, never serialized into model context.

Single, sequential, parallel, escalation and shared-context each run the existing scheduler under identical ceilings. Their healthy-run dispatch totals are 2, 3, 3, 3 and 3 (14 combined). Escalation injects one controlled local availability error before dispatch, then uses the explicitly supplied secondary target; it does not manufacture a paid provider failure. Local-only is recorded not run unless approved installed-local targets and inference are supplied. An invalid response or actual dispatch failure is converted to terminal policy failure to prevent automatic paid retries. The owner retains the cumulative reservation ledger and may enforce stricter request ceilings before dispatch.

Returned edits are integrated only into temporary scratch directories after the existing scheduler validates provenance/judge approval and a bounded AST interpreter passes all eight behavior checks. The interpreter evaluates only pure whitelisted numeric expressions, visits both conditional branches and rejects ambient access, loops, imports, generators and extra statements. It never uses eval, a VM or subprocesses. Each successful scratch directory includes the fixed trusted `behavior.test.mjs` for separate real Node execution through the approved execution environment; AST scores alone are not reported as real Node execution. No original source is applied. Source fixtures and hidden labels remain unchanged.

Offline integration-contract validation command: `node --test packages/runtime/test/live/evaluation-real-code.test.mjs` exited 0 (TAP: one passing file subtest, 449ms). The file contains baseline/scorer, ambient-authority rejection and fourteen fake-dispatch strategy checks. Real provider results and actual scratch Node-test outcomes must be recorded separately by the integration owner; they were not run by this evaluation agent.

## Live diagnosis retention correction

The first real-code provider attempt (`/tmp/agentstudio-real-code-live-1796889233968.json`) observed 14 HTTP-200 requests and five failed scheduler runs. Its original evaluator omitted scheduler/task errors and model verdicts, then scored unchanged baseline files after a failed merge. Those 5/8 row scores therefore do not establish that model-proposed fixes failed behavior checks. The lost responses cannot be reconstructed from request digests; the original rejection cause remains unknown.

The evaluator now retains bounded schema-validated call outputs, task summaries/verdicts/edits, scheduler error and merged edits. `candidateScore` independently scores completed writer proposals; `score` is null until the scheduler reaches waiting_approval. A rejecting judge still prevents scratch creation. A test with correct writer proposals and an explicitly rejecting judge reproduced missing diagnostics before the fix (3 passed, 1 failed), then passed afterward (4/4, direct `node packages/runtime/test/live/evaluation-real-code.test.mjs`, exit 0).

The evaluator judge instruction also explains the existing packet contract: `files` already contains projected proposed text, whose hash differs from `candidateEdits.beforeHash` bound to immutable original source. Deterministic provenance checks remain unchanged; the judge must still reject incorrect semantics or scope. No original-source approval or judge acceptance requirement was weakened. A diagnostic live rerun is separate owner-controlled work.

## Diagnostic cloud success and portable scratch execution

The owner-run diagnostic rerun (`/tmp/agentstudio-real-code-live-1796889620270.json`) reached waiting_approval for all five cloud strategies, with 8/8 candidate and approved behavior checks in each row. The first failed artifact remains evidence; its omitted response content still prevents an established causal diagnosis.

The host Node 22.22.1 build cannot load TypeScript source directly (including its disabled type-stripping feature). `stageRealCodeTests(files)` now validates the exact two declared filenames and all pure AST expressions, transpiles with the existing pinned TypeScript 6.0.3 compiler into `.mjs`, preserves original `.ts` proposals and copies trusted tests importing `.mjs`. It can stage the buggy baseline independently, since an expected failing test must remain reproducible. Staging does not run code or apply originals. Actual scratch behavior tests remain an integration-owner command in the approved execution environment.

A local-only strategy subset can now run without repeating cloud requests: `runLiveCodeEvaluation({strategies:['local-only'],local:{targets,infer}})`. This experiment accepts only the owner-discovered installed Ollama `qwen3:4b` and `qwen3:8b` profiles with local-only policy, one concurrent task/provider/resource and the same call/token/cost ceilings. Actual local inference and memory checks belong to the integration owner; offline mocks do not establish local-model performance.

Latest offline regression command, `node packages/runtime/test/live/evaluation-real-code.test.mjs`, exited 0: 6/6 tests passed. Coverage includes transpiled JavaScript import on the host, baseline preservation, ambient-code rejection, real-code strategy wiring, rejection-diagnostic preservation and a local-only subset with no cloud callback.

An earlier installed-local profile used 4096 context units with 1024 reserved output units and a derived 3072 input allowance. Its capacity regression caught the previous overlarge configuration. The successful later experiment explicitly pins an actual 8192-unit Ollama context, rather than merely changing the scheduler's capacity claim. Its task packet bound remains 4096 bytes, its output bound 1024 tokens, and complete serialized messages are checked separately with no source/feedback truncation. Reports retain actual target capacities, packet bounds and serialized-message bytes. The local judge instruction is concise while full behavior requirements and source remain present.

The first unconstrained installed-local attempt returned HTTP 200 but invalid proposal encoding (an altered beforeHash and a packet echo), so it remains a failed model attempt. `localProposalSchema(packet)` now supplies optional Ollama JSON Schema decoding constraints derived solely from visible packet scope/hashes. It limits summary/text sizes, binds each edit to an existing allowed path/hash, fixes writer verdict to null and allows either judge accept or reject. It contains no expected source, hidden behavior labels or forced successful verdict. Runtime provenance/semantic/approval checks still apply. Constrained decoding is an explicitly different local experimental setting and must be recorded alongside its results; it does not retroactively change the failed attempt. Offline schema regressions passed with the full 7/7 evaluation checks; no actual local inference was performed by this agent.

## Latest owner-observed real-code results

The cloud report `/tmp/agentstudio-real-code-live-1796889620270.json` records five successful strategies using pinned `gpt-6-luna` / `claude-haiku-5-5` targets. The separate local report `/tmp/agentstudio-local-real-code-1796891368197.json` records successful local-only execution using installed `qwen3:4b` writers and a `qwen3:8b` judge, with zero cloud calls. All six reached `waiting_approval`, passed all eight authored behavior checks and left original source unapplied. The unchanged buggy baseline scores 5/8 in the bounded scorer.

| Strategy | Actual inference requests | Behavior score | Separate Node test file |
| --- | ---: | ---: | --- |
| Single | 2 cloud | 8/8 | passed |
| Sequential | 3 cloud | 8/8 | passed |
| Parallel | 3 cloud | 8/8 | passed |
| Escalation | 3 cloud, after controlled local pre-dispatch failure | 8/8 | passed |
| Shared context | 3 cloud | 8/8 | passed |
| Local only | 3 local, 0 cloud | 8/8 | passed |
| Buggy baseline | none | 5/8 | failed as expected |

Actual Node execution is recorded in `/tmp/agentstudio-final-node-baseline.log`, the five `/tmp/agentstudio-final-node-{single,sequential,parallel,escalation,shared-context}.log` files and `/tmp/agentstudio-final-node-local-only.log`. Each successful TAP log reports one passing test file, not eight separately reported TAP tests. The baseline file reports one failure; the eight-check scores above come from the independently recorded behavior scorer. Trusted tests execute transpiled `.mjs` scratch modules while original `.ts` proposals remain preserved. Scratch staging and tests do not apply source or grant original-write approval.

The successful local settings explicitly requested 8192 context units, 1024 output units, four threads, one concurrent task, `think: false`, `keep_alive: 0`, and scoped JSON Schema output. The schema contains visible allowed paths/hashes and shape/size constraints only; no hidden expected implementation or behavior labels enter inference, and the judge can still reject. The configuration is an experimental override and differs from the earlier failed local attempt. `keep_alive: 0` requests unload after inference; it is not a measurement of peak RAM or proof of immediate memory reclamation. The final local row took about 23.56 seconds; the five cloud rows each took about 4.39–6.05 seconds in this one run. These observations do not establish p95 latency, a stable speed ranking or equivalent constrained-decoding conditions across providers.

The owner's combined authorization is $6. At this checkpoint the current ledger reports $1.76555 charged plus held, using conservative 100× configured known-cost charges plus retained unknown-outcome holds. This is budget enforcement, not an invoice or measured actual spend. Older artifact snapshots contain earlier gross reservations and accounting values; they must not be mistaken for the current ledger. The first failed cloud run and failed local attempts remain retained and are not overwritten by the successful reruns. No production model default, generalized quality advantage, security certification or statistically independent benchmark follows from one authored two-function task with eight checks.

## Final frozen-source experiment and observed local failure

Fresh cloud report `/tmp/agentstudio-real-code-live-1796900185972.json`:all five strategies reached waiting_approval and8/8,14 HTTP200 calls through the final gateway. Independent local report `/tmp/agentstudio-local-real-code-1796900225729.json`:7/8 because shippingFee used `>50`;the advisory judge falsely accepted. No passing scratch/source apply. The failed result supersedes no historical evidence;the earlier local8/8 remains a separate checkpoint and does not prove repeatability.

An explicitly separate feedback-assisted correction linked the failed report SHA and disclosed the observed boundary result. Its writer candidate passed8/8 and actual Node execution,but its judge rejected while describing the previous defect. The application did not override that rejection or promote/apply the candidate. Feedback/oracle observations were present in this correction and are explicitly marked;this is not an independent model comparison. Five cloud proposals plus the correct local candidate pass actual Node tests;the buggy baseline and incorrect local proposal fail as expected. [Retained results](reviews/evidence/FINAL-TEST-RESULTS.html),[source/exit/hash proof](reviews/evidence/final-run/real-code/node-proof.json).

Final ledger charged-plus-held$2.10889/$6,52 original reservations,48 completed settlements,four unknown full holds. Known-token charges use100× configured rates and same-provider cohort maxima for ambiguous concurrent mapping;not a provider invoice. No local model default or general quality/speed claim is promoted from this tiny corpus.
