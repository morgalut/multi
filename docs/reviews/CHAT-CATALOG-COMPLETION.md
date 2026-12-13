# API chat, catalog framing and diagnostic repair

Stage / task ID: owner-reported API-key chat failures and repeated account diagnostics.

Status: **proposed**. Local verification and the authorized host upgrade passed; production account/security gates remain unaccepted.

Base commit / workspace: `8c1f9508c5b6e3e836c6e0221c20c76c94170c5b`, branch `agent-studio-completion`. Development: `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`; publication: `/tmp/agentstudio-publication-review`. Original checkout preserved.

Summary and requirements covered: the 500-model regression reproduced a 252001-byte list against the 57344-byte response budget. Oversized catalog replies blocked selection/refresh. Gemini's generation-method mapping incorrectly required a separate streaming method in discovery. New sessions cleared the selected model and disabled chat despite saved keys. Runtime build0.1.0 and an unconditional fake-broker diagnostic also misidentified the running configuration. These are fixed in0.1.2; saving a key still requires selecting an available model.

Changed paths and key decisions: [exact changed paths/hashes](evidence/chat-catalog-fix/changed-paths.json). Additive protocol v12 provides revision-pinned cached pages,16 models or4 connections, without changing frozen v1–v11 schemas or the64KiB frame cap. Legacy list/probe responses are bounded prefixes; the complete cache remains in the existing database. All UI inventories use the shared catalog client; traversal rejects duplicates/stale revisions and has finite page/count/time budgets. No inference/mutation retry is added. [ADR0024](../adr/0024-bounded-model-catalog.md).

Gemini `generateContent` supports the separate streaming transport; the corrected authored fixture matches [Google's discovery contract](https://ai.google.dev/api/models) and [generation API](https://ai.google.dev/api/generate-content). Choosing an older cached unsupported Gemini result offers an explicit refresh; denial dispatches no probe or selection. New session revalidates the previously selected real model/fallback through the existing binding port; history/approvals start fresh and Fake is never inherited. Unbound chat shows actionable model controls. Redacted diagnostic titles show the error immediately; the existing bounded Activity/journal owners remain unchanged.

Account sign-in remains unavailable because its native/provider gates are unresolved. Opening that settings flow now gives a concise informational API-chat route; technical compatibility evidence stays in Activity. This does not activate account login or convert subscription billing labels into provider authorization. API keys reaching runtime do not prove account/model access or successful inference.

Tests: serial approved-host execution on Linux x64, Node22.22.1, pnpm12.26.0, Rust1.100.1, VS Code1.147.0. Commands ran from the development root with the pinned pnpm directory prepended to PATH.

| Command | Observed result | Evidence |
|---|---|---|
| `node scripts/ci.mjs --checks` | exit0;246 contracts +707 runtime +323 extension tests;112 default Rust tests;41 script regressions; type/lint/schema/fmt/Clippy checks pass | [results](evidence/chat-catalog-fix/checks/index.html) |
| `node scripts/ci.mjs --release` | exit0; two byte-identical packages, archive/license checks pass | [results](evidence/chat-catalog-fix/release/index.html) |
| `node scripts/ci.mjs --desktop` | exit0;13 runtime/native +5 bundled-worker integrations;67 editor tests/11 launches; disposable install/version skips/integrity/uninstall pass | [results](evidence/chat-catalog-fix/desktop/index.html) |
| `node apps/vscode-extension/scripts/install.mjs` | first exit0 installed/verified0.1.2; repeat exit0 skipped;14 installed files retain identical bytes/timestamps | [upgrade](evidence/chat-catalog-fix/user-upgrade.log), [skip](evidence/chat-catalog-fix/user-skip.log), [unchanged](evidence/chat-catalog-fix/user-no-reinstall.json) |

The actual framed worker transports all500 cached models in bounded pages; the client separately reads500 entries in32 calls and refuses repeated/stale pages. Tests cover refresh consent/denial, real-model continuity/Fake exclusion, old-protocol gating, redacted titles, production refusal without a real model, orchestrator/permission/state/analytics regressions and layer interactions.

All final CI phases retained source fingerprint `874b85cbf1702503d9e544109c6b973f7c59ad9a1b1192d3b93f7776d17b87c6` before/after. This report, STATUS and retained evidence were added afterward; executable source did not change. VSIX SHA256 `e4743d7021ad4c2d74eb500ec8171f83e5241aef825d33d43bb9ed17ecdd6ff9` matches the real-profile installation. Running-window activation was not forced; reload once when ready.

Failures analyzed: [pre-fix regression](evidence/chat-catalog-fix/regression-before.log) reproduced the oversized array. The earlier fixture mistakenly used a nonexistent transaction helper; fixed test setup is retained. Sandbox socket failures led to stopping only the owned test run and rerunning on the approved host. A new-test recursive type annotation and an unintended legacy connection-order change were caught by checks, corrected and rerun; [type failure](evidence/chat-catalog-fix/failure-test-type/index.html), [order failure](evidence/chat-catalog-fix/failure-legacy-order/index.html). No failing assertion was removed or restriction weakened.

Security and permission boundaries checked: no new registry/writer/permission engine, no frame-cap increase, no secret serialization, no automatic credential import, no cloud fallback or account activation, no command authority expansion. Original apply still requires exact approval/base verification; PLAN/REVIEWER remain read-only. Installer uses the existing verified newer-version-only path and does not restart editors.

Skipped tests / blockers / unresolved risks:2 live runtime unit cases,3 runtime integration cases and19 native opt-in cases remain skipped/ignored in default suites. No paid inference, real-provider authentication, new model weights or account-login tests ran. Only local Linux x64 is verified. Global UI catalogs above2000 entries fail visibly; individual cached-provider paging is bounded. Traversal's15-second budget is checked between per-RPC deadlines. Old clients see a bounded prefix. Existing diagnostic cards clear on app reload; journal history stays intact. Node's experimental SQLite warning and editor-host development warnings are not evidence of API failure.

Diff and rollback / recovery notes: inspect the review-branch diff and manifest; no DB migration or credential/session deletion. Revert source for recovery; the normal installer refuses downgrades, so deliberate installed-version recovery requires separate action under RECOVERY.md. Raw evidence whitespace is preserved; public files are scanned before publication.

Gate checklist: pass — reproduction, bounded contracts/transport, no-loop guards, refresh consent, session state, unit/native/integration/editor/package/install checks, README and diff review. Not run — live provider inference, other platforms and reloaded owner-window activation. Blocked — production account sign-in/security acceptance.

Next stage (do not start without approval): no dependent stage started; account integration requires its existing mandatory human/provider/native gates.
