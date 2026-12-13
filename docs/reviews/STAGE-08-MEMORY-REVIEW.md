# Memory review — 2026-12-10

Status: proposed diagnostic findings with two bounded-path fixes implemented and verified by unit suites, full VSCode E2E and package install smoke. The owner reported an application memory-related stop request during Stage08 final verification. The exact application/message remains unidentified; no whole-process memory stability or causal attribution is claimed.

## Observed system event

`journalctl -k --since '2 hours ago' --no-pager -g 'Out of memory|Killed process|oom-kill' -n 20` shows the latest kill at **00:52:41 Asia/Jerusalem**, constrained to `agentstudio-sandbox-632088-24-…scope`. The killed workload was BusyBox PID632337, about261MiB anonymous RSS, and its Bubblewrap supervisors. Earlier matching events at00:29:42 and23:29:14 are also sandbox-local BusyBox/Bubblewrap kills. `journalctl -u systemd-oomd --since '2 hours ago' --no-pager -n 20` returned no entries. This evidence does not show VSCode, the runtime worker or Codex being killed by a host-wide OOM.

This is the expected behavior of `aggregate_memory_limit_kills_allocation_beyond_the_cap` in `crates/native-core/tests/sandbox_security.rs:299`: a disposable `/bin/busybox dd bs=300M` attempts to exceed the sandbox's256MiB aggregate MemoryMax, and the test requires SIGKILL. It then checks a64MiB allocation succeeds. The suite passed12 tests, including the child helper. The security limit was not removed or relaxed. The observed cgroup OOM must not be described as proof of an application leak or host-wide exhaustion. A desktop notification may still have reported the test process termination; the exact alert is needed to establish that connection.

At inspection `/proc/meminfo` reported MemAvailable17050200KiB (about16.3GiB of30GiB total) and `/proc/pressure/memory` showed current avg10/60/300 of0.00. Swap in use was about4.1GiB; historical swap use is not proof of current pressure. A read-only host RSS listing showed the largest Chrome process around1.05GiB, a Rust Analyzer around0.88GiB and a VSCode process around0.81GiB. These are process snapshots, not peaks or ownership of a particular browser tab; shared pages must not be summed as unique application memory.

## Confirmed code risks

1. **Unbounded editor session retention — high priority for long sessions.** `apps/vscode-extension/src/session-controller.ts` retains every committed event in `applied`, including all text deltas, until switching session/controller replacement. `viewState()` rebuilds the complete transcript from that array on each update. The webview receives that full state, rebuilds per-entry JSON signatures and retains all transcript nodes. Consequently runtime event history, reconstructed text, serialized snapshots, signatures and DOM can coexist and grow with session length. Coalescing posts every16ms limits frequency, not retained size. This is a demonstrated unbounded path, but no production heap dump or reported-application crash links it to this alert yet.

2. **Final model-context bounds did not bound construction memory — bounded byte-tail fix implemented.** `sessionHistory` now asks the existing `EventStore` for a descending cursor bounded by 96 KiB of serialized event payloads, then reconstructs complete turns and applies the existing20-turn/48000-character caps. The reader returns ascending events and does not assume a provider's delta count. If the bound begins inside a streamed answer, that incomplete turn is discarded. Durable events remain in SQLite. This bounds materialized history for provider context; it does not bound all other replay callers or prove whole-process memory stability.

3. **Development test-process fan-out — mitigated.** Unit/integration configs had no repository worker limit. Host CPU defaults plus concurrent package suites/builds/editor launches can create avoidable temporary peaks. Prior output reports48 runtime test workers spawned across the suite; that count is not proof all48 were simultaneously resident. Unit configs now cap active workers at2; integration configs at1. The recommended verification command runs packages sequentially. Test isolation, assertions and security limits remain unchanged. No memory-reduction percentage is claimed without a measured peak comparison.

Bounded preview caches (128 orchestration documents, other existing preview caps), the2000-line recent log and64KiB framing are not the primary unbounded paths above. Their caps do not make the entire application memory-bounded. This review did not change runtime history semantics, silently discard feedback, delete session databases, kill user applications or expand Stage09 retrieval work.

## Small bounded reproduction

A separate `node --max-old-space-size=96 --expose-gc --input-type=module` process imported the built `sessionHistory` helper and generated synthetic user/delta/finish events page by page. It did not contact providers or load a real session database:

| Authored turns | Events scanned | Replay calls | Final messages/chars | Observed heap growth |
|---|---:|---:|---|---:|
|200|600|1|40 /40960|314768bytes|
|3000|9000|10|40 /40960|2920824bytes|

This verifies the growing scan/temporary-retention path under a96MiB JavaScript heap ceiling. It is not a production RSS/peak benchmark and does not establish the user's application failure. No further overload or deliberate OOM reproduction was attempted.

## Safe follow-up

Keep package verification sequential: `./scripts/pnpm.sh -r --workspace-concurrency=1 run test`; run builds/typechecks/editor tests separately. Do not rerun the explicit aggregate-memory test merely to investigate this notification: its intentional sandbox-local kill is already verified.

Implemented 2026-12-10: `EventStore.recent` iterates the indexed tail newest-first and retains payloads only up to a 96 KiB byte budget (one event may be returned alone if it exceeds the budget; individual events are already protocol bounded). It reverses those rows to sequence order. Model context drops a first partial turn and retains at most20 complete turns/48000 characters. The extension retains at most512 events in its in-memory controller window, keeps monotonic `lastSeq` separately for live deduplication, and displays a notice that older events remain saved. The current view still has no paging command to retrieve older entries on demand; session switching/restart replays durable events before applying the same memory cap. No event rows or feedback were deleted.

Verification after these changes: workspace `./scripts/pnpm.sh typecheck` exit0; runtime full unit suite exit0 (46 files,557 passed,2 opt-in live skipped); extension full unit suite exit0 (21 files,226 passed); focused model-history suite19 passed, including actual SQLite retrieval of a completed 300-delta short answer; focused controller suite11 passed; ESLint and `git diff --check` exit0. Native VSCode E2E rebuilt and passed all launches; VSIX packaging and approved isolated install smoke passed with matching native hashes. A first typecheck exposed required `historyWindowed` additions in fallback/test fixtures and was corrected. The first retention-test attempt omitted sequence1 and correctly triggered gap repair; the fixture was corrected and passes. No production heap measurement or post-change constrained-heap reproduction is claimed.

## Concurrent incoming change: context-loss regression

During this review, another writer changed `model-context.ts`, `EventStore`/SQLite and later `session-controller.ts` in the shared development worktree. These edits were not authored by this review or the completed Stage08 specialists. They were preserved. A question about the concurrent writer is pending. A source manifest captured during these writes is a development checkpoint, not a coherent reviewed package candidate.

The incoming count-bounded context helper replaced the full scan with `events.recent(sessionId,256)`. **This silently discarded a complete recent turn that fit the48000character context bound.** A small96MiB-bounded subprocess bundled that helper into `/tmp/agentstudio-memory-review-context.mjs`, supplied one user message,300 one-character model deltas and a finish event, and returned:

```json
{"events":302,"requestedEvents":256,"expectedMessages":2,"actualMessages":0,"completeTurnLost":true}
```

This was not a valid whole-turn memory fix: fixed event counts depend on provider chunking, and a short answer can have hundreds of deltas. It was replaced with the byte-bounded cursor and a regression for the same case. The real SQLite store regression now passes, and current source/package identities are recorded in the completion report. No external edits were overwritten or silently adopted into the packaged candidate.

After setting worker caps, the first sequential package run encountered local-socket restrictions in the sandbox and was stopped (exit130). The approved host retry passed contracts223/runtime555(with2live skips)/extension224 =1002 unit tests. Subsequent bounded-history regressions and the full fresh suite results above cover the reproduced302-event context-loss case. This verifies the concrete regression and package integration; it is not a whole-process memory stability gate.

The actual application/message remains an unresolved diagnostic input. Stage08's current source passed the recorded unit, E2E and install checks. This report does not certify long-session memory stability or resolve an unobserved ChatGPT/Codex/browser crash.

## Resolution after owner-authorized sole-agent continuation

The owner explicitly requested checking/killing competing project agents and continuing the build. Internal collaboration showed only root, but host cwd/ancestry inspection found independent project Codex PID681681 and Claude PIDs2225702/2225749 (the latter in the development worktree). Their identities/start times were checked, current-session ancestors excluded, and those three processes plus one child command terminated. Verification reported no matching survivors. Unrelated applications/daemon services were preserved. No new subagents were started.

The preserved incoming fixes were then reviewed and corrected in this session:

- `sessionHistory` now reads a lazy descending SQLite iterator and assembles complete finished turns, retaining at most the existing20turns/48000characters. No event-count or serialized-tail cutoff silently loses a short streamed answer. A deterministic100000-event/64MiB scan-work ceiling fails with BUDGET_EXCEEDED if exhausted. The real1500-delta SQLite regression failed first (empty result), then passed. Additional tests verify60lazy reads for20turns, whole-turn oversize exclusion, failed-run exclusion and explicit scan-budget exhaustion.
- Editor raw retention is bounded by512events and1MiB serialized evidence. A distinct private display projection coalesces text deltas, preserves the active answer/run independently of raw eviction and evicts older completed turns whole. Display bounds are512projection events/256000characters, with a200000character single-answer display ceiling and an explicit window notice. Original/raw SQLite events are never combined, deleted or rewritten.
- The first active-answer and raw-byte regressions failed before correction. Tests now keep all1500displayed streamed characters after raw-window eviction, bound large retained logs, bound completed display turns, and clear retained views on disposal.
- A pending replay response initially refilled disposed memory; the reproduced failure is fixed by refusing event application after disposal. The history notice now updates one persistent DOM element instead of prepending a fresh notice on every render. The latter was established by code review/build, not a claimed browser heap stress measurement.
- Unit concurrency remains capped at2 and integration concurrency at1. Full package suites are run sequentially. After the owner explicitly resumed development, final rebuilt-worker/editor checks were authorized; the deliberate native OOM test was not rerun.

The corrected source passed223contract +560runtime(with2live skips) +230extension =1013unit tests, typechecks, lint and builds. Final stable source/package evidence is recorded in the Stage08 completion report. These controls bound retained view/context data and reduce test fan-out; they are not a hard RSS ceiling for Electron/Node or proof about an unidentified application alert. General durable UI replay remains linear in history length, and RPC replay can transiently materialize a bounded page; deeper retrieval/snapshot optimization remains later-stage work. The initial OS kill remains attributable to the sandbox security test in the inspected logs.

Final process cleanup verification: a further Codex restart PID816455 was stopped with its verified project-only shell launcher PID1824072. Only this session’s Codex ancestor processes45680/2099682 remained. [Process evidence](evidence/STAGE-08-PROCESS-CLEANUP.json).
