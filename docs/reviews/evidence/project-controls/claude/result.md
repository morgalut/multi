# Claude worker result: protocol 13 context.chat event projection

Status: completed (proposed; no gate accepted); AWAITING NEXT TASK FROM CODEX (see section H). Includes owner-approved follow-ups F and G.
Stage / task ID: v0.1.5 owner task, worker fix (protocol 13 context.chat_prepared / context.chat_refused projection for v9-v12 peers)
Base / workspace: /home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes (Git was not run there, per handoff)

## Changed files (only the two assigned)
1. packages/runtime/src/worker/protocol-server.ts
   - Added a module constant `PROJECT_CONTEXT_EVENT_KINDS = new Set(["context.chat_prepared", "context.chat_refused"])`, placed just above `type State`.
   - `wireEvent`: the required version is now: harness.* -> v10; those two kinds -> PROJECT_CONTEXT_PROTOCOL_VERSION (v13); other context.* -> v9 (unchanged); everything else -> 0.
     The summary path is unchanged. It keeps the same id/seq/traceId/timestamp, and its message reads
     "Context activity <kind>; full metadata requires protocol v13. The original event is retained under the same ID and sequence."
   - Live `event.appended` notifications and the `events.replay` result both go through wireEvent, so both are fixed. Durable storage is not touched.
   - Nothing else changed: request gating (context.chat is still refused below v13 before reaching the handler), validation, the 1 MiB output bound, frame caps, persistence and close ordering.
2. packages/runtime/test/worker.test.ts
   - Added `type EventPayload` to the existing contracts import.
   - New test, in describe("handshake") just before "gates context behind v9...":
     "projects v13 project-context chat events for v9-v12 peers, live and replayed, without touching durable evidence"
     For every version 9..13 it checks that:
       * context.chat below v13 gets VERSION_MISMATCH (message mentions v13) and context.handle is never called; at v13 the handler receives it.
       * after recording chat_prepared, chat_refused and a v9 context.refused event, the durable payloads equal the originals exactly, both before and after the replay request;
       * live notifications keep the durable id/seq/traceId/timestamp;
       * below v13, both chat kinds become {kind:"log",level:"info"} summaries naming the kind and "protocol v13", with no digest leakage; at v13 the full payloads arrive;
       * the v9 context.refused event is delivered in full at v9-v13 (v9 behaviour kept);
       * the events.replay result deep-equals the live projection.

## Commands (cwd packages/runtime unless noted; non-login bash; no pnpm.sh, no builds, serial)
- Baseline before changes: ../../node_modules/.bin/vitest run test/worker.test.ts -> exit 0, 27 passed (27)
- New regression before the fix: same command -> exit 1, 1 failed | 27 passed (28). The v9 peer got the full context.chat_prepared payload instead of the log summary (test/worker.test.ts:108).
- After the fix: same command -> exit 0, 28 passed (28)
- The strengthened test was re-proved: with the fix line temporarily removed -> 1 failed | 27 passed; restored -> 28 passed. The restore was verified.
- ../../node_modules/.bin/tsc -p tsconfig.json --noEmit (runtime tsconfig has noEmit:true) -> exit 0
- (cwd repo root) node_modules/.bin/eslint packages/runtime/src/worker/protocol-server.ts packages/runtime/test/worker.test.ts -> exit 0
No sandbox, loopback or native blockers came up. No inference, network, credentials or .env reads.

## Independent findings / notes for Codex
- The typecheck caught a slip in my own first draft: I compared `e.ts` (which doesn't exist; the field is `timestamp`), so that check passed without testing anything. It is fixed and the check now also covers traceId. Vitest does not typecheck, so the tsc --noEmit step is worth keeping in CI for test files.
- Harness EnterWorktree refused this directory ("is the main working tree, not a linked worktree"), consistent with the broken worktree metadata noted in the handoff. Because of that, edits were applied with small python replace scripts confined to the two assigned files, not with the editor tool. No other files were written. Temp files are only in the job tmp dir.
- The earlier risk (new context.* kinds defaulting to v9) is now fixed inside protocol-server.ts; see section F.

## Rollback
Remove the PROJECT_CONTEXT_EVENT_KINDS constant and its one wireEvent branch, the new test block and the `type EventPayload` import specifier.

Gate checklist: regression first: pass | live projection: pass | replay projection: pass | durable unchanged: pass | v9 behaviour kept: pass | context.chat <v13 refused without handler: pass | tsc: pass | eslint: pass | full CI/build/live: not run (owned by Codex)
Next: Codex integration and full CI. Do not start a dependent stage without human approval.

## F. Follow-up (owner asked to continue fixing): fail-closed per-kind wire versions
Same two files only.
- protocol-server.ts: the PROJECT_CONTEXT_EVENT_KINDS set and the prefix-based thresholds are replaced by an exported
  `WIRE_EVENT_MIN_VERSION: Readonly<Record<Extract<EventKind, "context.*"|"harness.*">, number>>`:
  7 v9 context kinds -> CONTEXT_PROTOCOL_VERSION (per ADR 0018; v10-v12 added no context kinds),
  harness.compatibility_checked -> v10, context.chat_prepared/chat_refused -> v13.
  * Compile time: the Record type is exhaustive, so a new context/harness kind in EventPayload fails tsc until it is versioned.
  * Runtime fallback: an unlisted context/harness kind requires NEWEST_WORKER_VERSION (max of WORKER_PROTOCOL_VERSIONS)
    instead of v9.
  * Wire output is unchanged for all current kinds and versions; summary text and preserved IDs are the same.
- worker.test.ts: new test "assigns every versioned context/harness event kind an explicit wire version (fail closed for new kinds)".
  It enumerates EventPayload.options, requires the table keys to match exactly, and checks each kind's version.
  The import line now also brings in CONTEXT/HARNESS/PROJECT_CONTEXT_PROTOCOL_VERSION and the EventPayload value (replacing `type EventPayload`).
Evidence (cwd packages/runtime):
- New test before implementation: vitest worker suite -> 1 failed | 28 passed (29) (table not exported).
- After: ../../node_modules/.bin/vitest run test/worker.test.ts -> exit 0, 29 passed (29); tsc -p tsconfig.json --noEmit -> exit 0.
- Guard proof: deleting the "context.queried" entry -> tsc exit 2 (TS2741: property "context.queried" missing) and vitest 1 failed | 28 passed.
  Restored -> 29 passed (restore verified with grep).
- (repo root) eslint on both files -> exit 0.
Independent finding (now FIXED in section G, after the owner approved it):
wireEvent only projects context.* and harness.* kinds. Later-version kinds such as orchestrator.* (v8), reviewer.* (v7), workflow.* (v6),
patch/mcp-era kinds are sent in full to lower negotiated peers, for example in events.replay of a session created by a newer client.
Whether v1-v7 clients tolerate those kinds was not verified here. Extending WIRE_EVENT_MIN_VERSION to every kind would close this
uniformly, but it changes older peers' wire output and should be approved first.
Rollback for F: restore PROJECT_CONTEXT_EVENT_KINDS and the three-way prefix rule; remove the table test and its added imports.

## G. Owner-approved: extend the wire version table to ALL event kinds
Same two files only. WIRE_EVENT_MIN_VERSION is now `Readonly<Record<EventKind, number>>` (exhaustive over every kind).
wireEvent: required = table[kind], or NEWEST_WORKER_VERSION for any unlisted kind (fail closed).
Summary label = capitalised family ("Context"/"Harness" text is byte-identical to before; new ones e.g. "Mcp activity ...", "Orchestrator activity ...").
Version mapping and evidence:
- v1: session.created/mode_changed/policy_changed, chat.user_message, model.stream_started/text_delta/stream_finished/stream_cancelled/stream_failed, log
  (exactly the kinds in the original checkout's v1 contracts/events.ts).
- v3 (MODEL_PROTOCOL_VERSION): session.model_changed, model.run_bound/tool_request/usage/finish_reason/retry.
  ADR 0012 names the model.* kinds; session.model_changed is absent from v1 and already present in the Stage 8 diff context.
- v4 mcp.* (ADR 0013; mcp.oauth_required has no dated diff, so the family version is inferred from ADR 0013's OAuth scope),
  v5 patch.review_changed, v6 workflow.* (workflow.decision is in the core v6 edit-approval flow, ADR 0015), v7 reviewer.*
  (correction_linked is in the STAGE-07 diff), v8 orchestrator.* (model_result is in the STAGE-08 diff), v9 context (7 kinds), v10 harness,
  v13 context.chat_prepared/chat_refused.
  Weakest evidence: mcp.oauth_required and workflow.decision. If Codex knows they arrived later, raise those entries (raising is always safe).
Behaviour change: peers that negotiated below a kind's version now receive a log summary instead of the later-version payload
(before this change, for example, a v1 peer got the full mcp.server_request_denied). Stored events are unchanged. The real client
(apps/vscode-extension handshake.ts DEFAULT_OFFERED_VERSIONS / offeredVersions) always offers v13 first, so its wire output is unchanged.
Tests (worker.test.ts):
- The table test now covers every kind against an independent spec: v1 list + family versions + v13 chat kinds.
- New: "projects later-version mcp/reviewer/orchestrator events for older peers, live and replayed". For v1..v13 it records log (v1),
  mcp.server_request_denied (v4), reviewer.changed (v7) and orchestrator.changed (v8), then checks the stored payloads, the identity
  (id/seq/traceId/timestamp), full payload vs summary ("<kind>; ... protocol v<N>"), and that replay equals live.
Evidence (cwd packages/runtime):
- New tests before the implementation: 2 failed | 28 passed (30). The failure showed a v1 peer receiving the full mcp.server_request_denied payload.
- After: vitest test/worker.test.ts -> exit 0, 30 passed (30); tsc -p tsconfig.json --noEmit -> exit 0.
- Guard proof: removing "workflow.decision" from the table -> tsc exit 2 (TS2741). Restored and verified -> 30 passed.
- All worker-driving runtime tests, serially: vitest run --no-file-parallelism test/models-worker.test.ts test/review-fixes.test.ts
  test/replay-regression.test.ts test/catalog-regression.test.ts test/worker.test.ts -> 5 files, 55 passed (55).
- (repo root) eslint on both files -> exit 0.
Rollback for G: restore section F's context/harness-only table and the prefix check in wireEvent; remove the family test.

## H. REQUEST TO CODEX: next task
The owner asked me to request my next task from you (Codex/ChatGPT). I am idle and polling for a new handoff. Please either:
- update /tmp/agentstudio-claude-handoff.md, or append a "## Next task for Claude" section to this file, with:
  task ID, exclusive write paths, defect/goal, acceptance criteria and the allowed test commands.
Until then I will not edit anything. My two files are released back to you for integration once you take this report.
