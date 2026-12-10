# Stage 01 continuation from Claude's completed branch

Stage / task ID: 01 / finish development build and review fixes

Status: **blocked for stage acceptance**; development artifact built for review. No security gate is self-approved.

Base commit / workspace: `f2526278a6d63606c33d111e54e72ad7d1b9f420`, `/home/mor/Desktop/multi`. Reused Claude's completed fix commit `4fe90ba3574a8d05bbdcb38f8b0243ceb106bc8c` from `worktree-stage01-review-fixes` by applying its file diff to the authorized working copy. Main's HEAD remains unchanged. No merge, commit or push was performed.

## Latest Claude work and continuation scope

Claude completed R-01 through R-04 in a separate worktree, reported checks passing, and left VSIX repackaging unfinished. Its latest background log reports a usage limit on the subsequent request to continue. The worktree was discovered by reading that task's log; main alone did not contain the fixes. Log retrieval initially failed against the local daemon in the sandbox, then succeeded with approved access. Claude's assertions were treated as claims to verify, not gate authorization.

The user explicitly authorized agents and asked for an efficient model. Three scoped `gpt-6.2-sol` agents using medium reasoning worked on disjoint files and performed separate review passes. No comparative accuracy, cost or token-saving benchmark is claimed. Initial supplemental work on main was archived under `/tmp/agent-studio-supplemental-work` when Claude's existing branch was discovered; it was not blindly combined with Claude's patch. Selected nonduplicative regression coverage was retained.

The relevant repository prompts are `prompts/codex/START.md`, `AUDIT.md`, `01.md`, `FIX.md` and `REVIEW.md`. Stage 00 is accepted. Stage 01 is the earliest incomplete gate. Later-stage implementation was not started.

## Summary and requirements covered

| Finding / follow-up | Result and evidence |
|---|---|
| R-01 database ownership | Claude's SQLite lifetime-exclusive owner replaces racy lock-file recovery. The owner survives a refused second opener; process exit releases the OS lock. Same-process, two-process, Electron-worker and restart regressions cover it. The ADR 0006 amendment remains proposed. |
| R-02 new-write replay progress | Transactions reject events that cannot fit both wire wrappers. A representable first event is returned even above the soft page budget. Exact 64 KiB, cap-plus-one, escaping, multibyte, framed transport and restart cases are covered. |
| R-02 provider failure | Independent review reproduced an oversized provider diagnostic leaving a run stuck. The typed frame guard now rolls back that terminal transaction and records a bounded failure diagnostic with the same provider error code; session state returns to active. |
| R-03 request replay | Reused IDs are rejected before dispatch with bounded replay tracking. Distinct out-of-order IDs remain valid under v1, correcting Claude's unversioned monotonic-ID requirement. Gap filling compacts the tracked prefix; capacity exhaustion fails closed. |
| R-03 unknown outcomes | Timeout, disconnect, ambiguous send failure and invalid success results for mutations report `UNKNOWN_OUTCOME`, with visible guidance to check committed state. No pending mutation is automatically resent. A reopen/read regression checks one session and one creation event after losing the reply. |
| R-03 rejected outgoing frame | Independent review found that a local oversize rejection consumed an unsent ID. Exact shared-codec preflight now rejects it before consuming an ID or creating a timer. Ambiguous transport failure closes the connection without reusing its ID. |
| R-04 latest-session resume | Runtime ordering puts open sessions first and newest first, using insertion order for timestamp ties. The controller consumes that order. Tests cover response-byte truncation, more than 1,000 rows, timestamp ties, restart and 1,100 newer closed sessions. |
| Node compatibility | Removed a newer SQLite transaction getter introduced only for testing. The post-commit observer proves visibility using a fresh read transaction without raising the declared Node floor. |

New regressions were observed failing before the respective supplemental fixes. Agent targeted-run evidence: replay exact-boundary cases passed while the oversized-provider case failed; request compatibility and invalid-result cases failed before changes; the two outgoing-frame/send-failure tests failed before the final client fix. Intermediate runs overlapping another agent's unfinished R-03 edit were recorded as failures, not final validation passes.

## Tests and artifact

Final verification used Linux x64, system Node 22.22.1, cargo 1.100.1 and VS Code 1.147.0 / Electron Node 24.22.1. Commands were run on the combined working-copy source after the final client correction. The source identity is the 105-file [source manifest](STAGE-01-SOURCE-MANIFEST.sha256), SHA-256 `a4ba1a67d35ad4eccce536cf10232cb1ff356de746759a2ce21db07192c6a343`. It covers tracked and new source/tests/configuration, excluding generated build output and review prose.

| Exact command | Observed exit status / counts |
|---|---|
| `./scripts/pnpm.sh build` | 0; contracts, runtime and extension bundles built |
| `./scripts/pnpm.sh typecheck` | 0; all three workspaces and included tests |
| `./scripts/pnpm.sh lint` | 0 |
| `./scripts/pnpm.sh test` | 0; 158 contracts + 73 runtime + 64 extension = **295 passed** |
| `./scripts/pnpm.sh test:integration` | 0; 7 runtime process + 4 Electron-worker = **11 passed** |
| `./scripts/pnpm.sh test:e2e` | 0; two isolated VS Code launches, **9 + 1 passed**, including persistent relaunch |
| `./scripts/pnpm.sh --filter agent-studio-vscode run package` | 0; 8 archive entries, **365,757 bytes** |
| `cargo fmt --all -- --check && cargo clippy --workspace --all-targets --locked --offline -- -D warnings` | 0 |
| `cargo test --workspace --locked --offline` | 0; 16 unit + 3 conformance + 8 process = **27 passed** |
| `sha256sum --check --quiet docs/reviews/STAGE-01-SOURCE-MANIFEST.sha256` | 0; final sources match the manifest |
| `git diff --check` | 0 |

The final build/type/lint/unit/integration/E2E/package commands ran sequentially in one approved command chain and returned exit 0. Earlier 293-test unit and package results preceded the final outgoing-frame correction and are superseded by the table above. No source changes followed final validation.

Artifact: `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`.

SHA-256: `16d90c08c2d4fb82985de57005649f7236768f7bdae5c3b8e4b220b75b1c8d30`.

Python `zipfile` inspection confirmed that all three packaged JavaScript bundles exactly match the tested build output, and that the archive contains eight entries (exit 0). `python3 /tmp/agent-studio-install-check.py` executed `/usr/bin/code --user-data-dir /tmp/agent-studio-vsix-install-6131q6ou/user --extensions-dir /tmp/agent-studio-vsix-install-6131q6ou/extensions --install-extension /home/mor/Desktop/multi/apps/vscode-extension/agent-studio-vscode-linux-x64.vsix` (exit 0), then the same isolated-profile CLI with `--list-extensions --show-versions` (exit 0). The listing contained `agent-studio-dev.agent-studio-vscode@0.1.0`. This proves installation in a fresh profile; activation/relaunch checks were the separate development-extension E2E suite.

## Security and permission boundaries checked

Mode and policy remain separate; the fake model/broker exposes no privileged command, network or source-apply path. Framing, strict schemas, malformed IPC, startup negotiation, transactional event publication, refusal of a second runtime, interrupted-run recovery, cancellation and reconnect reads remain under test. v1 schemas are unchanged. The runtime remains the single event-store writer. No second policy engine, model registry or event pipeline was introduced.

Build/test commands used existing dependencies. Approved outside-sandbox runs were needed for the pinned pnpm launcher, process socket checks and isolated VS Code GUI tests; no permission bypass flag was used. Product behavior was not relaxed to make tests pass.

## Skipped tests, blockers and unresolved risks

- **Legacy oversized events remain blocked.** A seeded old-writer row from a 65,398-byte request returns `INTERNAL / response exceeds frame size cap`; both stored rows remain intact. New guards do not retroactively repair immutable history. [ADR 0009](../adr/0009-legacy-event-recovery.md) proposes negotiated lossless recovery; no silent truncation, skip or database replacement was implemented.
- **Durable cross-connection mutation identity is not implemented.** v1 does not automatically retry uncertain writes. [ADR 0008](../adr/0008-durable-mutation-identity.md) proposes the versioned durable-key contract required before that functionality proceeds.
- SQLite exclusive ownership also blocks external readers. The [ADR 0006 amendment](../adr/0006-storage.md) remains proposed. Verification is Linux x64 on local storage; network filesystems, Windows, macOS, Remote/WSL and the minimum declared Node/VS Code versions were not independently verified.
- GUI E2E checks behavior and webview readiness, not visual pixel correctness. No publication, user-profile installation or distribution approval was performed.

Legacy probe command (exit 0 means the observation was logged, not that compatibility passed):

```sh
apps/vscode-extension/node_modules/.bin/esbuild docs/reviews/legacy-frame-probe.mjs --bundle --platform=node --format=esm --external:node:sqlite --alias:@agent-studio/contracts=./packages/contracts/src/index.ts --outfile=/tmp/agent-studio-legacy-probe.mjs
node /tmp/agent-studio-legacy-probe.mjs
```

Observed: `acceptedLegacyRequestBodyBytes=65398`, replay error `INTERNAL / response exceeds frame size cap`, `storedEventCount=2`. Probe build, execution and scoped lint exited 0.

## Diff and rollback / recovery notes

Claude's original worktree and commit remain intact. Existing review documents and status notes were preserved. The working-copy patch is uncommitted and can be reviewed against the base; retain untracked tests, ADRs and reports with the diff. Reversing it must preserve user changes and stored databases; no destructive Git reset or database cleanup was used. The development VSIX can be replaced by a previously reviewed artifact without deleting session data; an older worker must never be run concurrently against the same database.

## Gate checklist

- Foundation build, type/lint, schema and runtime tests: see final actual results below.
- Installable development extension, fake stream, mode controls, persisted relaunch: see packaging/E2E evidence below.
- New-write ownership/replay/duplicate-request protection: covered by conformance and integration regressions.
- Lossless legacy oversized-event replay: **fail / blocked**, preserved data and explicit error.
- Durable cross-connection mutation retries: **not implemented / blocked**, versioned decision pending.
- Human acceptance of Stage 01 and proposed ADRs: **pending**.

Next stage (do not start without approval): review this patch, decide the compatibility and versioned-contract proposals, and accept the Stage 01 gate. Stage 02 remains unstarted under AGENTS.md's requirement: “Do not proceed to dependent stage until prior gates are accepted.”

## Changed paths and key decisions

All changed and new paths relative to main HEAD at final inspection (includes the preserved earlier review files):

- `apps/vscode-extension/src/rpc-client.ts`
- `apps/vscode-extension/src/session-controller.ts`
- `apps/vscode-extension/src/storage.ts`
- `apps/vscode-extension/src/studio.ts`
- `apps/vscode-extension/src/worker-launcher.ts`
- `apps/vscode-extension/test/integration/worker-bundle.test.ts`
- `apps/vscode-extension/test/unit/helpers.ts`
- `apps/vscode-extension/test/unit/rpc-client.test.ts`
- `apps/vscode-extension/test/unit/session-controller.test.ts`
- `apps/vscode-extension/test/unit/storage.test.ts`
- `docs/DEVELOPMENT.md`
- `docs/STATUS.md`
- `docs/adr/0006-storage.md`
- `docs/adr/0008-durable-mutation-identity.md`
- `docs/adr/0009-legacy-event-recovery.md`
- `docs/adr/README.md`
- `docs/reviews/STAGE-01-CLAUDE-FEEDBACK.md`
- `docs/reviews/STAGE-01-CODEX-CONTINUATION.md`
- `docs/reviews/STAGE-01-FIX-REPORT.md`
- `docs/reviews/STAGE-01-SOURCE-MANIFEST.sha256`
- `docs/reviews/legacy-frame-probe.mjs`
- `docs/reviews/stage-01-repro.mjs`
- `packages/runtime/src/application/runtime-service.ts`
- `packages/runtime/src/persistence/sqlite.ts`
- `packages/runtime/src/worker/main.ts`
- `packages/runtime/src/worker/protocol-server.ts`
- `packages/runtime/test/integration/worker-process.test.ts`
- `packages/runtime/test/persistence.test.ts`
- `packages/runtime/test/replay-regression.test.ts`
- `packages/runtime/test/review-fixes.test.ts`
- `packages/runtime/test/service.test.ts`
- `packages/runtime/test/worker.test.ts`
- `protocols/README.md`

Generated artifact (Git-ignored): `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`. No Rust source, lockfiles or dependency versions changed in this continuation.
