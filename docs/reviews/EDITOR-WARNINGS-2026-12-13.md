# Editor warning investigation

Stage / task ID: publish tested version, investigate editor errors/warnings, document installation across environments.

Status: **proposed**. Tested code was pushed first and independently read back from GitHub: branch `agent-studio-completion` at `764fcc6c539d102ad569478cff47ab692c0ba474`; `main` remained `5b52ba9fa91765f5509fc9f14639d4021c627bf2`. [Published baseline](https://github.com/morgalut/multi/tree/764fcc6c539d102ad569478cff47ab692c0ba474). Hosted [check/release run49152911558](https://github.com/morgalut/multi/actions/runs/49152911558) and run49152665182 both completed successfully for that commit. No merge or production security acceptance.

Base commit / workspace: investigation and documentation in the authorized development copy `.claude/worktrees/stage01-review-fixes`; publication copy `/tmp/agentstudio-publication-review`. No application source, original checkout, user settings or installed editor files were changed during this investigation.

## Findings

The original release/integration failures were outer execution-environment restrictions. In the command sandbox, the inherited protocol socket was classified as an unsupported fd type, and captured Cargo metadata failed EPERM. Approved host runs with pinned pnpm on PATH passed release reproducibility/content,13 runtime/native integrations (3 explicit opt-in skips),4 Electron integrations,61 E2E cases over11 launches and installation/uninstallation. See [exact recovery evidence](VERIFICATION-UNBLOCK-2026-12-13.md). This does not prove the cause of earlier external daemon restarts.

The retained passing E2E console has378 occurrences of the SDK-receipt message. Its owner is the installed VS Code built-in agent host, not Agent Studio's Rust authorization receipts. The console only displays an Error name; the file-backed `renderer.log` preserves the underlying refusal:

```text
Could not list installed MCP servers. (refused: policy-context-unavailable)
```

A disposable profile without Agent Studio reproduced63 such errors. A second disposable profile with only `chat.disableAIFeatures: true` added produced0. Both ran for approximately ten seconds with empty extension directories, basic password storage and no supplied account/API credentials. The baseline built-in agent host logged one `Not authenticated` model-list error and unresolved connector-account context. All63 receipt errors carried the same policy-context refusal. The installed SDK declaration defines this reason as missing existing authenticated session/host authority.

The observed failure path, read from the installed build, is:

1. The built-in Copilot provider starts even when the command line disables user-installed extensions.
2. Customization inventory creates/reuses a hidden policy session. Creation alone does not establish authenticated authority; the launcher only supplies a GitHub token when one exists.
3. Inventory calls Skills and MCP installation APIs with that policy session. The MCP result refuses listing without usable policy context.
4. The inventory mapper throws on the refused result. The workbench catches it, logs an error and returns cached/plugin inventory.
5. Startup view/session updates re-request inventory. In the baseline the63 messages occur in four seconds (15,2,40,6 per second), then stop during the remaining observation interval. This is an observed refresh burst, not proof of an infinite Agent Studio process or a general guarantee that upstream retries are bounded.

Read-only provenance: VS Code1.147.0 commit`8a14f0cc1b08d531eb83255ea3764ae22aa932b5`, Electron43.8.9, Chromium150.0.7871.250, Node24.22.1. Workbench owner: `/usr/share/code/resources/app/out/vs/workbench/workbench.desktop.main.js`, `getInstallations`. Agent host owner: `out/vs/platform/agentHost/node/agentHostMain.js`, customization inventory `list`, hidden-policy-session launcher and `getMcpInstallations`. SDK contract: `node_modules.asar.unpacked/@github/copilot-sdk-linux-x64/copilot-sdk/generated/rpc.d.ts`, `policy-context-unavailable` and `McpInstallationsRequest`. No vendor source is patched.

An upstream [VS Code issue352305](https://github.com/microsoft/vscode/issues/352305) reports the same refusal for account/credential combinations that cannot authenticate this hidden policy session, including some Microsoft-account sign-ins. That is corroborating evidence, not a claim that the owner has that account configuration. Our reproduction intentionally used an unauthenticated fresh profile. It did not access or test the owner's live Copilot credentials.

The X11 messages naming `application/vnd.portal.filetransfer` and `application/vnd.portal.files` are a separate Chromium cache diagnostic. The [upstream atom-cache implementation](https://chromium.googlesource.com/chromium/src/+/c449108c3a92fb48f5cfa56f8e4a206dfb0b60e0/ui/gfx/x/atom_cache.cc) logs an ERROR for an unexpected fixed atom name after successfully interning it, then caches and returns it. That source reference explains the matching message; it is not a byte-for-byte certification of the installed Chromium build. Four such lines occurred in the passing E2E run. Clipboard/portal functionality itself was not exhaustively tested, so no broader correctness claim is made.

## Safe handling

For people using only Agent Studio, the optional VS Code setting `"chat.disableAIFeatures": true` prevents the built-in AI startup path in the tested disposable profile. It also disables VS Code's built-in AI features; it is a user preference, not an Agent Studio permission switch. No real user/workspace setting was changed. People who need built-in Copilot should retain it and use its supported sign-in/account flow or track the upstream issue; no login, token transfer or security bypass was attempted here. Do not grant anonymous policy authority or install MCP servers merely to remove the warning.

The appropriate upstream repair is to present unavailable inventory for an expected missing-auth-context result, retain fail-closed permissions, coalesce duplicate refreshes and retry when relevant authentication/session state changes. Our extension cannot safely repair the installed vendor implementation. No evidence establishes that upgrading to an unspecified release fixes it.

## Evidence and experiment limits

Tests: `node /tmp/agentstudio-editor-warning-probe.mjs > /tmp/agentstudio-editor-warning-probe-result.json`, approved host execution, exit0 for the probe driver. Each child was deliberately stopped after ten seconds. The initial driver counts console messages only; offline analysis of retained renderer logs provides the authoritative63/0 counts. [Analyzed summary and source-log hashes](evidence/editor-warning-review/probe-summary.json), [executed driver](evidence/editor-warning-review/probe-driver.mjs.txt), [baseline renderer excerpts](evidence/editor-warning-review/baseline-renderer-excerpt.log), [baseline account-context excerpts](evidence/editor-warning-review/baseline-agenthost-excerpt.log).

Both probe processes ended with SIGTRAP after their owned process groups were deliberately terminated: killing their GPU/zygote/agent-host children caused shutdown diagnostics. Those induced teardown events are not reproductions of an application crash or the original SDK warning. This probe is startup observation, not a passing end-to-end test. The independent product suite above exited0 normally. The full raw profiles remain private under `/tmp/agentstudio-editor-warning-Smx6V0`; public evidence includes only selected diagnostic lines and hashes, not profiles/accounts/databases.

The recorded63/0 analysis asserts Agent Studio was absent in both renderer logs and all baseline receipt errors carried `policy-context-unavailable`. It does not measure model quality, memory/RSS, billing or support on another platform. No provider inference, credential setup, original-source apply or unsupported-platform execution was requested.

Changed paths and key decisions: root `README.md` now gives a truthful environment matrix and reproducible Linux x64 setup, including `cargo fetch --locked` before offline builds; `docs/INSTALL.md` explains the same fresh-cache prerequisite. This report, public evidence and `docs/STATUS.md` preserve the diagnosis. Product code and pinned lockfiles are unchanged. Repository GitHub connector functions advertised by discovery returned unknown-tool errors during read-only upstream research; authenticated Git/gh and public upstream pages supplied the successful fallback evidence.

Documentation verification: an offline check resolved80 local Markdown links across README, install guide, status and both current reports; all existed. `cargo fetch --locked --offline` exited0 against the populated local cache. This validates the locked dependency path on this machine; it is not a new-machine online-install test. Independent comparison of all498 frozen source inputs found no new product changes beyond the previously tested controller/regression delta. No broader test repetition was needed for this documentation-only follow-up.

Security and permission boundaries checked: working version was pushed before investigation as requested; `main` preserved. The authoritative SDK refusal remains intact. Probe windows/profiles were owned and disposable; original settings and installed binaries untouched. Public files are scanned for both provided API keys before publication; no secrets belong in a README or warning report.

Skipped tests / blockers / unresolved risks: Windows/macOS/ARM64/WSL/container/VM support remains unverified or unavailable as documented; a README cannot supply a missing native adapter. The upstream inventory warning remains in the current editor when built-in AI is enabled without admitted policy context; no upstream fix is claimed. Earlier local-model quality limitation and production acceptance gates remain unchanged.

Diff and rollback / recovery notes: documentation/evidence only. Reverting the follow-up documentation commit restores the prior guide without changing product behavior. The previously pushed working commit remains independently available.

Gate checklist: baseline publication/readback **pass**; hosted checks/release **pass**; independent warning reproduction **pass**; optional built-in-AI-off mitigation **observed63→0**; original user settings **unchanged**; fresh-machine dependency guidance **corrected**; universal-platform support **not claimed**; upstream vendor repair **not performed**.

Next stage (do not start without approval): no dependent product stage. Retain upstream warning evidence and obtain platform-specific isolation gates before adding another install target.
