# Development guide

Current model setup: production chat requires a configured real API/local model via **⚙ Model settings**. The historical stage descriptions below include fixture behavior. In-process unit fixtures opt into `allowTestModels`; built-worker integration fixtures explicitly pass `--test-models`, and the installed extension only supplies that bootstrap in `ExtensionMode.Test`. It is not a user setting or production fallback. Stage-specific capability comparison and per-task orchestration selection are described in [ADR0022](adr/0022-model-settings-assets.md).

Supported development platform (verified): Linux x64, VS Code 1.147.0 (Electron Node 24.22.1), system Node ≥ 22.13 (tested 22.22.1), Rust 1.100.1 (pinned in `rust-toolchain.toml`).

## Toolchain

- **pnpm 12.26.0** is pinned in `package.json#packageManager`. It is not installed globally; run it through `./scripts/pnpm.sh` (wraps `npx --yes pnpm@12.26.0`). corepack 0.24 cannot launch pnpm 12 on this host.
- Rust via rustup honoring `rust-toolchain.toml`.

## Commands

| Purpose | Command |
|---|---|
| Install (from lockfile) | `./scripts/pnpm.sh install --frozen-lockfile` |
| Build all TS packages + extension bundle | `./scripts/pnpm.sh build` |
| Typecheck | `./scripts/pnpm.sh typecheck` |
| Lint | `./scripts/pnpm.sh lint` |
| Unit tests (TS) | `./scripts/pnpm.sh test` |
| Integration tests (worker process, real SQLite file) | `./scripts/pnpm.sh test:integration` |
| VS Code E2E (opens VS Code windows; no xvfb required if a display exists; builds the native broker, so Linux x64 + Cargo + Bubblewrap are required) | `./scripts/pnpm.sh test:e2e` |
| Fresh-profile VSIX install smoke (packages the VSIX, installs it into a throwaway `--user-data-dir`/`--extensions-dir`, checks the extension list and native SHA-256 digests, deletes the profile) | `./scripts/pnpm.sh test:install` |
| Regenerate JSON Schemas from contracts | `./scripts/pnpm.sh schemas:generate` |
| Rust format / lint / test | `cargo fmt --all -- --check` · `cargo clippy --workspace --all-targets -- -D warnings` · `cargo test --workspace` |
| Dev VSIX with native broker (Linux x64, never published) | `./scripts/pnpm.sh --filter agent-studio-vscode run package` → builds and hashes the native core and shim before packaging `apps/vscode-extension/agent-studio-vscode-linux-x64.vsix` |

## Running the dev extension

1. `./scripts/pnpm.sh install --frozen-lockfile && ./scripts/pnpm.sh build`
2. Install the dev VSIX: `code --install-extension apps/vscode-extension/agent-studio-vscode-linux-x64.vsix`.
3. Open the **Agent Studio** activity bar view. The model is still the offline fake provider. Stage 02 adds a palette command for a JSON argv list; it requires a clean, trusted, single-folder local Git workspace, Linux x64, a verified native package, root-protected Bubblewrap and static BusyBox runtime files, a successful profile probe, and one explicit approval per command. Commands run in a disposable private snapshot with no network or original workspace mount. The runtime provides a limited set of BusyBox applets plus files in the approved snapshot; host `/usr` tools are not exposed. Other environments refuse execution.

## E2E and install tests

`test:e2e` runs five VS Code launches with `@vscode/test-electron` against a throwaway profile under `$TMPDIR/agent-studio-e2e-*` (kept only on failure). It uses `/usr/share/code/code` unless `VSCODE_EXECUTABLE` is set (`VSCODE_EXECUTABLE=download` lets the harness download VS Code).

- Launches 1 and 2 cover the Stage 01 shell and session restore.
- Launch 3 opens a separate clean, committed Git workspace and runs `agentStudio.runIsolatedCommand` through the real runtime worker, native broker and Bubblewrap sandbox. It covers PLAN-mode refusal, approve (BusyBox `printf`/`touch`/`rm`/`cat` inside the scratch snapshot, original workspace byte-for-byte unchanged including `.git`), deny, dismiss, and refusal of untracked or modified workspace content. A test cannot click a modal, so the E2E suite scripts the argv input and the modal answer through `src/scripted-approval.ts`. The extension constructs that hook only when `context.extensionMode === ExtensionMode.Test`, which VS Code sets only for a test runner's `--extensionTestsPath` launch. An installed VSIX runs as `Production`, and the Extension Development Host runs as `Development`. The hook replaces only the clicks. The runtime and native broker still compute the digest, issue the single-use receipt and run the command. The exact approval text is recorded and asserted. If Bubblewrap cannot create namespaces on the host, launch 3 fails rather than skipping.

`test:install` runs `package` and then `scripts/install-smoke.mjs`. The VS Code CLI comes from `$VSCODE_CLI`, then a cached `.vscode-test/vscode-linux-x64-*` download, then `/usr/share/code/bin/code`. Nothing is downloaded. The smoke test verifies `--list-extensions --show-versions`, the installed core and shim SHA-256 against the installed `native/manifest.json` (which must equal the built manifest), and that the binaries are owner-executable and not group- or world-writable. It installs the extension but does not launch it in the fresh profile.

## Repository layout (Stages 01–02)

`packages/contracts` (frozen v1 and additive v2 contracts, frame codec) · `protocols/` (spec, generated JSON Schemas, shared TS/Rust fixtures) · `packages/runtime` (domain, ports, fake model, node:sqlite persistence, fd-3 worker and private safety adapter) · `apps/vscode-extension` (activation, webview view, approval command, output channels, worker launcher) · `crates/native-core` (Rust v1 fake broker plus Linux x64 v2 snapshot, receipt and Bubblewrap execution path).

## Notes

- Dependency install scripts are denied (`allowBuilds` in `pnpm-workspace.yaml`); approve new ones explicitly.
- Keybindings: `ctrl+alt+a` then `p`/`c`/`o`/`r` (modes) or `m` (mode picker); `cmd+alt+a` on macOS. Status bar item opens the picker.
- Runtime DB: VS Code global storage `sessions/<sha256(folder URI)>.db`. The runtime holds SQLite's exclusive lock for its whole lifetime, so exactly one window writes a workspace DB; a second window's runtime exits 75 and the extension explains why. The OS releases the lock when the process dies (no stale locks). Restricted Mode does not start the runtime.
- Compatibility: new events are checked against the 64 KiB frame limit before commit. A database from the old writer can still contain an oversized event that blocks replay with an explicit size error. Preserve that database; lossless recovery is pending [ADR 0009](adr/0009-legacy-event-recovery.md). Cross-connection mutation retries remain disabled pending [ADR 0008](adr/0008-durable-mutation-identity.md).
- Stage 02 limits: one command per native broker instance; only the scratch root is accepted as cwd; command output is capped at 8 KiB by the extension; Linux per-process limits and a verified seccomp deny-list filter are always active; aggregate cgroup limits (256 MiB memory, no swap, 32 tasks, one CPU) are applied through a verified transient `systemd-run --user --scope` when a user systemd manager is available, otherwise their absence is disclosed (ADR 0010). The native broker fsyncs a checksummed evidence journal and a separate head checkpoint inaccessible to the sandbox. This detects sandbox-command tampering but not another same-account process changing both files (ADR 0011, proposed). The development ledger records owner acceptance of Stage 02 and ADR 0011; consult `docs/STATUS.md` for the exact accepted revision.

## Stage 03 model gateway

- Add a provider: run **Agent Studio: Add Model Connection**; the API key goes to VS Code SecretStorage. Then use **Select Model** or **Refresh Models**. The status bar shows the current model and its billing class.
- The default `./scripts/pnpm.sh test` uses fixtures only, with no network. To run the opt-in live test against your own endpoint (one listing call and one completion capped at `AGENTSTUDIO_LIVE_MAX_TOKENS`, default 32):
  `AGENTSTUDIO_LIVE_PROVIDER=ollama AGENTSTUDIO_LIVE_BASE_URL=http://127.0.0.1:11434 AGENTSTUDIO_LIVE_MODEL=qwen3:4b ./scripts/pnpm.sh --filter @agent-studio/runtime exec vitest run --config vitest.config.ts test/live`
  Remote providers also need `AGENTSTUDIO_LIVE_API_KEY`. It is read from the environment only, and that run is billed.


## Stage 04 MCP host (proposed)

Open **MCP Servers** in the Agent Studio activity bar. Use **Add HTTP MCP Server**, **Set MCP Credential**, **Connect MCP Server**, **Classify MCP Tool**, **Configure MCP Server**, **Preview MCP Import**, and **Enable or Disable MCP Server** from the command palette. Import creates disabled entries only. Connecting is explicit; user classifications apply to the exact discovered schema, and server read-only hints never grant authority. Unknown/mutating tools are denied in PLAN/REVIEWER; permitted Manual calls show an exact request digest and require approval. Model tool support must be established before definitions are sent.

For local STDIO servers, preview/import a command and use **Configure MCP Server** to declare exact regular-file mounts under `/tools/...`, argv using sandbox paths, optional credential references and optional `snapshot_read_only` workspace access. The native profile is Linux x64 only, denies network, and requires a new approval per launch. It does not automatically expose host interpreter directories. Local channels have a five-minute lifetime and bounded input/output; reconnect explicitly after a limit is reached. The disposable Rust fixture is built with `cargo build --workspace --examples --bins --locked --offline` and is never packaged.

Choose OAuth when adding an HTTP server. If its authorization server uses another host, explicitly add that host to `transport.allowedHosts` in **Configure MCP Server**. **Sign In to MCP Server** requests permission before opening the browser. Supported public-client servers use SDK PKCE, issuer checks and dynamic client registration. **Refresh MCP Sign-In** refreshes explicitly. Tokens are isolated from model credentials in SecretStorage. Neither sign-in nor refresh retries a previous tool call or automatically reconnects. Other registration mechanisms and callback schemes beyond `vscode`/`vscode-insiders` are currently unsupported.

Launch 4 tests model switching; launch 5 tests the MCP manager, exact tool approval, dismissal/denial, PLAN-mode restrictions and secret separation with local mock endpoints and the real native broker. Only Test-mode UI answers are scripted; policy and dispatch remain real. For actual native STDIO integration after building the fixture and contracts, run from `packages/runtime`:

```sh
AGENTSTUDIO_NATIVE_MCP=1 ../../node_modules/.bin/vitest run --config vitest.integration.config.ts test/integration/mcp-stdio-native.test.ts
```

This requires a host that permits private process sockets and verified Bubblewrap namespaces. Unit OAuth tests use mocked metadata/token endpoints; real account sign-in/browser callback and non-Linux execution are not claimed. See [the Stage 04 completion report](reviews/STAGE-04-COMPLETION-REPORT.md) for exact checks and candidate hashes. No Stage 05 implementation begins before the Stage 04 gate is accepted.

## Stage 05 patch review (proposed candidate)

The Stage 04 gate was accepted as recorded in STATUS.md. Patch review uses runtime protocol v5 and the existing native broker on a trusted, clean, local Linux x64 Git workspace. Disconnect MCP servers before opening patch review; the initial broker owns one exclusive scratch/review lease.

Use these Agent Studio commands from the Command Palette:

1. **Draft File Change** opens an untitled editor for a portable workspace-relative path. Edit that draft; original files remain untouched. One draft is supported at a time. A revision of the current patch preserves all its other changed paths.
2. **Submit Draft for Review** captures the complete scratch diff as an immutable revision and reserves mandatory verification. **Open Patch Diff** opens old/new immutable virtual documents in the native VS Code diff editor.
3. Select lines on either diff side and run **Add Line Review Comment**. Native comment threads retain feedback. **Request Patch Changes**, then revise and submit another draft. **Resolve Review Comment** requires an explicit reason; ambiguous/missing anchors remain outdated/blocking until resolved. Feedback recovered after a failed metadata save is conservatively outdated/blocking.
4. **Run Patch Verification** asks for a JSON argv array and exact command approval. Only completed native sandbox execution against the exact revision provides evidence. The existing minimal sandbox runtime is retained; host package managers, compiler installations, project dependencies and arbitrary interpreters are not automatically mounted. Unsupported verification commands fail closed. The E2E `/bin/true` command tests approval plumbing; it does not verify an arbitrary project's behavior.
5. **Approve and Apply Patch** presents the full changed-path/hash/base/review identity and requires manual confirmation even in Auto. Save or explicitly discard user edits yourself before applying; the extension does neither. Source document/version, workspace, runtime, session or policy changes during the modal or receipt invalidate the operation.

After restart, open the revision again. **Roll Back Patch** and **Finalize Interrupted Patch** require their own exact approvals. Finalize only confirms an already complete approved filesystem result; it does not continue missing operations. Rollback refuses unexpected target/staging bytes. If recovery reports drift, preserve source, staging files and private backups and reconcile the unexpected edits before requesting another action. Do not reset/clean the workspace or blindly retry an uncertain mutation. Dismissing an untouched rollback preparation abandons only private metadata. **Release Patch Review** closes its exclusive lease once any draft is closed or submitted.

Current bounds: UTF-8 text changes up to 16 KiB per side, 64 changed files, 256 KiB aggregate changed content and 128 immutable revisions per native store. Paths are restricted ASCII; binary/symlink/special-file/secret-path changes, new directories, renames and mode changes are unsupported. Existing ordinary file permissions are preserved. The UI edits one file draft at a time and carries the parent revision's full diff; native fixtures cover additions/deletions, but there is no dedicated delete-file command. Old revisions/comments, source backups and transaction history are retained; automatic retention cleanup is not implemented.

The sixth E2E launch is the Stage 05 product test: untitled draft, native diff and line thread, correction/remap, explicit resolution, exact-revision verification, dirty-buffer refusal, dismissed/approved apply, restart and denied/approved rollback against a disposable Git fixture. Native fixtures inject interruption between operations and test drift-safe recovery; they do not simulate physical power loss. See [ADR 0014](adr/0014-patch-review-gateway.md) and the [completion report](reviews/STAGE-05-COMPLETION-REPORT.md). Phase 06 implementation remains gated on human security acceptance.

## Stage 06 PLAN/CODE workflow (proposed candidate)

The owner accepted Phase 05 and ADR 0014 before this implementation. In a trusted clean local Linux x64 Git workspace, leave the built-in offline fake model selected for a deterministic workflow, or explicitly select a configured model using the existing model controls. This phase's full workflow gate uses the real fake-provider adapter and native broker; live cloud/local-model workflow quality is not claimed as verified.

1. In PLAN, run **Create Implementation Plan**. Enter the task, a JSON array of 1–8 file paths, and acceptance criteria. Only those bounded files and retained in-scope correction comments enter the context packet. **Review Implementation Plan** opens an immutable native virtual document. Planning cannot edit scratch or source.
2. Switch to CODE, then **Approve Implementation Plan**. The modal binds the exact plan, base, model/configuration, scope, criteria, budgets and current policy. Plan approval does not approve generated bytes or original apply. Mode/model/configuration/base changes require a fresh plan or assessment, not an expanded old permission.
3. **Run Approved Plan** performs at most three bounded text-JSON edit rounds over the existing gateway. It accumulates validated edits virtually. **Review and Approve Scratch Edits** shows the exact complete generated batch and requires another human approval, including in Auto. Dismissing it performs no scratch writes. The accepted batch then enters the existing native scratch/capture gateway and reserves fresh mandatory test identities.
4. **Review Workflow Patch** opens the same Phase 05 diff/comment controls. Run approved verification, leave inline feedback, request changes and create a correction plan. That plan retains the selected task's patch, complete changed-file scope and human feedback. The model cannot resolve feedback. Re-running a plan that already captured a patch is refused; create a linked correction instead. Explicitly resolve comments and use the existing **Approve and Apply Patch** for source changes.
5. **Cancel Workflow Task** stops further dispatch. **Show Workflow Status**, **Show Workflow Task Timeline** and **Reconcile Workflow Task** inspect persisted state. After restart, running work becomes interrupted; reconciliation never replays inference, edits, commands or source apply. Pending generated bytes may be inspected and explicitly assessed again. An unknown scratch outcome requires inspection/new approval. The durable workflow state `review_pending` means handoff to Phase 05; the separate patch state records testing, applied/rolled-back and recovery status.

The initial UI budgets are 32 KiB full serialized context, 4096 output tokens for the planning call, then a separate 4096-token aggregate across code rounds, 30 seconds per planning/code stage, 8 edit operations and 3 rounds. Contract ceilings allow 48 KiB context, 8192 output tokens per stage, 120 seconds, 16 edits and 3 rounds. A file side remains <=16 KiB and the proposed batch JSON <=24 KiB. Unknown output usage consumes the round reservation; unknown monetary cost stays unknown. This phase does not implement the later orchestrator's dollar-budget scheduler. Unsupported or incomplete JSON, stale before-hashes, out-of-scope edits and required context overflow fail before native edits.

The fake provider appends the requested task as a deterministic footer. This exercises contracts, approvals and persistence; it does not measure real model coding quality. Native verification uses the existing minimal sandbox, without automatically mounting project package managers or dependencies. Corrections retain the prior model/base identity; changing model or base requires a new plan lineage, and a new session can start an independent task without inheriting the selected correction lineage. Source snapshots/paths/platform restrictions from Phase 05 still apply.

The seventh editor launch covers PLAN proposal, CODE plan approval, virtual generated edits, separate scratch approval, native diff/comment correction, required verification, explicit source apply and restart. See [proposed ADR 0015](adr/0015-single-model-workflow.md), [Phase 06 completion report](reviews/STAGE-06-COMPLETION-REPORT.md) and STATUS.md. Do not downgrade a migration6 database without a compatible explicit backup/restore procedure.
## Stage 07 standalone reviewer (proposed candidate)

Use the built-in fake model for the offline profile, a trusted clean local Linux x64 Git workspace, and REVIEWER mode. **Review Files**, **Review Selection** and **Review Patch** capture bounded immutable evidence. Selection captures whole lines only; retained review/model context excludes other source lines. The findings tree and **Inspect Finding** show severity, uncertainty, exact citations, verification and human disposition separately. Static candidates are supported observations, not reproduced defects; model candidates remain unverified. Closed files use immutable virtual evidence. Source diagnostics appear only in already-open, clean buffers matching the captured hash.

Accept, reject or dispute a finding with an explicit reason. **Create Correction Plan** requires an accepted current supported finding and PLAN mode. A selection handoff explicitly expands to its whole cited file; a patch handoff preserves the full parent diff. Existing plan, generated-batch, native verification and original-apply approvals remain required. Do not retry an uncertain handoff: inspect retained finding/plan state first.

After applying, explicitly reload clean source buffers if VS Code has not refreshed them, and create your own Git checkpoint before a clean-file **Re-review**. The product never saves/reverts buffers or commits. An immutable patch review is another available scope. Re-review retains prior findings; **Resolve Finding** needs an explicit reason and a fresh completed descendant covering the whole cited path with the finding absent. Absence alone never resolves feedback. **Show Reviewer Memory Policy** reports disabled automatic promotion.

The eighth disposable E2E launch covers read-only Auto review, rejection/acceptance, correction through the existing approvals, apply, human-equivalent reload/checkpoint, re-review, explicit resolution and restart. Its `/bin/true` step verifies approval plumbing, not arbitrary project correctness. Four fixtures and nine authored static labels are narrow conformance examples; mock vectors and the known fake correction do not measure production model quality. See [ADR 0016](adr/0016-readonly-reviewer.md) and the [Stage 07 report](reviews/STAGE-07-COMPLETION-REPORT.md). Stage 08 requires human acceptance of this candidate.

## Stage 08 orchestration (proposed candidate)

Stage07 was accepted as recorded in STATUS.md. In a trusted clean local Linux x64 Git workspace, choose ORCHESTRATOR mode and **Configure Orchestration**. Review the bounded JSON DAG, explicit configured/probed model references, paths, dependencies and budgets. The sample uses `src/a.ts`/`src/b.ts`, two offline fixture writers and a distinct offline judge. Replace paths/instructions deliberately for your own task. On an older profile, explicitly refresh the built-in fake connection if the new fixture IDs are not in its cached model listing.

Capture the proposed plan, inspect the native task tree/immutable evidence and **Approve Orchestration Plan**, then **Start Orchestration**. Approval is required in Auto too. Each worker receives its own declared immutable text workspace and has no command/MCP/filesystem tools. The task tree shows state, chosen role/model, routing reasons, attempts, advisory verdict and usage. Unknown actual cost stays unknown; charged allowances include conservative retained estimates. Optional per-provider limits cap cumulative calls/tokens for this run; they do not discover live account quotas or rolling rate windows.

**Pause Orchestration** stops new dispatch while active calls may finish; **Resume Orchestration** rechecks pins. **Cancel Orchestration** aborts active calls and prevents new work; final cancellation follows settlement, so inspect task states and the stop reason while pending. Restart supports evidence inspection rather than replay of interrupted work. Overlapping writes serialize and conflicting independent proposals fail for explicit reconciliation; there is no automatic conflict resolver or last-writer-wins merge.

After the independent advisory judge accepts, inspect and **Approve Merged Orchestration Edits**, then **Integrate Approved Orchestration Scratch**. These exact human decisions materialize a single immutable native patch, with originals untouched. Capture or explicitly release any existing uncaptured scratch proposal first. **Open Orchestration Patch** opens the existing diff UI. Switch explicitly to REVIEWER and **Run Orchestration Reviewer Gate**; only a completed exact whole-patch review with zero findings can attach. No finding override is implemented. Run existing exact-revision verification and switch back to ORCHESTRATOR/CODE before the separate native apply approval. Reopen the patch after mode changes when prompted. User comments and all existing source/dirty-buffer/recovery checks still apply.

The ninth disposable editor launch demonstrates concurrent distinct fake fixture calls, immutable merge, separate plan/batch decisions, mandatory reviewer refusal/attachment, native verification/apply and restart without replay. Fake comment-only edits and an advisory accepting fake judge are conformance fixtures, not real coding quality. `/bin/true` tests authorization plumbing only. See [ADR0017](adr/0017-bounded-orchestration.md), [fixture limits](../fixtures/orchestration/README.md) and the [Stage08 report](reviews/STAGE-08-COMPLETION-REPORT.md). Stage09 requires human acceptance of the completed Stage08 candidate.

For lower-memory verification, run package suites sequentially: `./scripts/pnpm.sh -r --workspace-concurrency=1 run test`. Repository unit configs cap active workers at2 and integration configs at1. Run builds/typechecks/editor tests separately. The ignored native aggregate-memory security test intentionally triggers a cgroup-local OOM in a256MiB sandbox; a corresponding BusyBox/Bubblewrap kill is expected evidence, not an application-wide leak. See [memory review](reviews/STAGE-08-MEMORY-REVIEW.md).

The memory continuation preserves whole completed model-context turns using lazy reverse SQLite reads (20turns/48000characters; explicit scan-budget failure). The chat view bounds raw evidence to512events/1MiB and uses a coalesced bounded display projection, so an active answer remains visible after raw eviction. A visible bounded-view notice identifies omitted display content; full events remain in SQLite. Disposing a controller releases its retained views and ignores late replay responses. These are retained-data bounds, not guaranteed process RSS limits.

## Stage09 context candidate (proposed)

Use **Agent Studio: Preview Context** in a trusted clean local Git workspace. Enter the explicit scope (1–8 files, at most16KiB each), query, required items/whole-file paths and byte/context/output/system budgets. The dialog asks before retaining the selected source locally. This preview does not call a model or modify source. The read-only JSON document contains exact source/snapshot/model identities, excerpts and every inclusion/omission reason. Required labels are data, not instructions that grant authority. Unresolved feedback and full edit-source context in existing writer flows remain intact.

Activity notices explain capture/cache use, required context, included/omitted paths and ranges, overlap/duplicate/budget reasons and stale/overflow refusals. Actual plan/code/orchestrator/model-review calls have a separate preflight notice with complete-message fingerprint, byte count, output reserve, known/unknown model capacity and request ID; `prepared` does not mean completed. **Agent Studio: Workflow Timeline** includes context metadata in the retained session event window. Summaries omit source/query/feedback bodies. Full source is visible only in the explicit preview and retained scoped records; existing session storage/privacy rules still apply. New context events replay after restart; older protocol connections receive a labelled compatibility summary with unchanged event identity/sequence.

**Agent Studio: Clear Context Read Cache** clears that session's in-memory immutable source reuse; it does not delete durable snapshots. A changed base, model configuration/capability version, mode or permission policy requires a new capture. Capture history is limited to16 snapshots/session. Per-snapshot deletion and automatic retrieval-based pruning of production writer prompts are deferred. Use documented project-data deletion/closed-database backup procedures for durable source lifecycle. Do not downgrade a schema9 database in place.

No vector index, embedding provider, Python service or new account is needed. TypeScript6.0.3 is a direct pinned runtime parser dependency and is included in the bundled worker with its existing license notices. The engine refuses an unexpected parser version; engine changes require explicit versioning. The source-read cache caps serialized payloads at1MiB/64 entries and8 pending producers. These limits do not claim a hard process-RSS ceiling. Run work sequentially when investigating memory pressure; command-tool sessions in this environment use `login:false` to avoid the local systemd-cat login hook warnings.

## Stage10 harness compatibility candidate (proposed)

**Agent Studio: External Harness Compatibility** inspects Codex App Server, ACP and Claude Code integration availability. The current build reports all external harnesses disabled, with explicit missing native-containment/mediation checks. It does not launch a process, access an account or change the selected model. Status metadata appears in activity/timeline and replays after restart. Reference protocol version is the tested contract, not installation detection. Existing direct providers continue through the same model gateway.

The offline Codex conformance primitives cover browser account-state transitions, bounded JSONL/RPC, pinned read-only thread/turn parameters, public output/usage, denial of tool/permission/token requests, cancellation and terminal evidence. These are not a production launcher. There is no harness enable flag or Claude subscription login. Do not wire the injected-channel client to a real process/network endpoint without the reviewed native broker integration described in ADR0019. A generic read-only sandbox label, agent mode or approval callback is insufficient.

Run `test/harness-*.test.ts` through the runtime's Vitest configuration for conformance. The E2E runner supports `AS_E2E_PHASES=11` for isolated Stage10 UI diagnostics; without that environment option, all11 launches run sequentially. Protocol version10 is distinct from the unchanged SQLite schema9. Older peers receive explicit harness compatibility summaries; for a full worker downgrade, use the pre-upgrade closed DB backup as unknown new event kinds cannot be parsed by an older worker.
