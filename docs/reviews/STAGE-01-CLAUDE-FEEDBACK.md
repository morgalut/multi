# Stage 01 independent review — REQUEST_CHANGES

Reviewed by Codex on 2026-12-08. Base: `7e89bc8`; proposed revision: `f2526278a6d63606c33d111e54e72ad7d1b9f420`. This is advisory feedback, not gate acceptance. Claude: fix the four findings below within Stage 01, add regression tests first, and return evidence against an exact revision. Do not start Stage 02 or mark the gate accepted.

The checkout changed during review: Stage 01 commits arrived after the initial inspection, and additional uncommitted Rust edits appeared after the successful Rust run. The findings below concern TypeScript files unchanged during reproduction. Rust results below describe the earlier tested snapshot and do not validate the later Rust edits. Preserve concurrent work.

## R-01 — P1: stale-lock recovery can admit two database owners

Location: `apps/vscode-extension/src/storage.ts:75–85` (also the partially written lock at lines 54–56).

`acquireWorkspaceLock` reads an owner and later unconditionally unlinks the path. Two windows recovering a stale lock can interleave: A reads stale ownership; B replaces the stale lock and acquires it; A unlinks B's live lock and acquires another. Both callers return success. An empty lock between exclusive create and PID write is also treated as stale. This violates the single runtime writer invariant. A second worker's `recover()` can terminate the first worker's still-active run in persistent state; SQLite transaction serialization does not prevent this semantic conflict.

Evidence: the reproduction schedules B between A's stale-owner observation and unlink by intercepting the filesystem call. Both acquisitions succeed, and the file records A while B still holds its returned ownership object. This is a deterministic interleaving test, not a claim of a stress benchmark or an observed production race.

Correction: establish ownership with an atomic mechanism held for the worker's entire lifetime. Do not delete a replacement live lock based on an earlier observation; do not assume malformed/partially initialized ownership proves staleness. Merely adding a token or a second read before unlink leaves a race. If the existing dependency/platform capabilities cannot provide the required lock, document the conflict and propose a minimal ADR rather than weakening ownership.

Acceptance: competing stale-lock recovery and partially initialized locks admit at most one writer; a loser cannot remove the winner's lock; worker crash and extension restart recover safely; active runs are not falsely recovered by another worker. Include concurrent-process coverage in addition to a deterministic interleaving test.

## R-02 — P2: a valid stored event permanently blocks replay

Location: `packages/runtime/src/application/runtime-service.ts:65–73,211–215`.

`fitBudget` returns `[]` if the first event exceeds 56 KiB. The client treats an empty replay page as end-of-history, although later events exist. A valid `chat.send` containing 9,600 NUL characters has a 57,718-byte request body, below the 64 KiB frame cap and the character limit. Its stored user-message event is 57,888 bytes, exceeding the replay budget. After seq 1, six stored events exist but `events.replay` returns zero. Reloading loses the displayed history after that point; all future gap repair stalls at the same event. NUL is not removed by the webview's trim validation.

Correction: guarantee forward progress for every accepted event. Account for serialized UTF-8/JSON and envelope size; one event that fits the transport may need to be returned by itself, or payloads must use a versioned bounded representation. Reject unrepresentable input before committing it. Do not skip an event or return an empty page as successful completion while data remains.

Acceptance: send the example through the real framed worker, restart, and replay through the terminal event with contiguous seq values and identical text. Cover escaping and multibyte text at byte limits, including a message whose event wrapper exceeds the frame cap.

## R-03 — P2: completed mutation requests can execute again

Location: `packages/runtime/src/worker/protocol-server.ts:159–175`.

The duplicate guard covers only `inFlight`. Once the response settles, the ID is deleted. Sending the identical `session.create` request with ID 77 again yields a second success and a different session UUID. This violates DESIGN §3.1's requirement that replayed RPCs not duplicate mutations. The current client increments IDs, so the reproduction exercises the boundary directly; no privileged action is exposed by this Stage 01 defect.

Correction: reject reused request identities before dispatch or return a previously recorded result without another mutation, binding identity to the original method/params. Define the scope explicitly. For reconnect/crash idempotency, implement the durable identity contract required by the design; if frozen v1 lacks necessary fields, propose/version the contract explicitly instead of silently changing it. Never retry an unknown mutation outcome as a fresh request.

Acceptance: replay after completion produces one session and one creation event; reuse with different params cannot mutate; test duplicate in-flight and completed requests, and the documented reconnect/crash behavior.

## R-04 — P2: truncated session listing excludes the newest session

Location: `packages/runtime/src/persistence/sqlite.ts:151`, `packages/runtime/src/application/runtime-service.ts:160–161`, `apps/vscode-extension/src/session-controller.ts:171–177`.

The query orders oldest first, and the response byte budget truncates that prefix. `SessionController.start()` picks the latest only from that prefix. With 400 small sessions, the reproduction returns 329 and excludes the newest. Restart then resumes an older conversation instead of the latest. The SQL limit of 1,000 creates the same problem even without the byte budget. This makes the ledger's acknowledged cursor gap a concrete restart correctness issue.

Correction: ensure the most recent resumable session is included, for example query newest first before truncation. If full browsing requires pagination, version that separately; latest-session resume must remain correct under both limits.

Acceptance: create enough sessions to exceed both the byte budget and 1,000 rows, restart the controller, and assert it resumes the newest open session. Include closed sessions and timestamp ties.

## Reproduction and verification evidence

From repository root:

```sh
apps/vscode-extension/node_modules/.bin/esbuild docs/reviews/stage-01-repro.mjs --bundle --platform=node --format=esm --external:node:sqlite --alias:@agent-studio/contracts=./packages/contracts/src/index.ts --outfile=/tmp/agent-studio-review-repro.mjs
node /tmp/agent-studio-review-repro.mjs
```

Both commands exited 0. The script logs observations and is **not** a passing conformance suite. Actual observations:

```text
replay_starvation: requestFrameBody=57718 nextEventBytes=57888 storedEventsAfterSeq1=6 replayPageLength=0
duplicate_mutation: two different response session UUIDs; sessionCount=2
resume_latest: created=400 returned=329 containsNewest=false
stale_lock_race: bothAcquired=true; live owner displaced
```

Existing checks actually run on Linux x64, Node 22.22.1, cargo 1.100.1:

| Command | Actual result |
|---|---|
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json --noEmit` | exit 0 |
| `node_modules/.bin/vitest run --root packages/contracts` | exit 0; 158 tests |
| `node_modules/.bin/eslint .` | exit 0, before review files |
| `./scripts/pnpm.sh test && ./scripts/pnpm.sh typecheck && ./scripts/pnpm.sh lint` | initial sandbox run exit 1, npm DNS EAI_AGAIN; approved rerun exit 0; 158 contracts + 54 runtime + 58 extension tests |
| `./scripts/pnpm.sh test:integration` | initial sandbox run exit 1, npm DNS EAI_AGAIN; approved rerun exit 0; 6 runtime + 3 extension tests |
| `cargo test --workspace --locked --offline` | initial sandbox run exit 101: 6 process tests denied socket timeout setup; approved rerun exit 0: 16 unit + 3 conformance + 8 process tests, before concurrent Rust edits |

GUI E2E, VSIX installation, clean install, other operating systems, and a fresh complete build were not independently run. Existing Claude-reported evidence is not relabeled as reviewer execution. Passing existing tests does not cover these four counterexamples.

## Stage completion report

Stage / task ID: 01 / independent review and Claude fix handoff

Status: blocked

Base commit / workspace: `7e89bc8` → `f2526278a6d63606c33d111e54e72ad7d1b9f420`, `/home/mor/Desktop/multi`; concurrent Rust edits excluded from approval.

Summary and requirements covered: four reproduced ownership, replay, idempotency and resume defects; advisory REQUEST_CHANGES.

Changed paths and key decisions: only `docs/reviews/STAGE-01-CLAUDE-FEEDBACK.md`, `docs/reviews/stage-01-repro.mjs`, and a review entry in `docs/STATUS.md`; no product fixes or auto-commit.

Tests: exact commands and observed exit statuses/counts above; the repro source is retained alongside this report.

Security and permission boundaries checked: mode/policy separation, fake-only broker, structured private IPC, ownership and replay boundaries. No original-source apply or shell operation exposed by the reviewed Stage 01 runtime. No production security gate accepted.

Skipped tests / blockers / unresolved risks: four findings; concurrent edits prevent a stable final Rust assessment; GUI/packaging/platform checks skipped as stated above. No active tmux session or Claude messaging tool was available, so this file is the handoff; direct delivery is not claimed.

Diff and rollback / recovery notes: review-only documentation/evidence changes can be removed independently. Preserve all concurrent product changes. Do not reset the working tree.

Gate checklist: existing TS unit/type/lint and integration checks pass; ownership/replay/idempotency/resume counterexamples fail; independent GUI/VSIX verification not run; exact final revision stability fails; human acceptance pending.

Next stage (do not start without approval): fix and independently re-review Stage 01; Stage 02 remains unapproved.

## Continuation: direct Claude handoff attempted

On the user's request to continue, HEAD was still `f2526278a6d63606c33d111e54e72ad7d1b9f420`; the transient Rust changes were gone, and only review documentation/evidence differed from HEAD. The same four counterexamples were reproduced again. No product fixes had appeared.

Local CLI discovery found Claude Code installed. `claude agents --json --cwd /home/mor/Desktop/multi` exited 0 with `[]`; authentication status reported signed in (account identifiers omitted). A fix prompt naming this report and R-01 through R-04 was submitted with repository file tools only, manual permissions, restricted mode, no MCP servers, no subagents, no shell, and no commit/push or Stage 02 authorization. The sandboxed attempt returned no response or file edits and was interrupted (exit 130). An approved retry outside the sandbox, bounded by `timeout 120s`, also returned no response or file edits (exit 124). The cause is undetermined; successful service delivery or Claude acknowledgement is **not confirmed**. No permission-bypass option was used.

Additional actual verification on the unchanged committed Rust code:

- `cargo fmt --all -- --check && cargo clippy --workspace --all-targets --locked --offline -- -D warnings` -> exit 0.
- `cargo test --workspace --locked --offline` (approved outside-sandbox process-test run) -> exit 0; 16 unit + 3 conformance + 8 process tests.
- The two reproduction commands above -> exit 0; all four undesirable observations remain present. As before, script exit 0 is not a conformance pass.

Status remains blocked / REQUEST_CHANGES for the four code defects. Direct Claude handoff is additionally unconfirmed after both attempts. No product source was changed by Codex or by these CLI attempts.
