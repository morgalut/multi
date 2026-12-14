# API keys available across projects — 0.1.9

Stage / task ID: API-KEYS-019.

Status: **proposed / verified and installed**. Human production security acceptance remains separate.

Base commit / workspace: `f198151cf19b273a33ce22eb9fa84b042653d571`, `agent-studio-completion`. Authorized implementation: `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication: `/tmp/agentstudio-publication-review`. Original checkout preserved.

Summary and requirements covered: the owner explicitly requested a saved key across all projects. A keyed provider connection is now saved once in VS Code SecretStorage and made available in other trusted projects in the same installation. Actual key bytes remain under their existing secure credential references. Connection metadata is stored separately, one versioned entry per UUID; it contains no key bytes. Existing saved keys migrate when their original project is opened after updating. New keyless local servers remain project-local. Sharing follows VS Code SecretStorage scope, not a cross-machine sync service. In a new project, Refresh Models and choose a model; no key re-entry is needed.

Changed paths and key decisions: see the [path/hash manifest](evidence/shared-api-keys/changed-files.json) and [ADR0029](../adr/0029-shared-api-connections.md). Settings disclose global key replacement/removal. Workspace databases and their existing model-service writers remain separate. Configuration is imported through existing validated RPC methods; no second registry, database writer, event pipeline, provider adapter, dependency or protocol revision. Per-entry keys avoid a shared array index losing independent concurrent additions. Same-connection edits use ordinary last-writer settings semantics. Tombstones prevent an old project from resurrecting a removed shared connection. Missing/deleted secrets clear old runtime credentials. Identical metadata imports ignore workspace-local createdAt and do not repeatedly invalidate cached models.

Refresh events coalesce. A key change during a refresh permits one catch-up pass, with two passes maximum; unknown failures are not retried. Chat Send and direct edits refresh before dispatch. Configuration sharing never probes providers or sends project contents automatically. Each project keeps its chosen model, conversations, context, workspace trust, execution policy and command/source approvals. A shared provider retains its existing endpoint, allowlist, billing and data policy. Running network requests cannot be recalled and work is never replayed. Removed bound connections fail visibly until another model is selected.

Tests: all three serial gates exited0 against unchanged public-input fingerprint `5b895f01a66165aea5068dc4b006343f85666aa52f72472a0682dc5bba5100ed`:

| Command from repository root | Observed result | Evidence |
|---|---|---|
| `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH node scripts/ci.mjs --checks` | exit0;263 contracts +803 runtime +604 extension tests;117 Rust;42 helper regressions; build/types/lint/fmt/clippy pass | [checks](evidence/shared-api-keys/checks/index.html) |
| same PATH, `node scripts/ci.mjs --release` | exit0; two identical archives; package verification pass | [release](evidence/shared-api-keys/release/index.html) |
| same PATH, `node scripts/ci.mjs --desktop` | exit0;22 integrations,85 editor tests/13 launches, disposable install/upgrade/skip/uninstall | [desktop](evidence/shared-api-keys/desktop/index.html) |
| `node apps/vscode-extension/test/live/shared-keys-live.mjs` | exit0;12 live checks,2 projects,4 normal editor launches | [actual UI/storage/HTTP result](evidence/shared-api-keys/normal-editor-live.json) |

The live test uses actual normal VS Code settings dialogs, persistent SecretStorage and authenticated loopback HTTP. A saves a synthetic key through the UI; B uses it without a password prompt. B replaces it; reopening A uses the replacement. A explicitly removes the shared connection; B's cached copy is removed and makes no provider request. Sessions are distinct per project and recover their own identities; neither project silently changes its model. All observed provider requests are model-list GETs with zero body bytes. This tests real storage, configuration, credentials and transport, not cloud-model quality. The fixture uses test-only synthetic keys and the basic password-store backend; it is not an OS-keyring security assessment. [Unchanged project files](evidence/shared-api-keys/project-integrity.json).

Nine focused sharing/refresh regressions cover reuse, rotation, deleted-key clearing, deletion tombstones, migration, no sharing of fake/new keyless connections, separate concurrent additions, idempotent imports, malformed/mismatched/oversized metadata, bounded refresh races and unknown persistence outcomes. No raw key bytes occur in connection metadata, logs, prompts or evidence. Secret scan: zero matches for the three private test credentials and zero new credential-shaped values in the changed public inputs; [scan record](evidence/shared-api-keys/secret-scan.json).

Retained failures: the first extension-test runner used in-memory application storage, so it could not verify persistence across launches. Normal editor launches replaced it. Early UI automation needed a bounded workbench wait and real key codes; an abrupt browser close was replaced by VS Code's normal Quit. The final normal test passed. [Failure records](evidence/shared-api-keys/retained-live-failures.json). A full suite initially found six older history-recovery fixtures missing SecretStorage.onDidChange; their SDK stub was completed without changing recovery assertions, then passed. [Original failure](evidence/shared-api-keys/retained-unit-failure.log), [targeted recovery/sharing retest](evidence/shared-api-keys/shared-fixture-after.log). Failures were not relabelled as successes.

Security and permission boundaries checked: stable connection/ref identity; provider/host/data-policy preservation; no automatic probes, inference, fallback or model selection; no project contents in model-list requests; independent/restored sessions; deletion removing cached connections and credentials; bounded metadata/refresh work; unsupported or corrupt configuration failing closed; ordinary project trust and exact command/source approvals unchanged. Existing role/state/native suites passed. Report/status/evidence were added after the frozen gates; production package bytes stayed unchanged.

Skipped tests / blockers / unresolved risks: default skips remain2 runtime unit,19 Rust ignored,3 runtime integration and1 extension integration. No real cloud credentials, metered requests, weight downloads, other platforms, remote hosts or OS-keyring security claims in the sharing test. Existing keys require opening their original project once for migration. Runtime connection limits remain; metadata is capped at256 entries and8,192 UTF-16 code units per serialized entry. Corrupt metadata or storage failure blocks sending and displays a diagnostic. Concurrent changes to the same connection are not a cross-process transaction. Unrelated ADR0028/account/native security gates remain unaccepted and disabled.

Diff and rollback / recovery notes: no database schema migration. New profile metadata is additive; raw keys are not copied to project files or rewritten merely to migrate a connection. Explicit user replacement/removal affects all projects using it. Back up application/session data before source rollback and follow [RECOVERY.md](../RECOVERY.md); older versions do not implement sharing. Package SHA256 `48d457ff65168d3cfdc496645b0310bc080b2671dc09867ed78b688e58c544aa` matches reproducible0.1.9 and the owner-profile installed/verified receipt. Repeat updater skipped. [Install](evidence/shared-api-keys/shared-owner-install.log), [repeat](evidence/shared-api-keys/shared-owner-repeat.log). Reload open VS Code windows once; running-owner activation is not claimed. No forced reinstall, downgrade, automatic restart, main push or merge.

Gate checklist:

| Criterion | Result |
|---|---|
| A key reused in B via actual storage/UI/HTTP | pass |
| Rotation reused by A; removal observed by B | pass |
| Sessions and model choices remain separate | pass |
| Bounded synchronization and fail-closed regressions | pass |
| Full checks/release/desktop and reproducible package | pass |
| Exact owner install and repeat skip | pass |
| No private keys in changed public inputs | pass |
| Other platforms, live cloud matrix, human production security acceptance | not run / not accepted |

Next stage (do not start without approval): optional follow-up only; this sharing task is implemented. Existing independent gates remain documented separately.

Independently configured connections/accounts keep their own identities and keys. Sharing a saved connection does not overwrite another saved account or silently change an existing project's model choice; choose the shared connection when reusing it.
