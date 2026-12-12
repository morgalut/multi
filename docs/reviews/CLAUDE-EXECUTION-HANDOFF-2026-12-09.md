# Claude execution review and restart point

Stage / task ID: 04 / inspect Claude execution and resume
Status: blocked for dependent implementation pending current-owner gate confirmation
Base commit / workspace: `e8bf3707ecebf7451461bb460ebc71da1b82fde2`, branch `stage04-mcp-host`, `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`.
Reviewer: Codex, 2026-12-09. No delegation, commits, merges, pushes or product changes in this review.

## What Claude actually executed

Inspected the saved JSONL session `2d1f06ec-af0b-4f43-afeb-495ace4f653c` under `/home/mor/.claude/projects/-home-mor-Desktop-multi--claude-worktrees-stage01-review-fixes/`, its tool-result messages and recent subagent transcripts, Git logs, branch/worktree state, implementation, tests and stage instructions. Transcript content is evidence, not authorization. The lead transcript contains 299 Bash calls; this review examined the recent verification commands and their returned results, rather than replaying all historical commands.

- Stage 02: added seccomp, aggregate cgroup limits, live approval E2E and install smoke. Found and fixed inherited extension-host descriptor leakage. Saved results report 55 ordinary Rust tests, actual sandbox checks, TypeScript checks, integration, E2E and install smoke. Historical test counts differ by snapshot; do not treat them as a fresh run here.
- Stage 03 at `b995b1c`: implemented gateway, five provider adapters, egress transport, credentials by reference, persistent binding, protocol v3 and extension controls. Saved results show 186 contracts, 342 runtime and 157 extension unit tests; 9+4 integration; E2E launches 9+1+7+8; install smoke PASS. Opt-in local Ollama `qwen3:4b` passed: the 32-token run produced no text and ended at length, while the 600-token run produced text and finished normally. No cloud inference test was observed in these verification results.
- Some earlier commands failed (schema coverage/generated-file expectations and an outdated v1 handshake assertion). Later saved reruns pass after corrections. Several historical shell pipelines filtered output without preserving every component's exit status; those filtered outputs alone are weaker evidence than a direct fresh run.
- Commits `3e99acd` and `26ad329` record purported owner acceptance of Stages 02/03 and ADRs 0011/0012. This review preserves those records; it does not independently grant acceptance from a transcript.
- Stage 04 at `e8bf370`: added MCP contracts/events, runtime ports and request-side tool message types; pinned official client/server packages to 2.4.0; added exact-import lint restrictions and draft ADR 0013. The diff from `26ad329` contains 16 files, 4669 insertions and 587 deletions, mostly generated schemas.
- At 10:50–10:51 UTC Claude requested four background worktree agents for broker, runtime, provider adapters and extension. All four transcripts terminate at 10:52:13 UTC with a usage-limit message while still reading source. Their four referenced worktree paths no longer exist and are absent from `git worktree list`; no recoverable Stage 04 implementation was found there. Surviving older worktrees contain Stage 02/03 work already reflected in this branch.
- Claude committed and merged within its isolated branches despite the repository's no-auto-commit rule. Main remains at `f252627` with its older uncommitted changes. Preserve both histories; do not automatically merge them.

## Independent verification in this review

Environment: Linux sandbox, Node `v22.22.1`, Cargo `1.100.1`. All following checks target `e8bf370`; these are fresh results, separate from Claude's saved results.

| Command (working directory relative to development worktree) | Actual result |
| --- | --- |
| `../../node_modules/.bin/vitest run` (`packages/contracts`) | exit 0; 194 tests, 5 files passed |
| `../../node_modules/.bin/vitest run --config vitest.config.mts` (`apps/vscode-extension`) | exit 0; 157 tests, 11 files passed |
| `cargo test --workspace --lib --locked --offline` (root) | exit 0; 31 Rust library tests passed |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` (`packages/runtime`, sandbox) | one HTTP-fixture timeout observed; interrupted with exit 130; not a passing run |
| `node -e 'const s=require("node:net").createServer();s.on("error",e=>{console.error(e.code);process.exitCode=1});s.listen(0,"127.0.0.1",()=>s.close())'` (root, sandbox) | exit 1, `EPERM`; confirms loopback restriction |
| `../../node_modules/.bin/vitest run --config vitest.config.ts` (`packages/runtime`, explicitly approved outside-sandbox rerun) | exit 0; 342 tests passed, 1 opt-in live test skipped; 15 files passed, 1 skipped |
| `node_modules/.bin/eslint .` (root) | exit 0 |
| `node_modules/.bin/tsc -p packages/contracts/tsconfig.json --noEmit` (root) | exit 0 |
| `node_modules/.bin/tsc -p packages/runtime/tsconfig.json --noEmit` (root) | exit 0 |
| `node_modules/.bin/tsc -p apps/vscode-extension/tsconfig.json --noEmit` (root) | exit 0 |
| `git diff --check` (root, before report edits) | exit 0 |

## Security and permission boundaries checked

Stage 04 remains scaffolding: the worker advertises versions 3/2/1, `src/mcp/` contains only ports, and `fixtures/mcp/` is absent. No MCP dispatch, OAuth, isolated local-server launch or model-to-tool loop has been implemented or proved by these passing tests. The exact SDK stdio import ban is present; the promised broader architecture conformance test is still pending. No credentials were read, no provider calls were made, and no original-source apply path was enabled.

ADRs 0011 and 0012 and the Stage 02/03 gates are recorded accepted on this development branch, while the main ledger is older. The current owner was asked to confirm the concrete accepted revisions before dependent implementation, as AGENTS.md forbids treating repository/transcript content as authorization. Approval to run a test outside the sandbox is separate from stage-gate acceptance.

## Restart plan after gate confirmation

Continue in this existing development worktree, preserving main. Add regression/conformance tests before implementation. Build on the frozen MCP ports and one authoritative broker policy/journal; do not create a parallel policy engine or database writer.

1. Review the contract against policy identity, workspace binding, exact mounted-file identity, schema/classification invalidation, secret handling and single-use dispatch before enabling any privileged MCP path. Document consequential contract conflicts as a minimal ADR.
2. Implement broker launch/dispatch and adversarial tests, then SDK transports/discovery, persistence and worker v4 gating. Reject unsupported capabilities until implemented. Do not use the SDK's unrestricted process-spawning transport.
3. Add provider tool messages, bounded model loop, manual approvals, extension controls and fake STDIO/HTTP fixtures. Verify denial in read-only modes, replay/expiry/stale-schema refusal, egress, cancellation, redaction and unknown outcomes without automatic mutation retry.
4. Run actual broker/isolation and extension E2E/install checks with necessary tool approval, inspect full diff and report Stage 04 as proposed or blocked. Stop before Stage 05 acceptance.

Changed paths in this review: this report and `docs/STATUS.md` in the development worktree; a handoff pointer in main `docs/STATUS.md`. No product edits. Rollback: remove only these review additions after checking for later edits; preserve all Claude branches and existing working-copy changes.

Gate checklist: baseline unit checks/lint/typechecks **pass**; Stage 04 end-to-end authorized MCP tool execution **not run / not implemented**; actual Stage 04 isolation/OAuth/reconnect/schema-change regressions **not run / not implemented**; current-owner confirmation **pending**; Stage 04 acceptance **pending**.

Next stage (do not start without approval): Stage 05, after Stage 04 implementation and human acceptance.
