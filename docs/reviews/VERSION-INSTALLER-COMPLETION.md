# Version-aware installation and README correction

Stage / task ID: owner-requested installed-build diagnosis, latest installation, README correction and install-only-newer behavior.

Status: **proposed**; local technical gates passed and owner-authorized host upgrade completed. Production security gates are not self-accepted.

Base commit / workspace: `3dcd64692f3f6641d6c12ce7f36cd1a12ba385b6`, review branch `agent-studio-completion`; authorized development copy `/home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes`, publication copy `/tmp/agentstudio-publication-review`. Original source checkout preserved. Installing into the owner's VS Code profile was explicitly requested and used the normal host approval flow.

Summary and requirements covered: read-only inspection showed installed0.1.0 code differed from the latest extension/webview/worker bundles and lacked the Settings command; the activity-bar SVG matched, because its design had not changed. Different releases had reused0.1.0. This candidate is0.1.1 with a matching handshake build, and its description now reflects real local/API models. README/INSTALL now give a working-directory-safe, version-aware installation command and one reload after an actual update.

The updater installs only if absent or the reviewed candidate is strictly newer. Equal/newer installed versions return `skipped` before package validation or mutation. Stable `major.minor.patch` comparison is numeric; malformed, prerelease and ambiguous versions fail closed. Before installation it validates the existing package against the matching build, snapshots the exact verified archive privately, rechecks the installed version, installs once without force, then checks version and installed product bytes/native permissions. Errors do not trigger retries. A skipped version check is not a forensic revalidation or activation check.

Changed paths and key decisions:

- New `apps/vscode-extension/scripts/install.mjs`: human-invoked updater entry point; no process-spawn import and no application/chat/model command exposure.
- New `scripts/install-version.mjs` under the extension scripts directory: pure bounded version admission, shared by updater and smoke tests.
- Existing `scripts/install-smoke.mjs`: exports the trusted VS Code CLI adapter, remains side-effect-free on import, and runs its disposable test only when invoked directly. Real updates and smoke tests share this adapter; lint process restrictions stay unchanged.
- Existing `scripts/release-artifacts.mjs`: shared installed-product verification with bounded reads, duplicate/path/file/symlink checks, allowed installer metadata and native permission checks; no duplicated verification loop in the smoke.
- Extension package/studio:0.1.1 and matching provenance; no runtime protocol/database migration. Installer and installed-product regressions are included in the CI check plan. README, INSTALL and STATUS document the exact normal update flow. Exact paths/hashes: [manifest](evidence/version-installer/changed-paths.json).

Tests: serial approved-host execution on Linux x64, Node22.22.1, pnpm12.26.0, Rust1.100.1; desktop VS Code1.147.0 / Electron43.8.9 / Node24.22.1. CI commands ran from the development root with `PATH=/home/mor/.cache/node/corepack/pnpm/12.26.0:$PATH`.

| Command | Actual result | Evidence |
|---|---|---|
| `node apps/vscode-extension/scripts/install.test.mjs` | before exit1, missing module; final exit0,9 tests | [before](evidence/version-installer/before.log), [after](evidence/version-installer/after.log) |
| `node scripts/ci.mjs --checks` | exit0;245 contract,705 runtime,314 extension tests;112 Rust;40 script regressions; build/types/lint/fmt/clippy pass | [readable](evidence/version-installer/checks/index.html), [JSON](evidence/version-installer/checks/evidence.json) |
| `node scripts/ci.mjs --release` | exit0; two byte-identical packages, package/license checks pass | [results](evidence/version-installer/release/index.html) |
| `node scripts/ci.mjs --desktop` | exit0;18 integration tests,67 editor tests across11 launches; fresh-profile installation, equal-version skip, older-candidate skip, installed bytes/native verification and uninstall pass | [results](evidence/version-installer/desktop/index.html), [smoke](evidence/version-installer/desktop/install-uninstall.log) |
| `node apps/vscode-extension/scripts/install.mjs` on the actual owner profile | first exit0, installed0.1.1 and verified; second exit0, skipped; all14 installed-directory file hashes/timestamps unchanged | [upgrade](evidence/version-installer/user-upgrade.log), [skip](evidence/version-installer/user-skip.log), [unchanged-file summary](evidence/version-installer/user-no-reinstall.json) |

All final CI phases retained unchanged before/after source fingerprint `57ac54d67a88889d8b4c20c4f14468e4c7d4cacf6859c0e7f5bc4da9ee5dd340`. Documentation/evidence and a trailing-blank-line cleanup in the pure version helper were added afterward; no executable statements changed. The9 installer regressions were rerun successfully after that formatting cleanup. Version0.1.1 VSIX SHA256 `f5b6521faaafaeb18824a5ae938009a50f505e4a872980f71c20c16965e6d174` matches the real-profile installation result.

Failures analyzed: initial regression import failed before implementation. Lint correctly rejected a second process-spawning adapter and missing explicit Node URL imports. The fix reused the existing trusted developer CLI boundary and separated pure version decisions; no restriction was disabled. [Failed check evidence](evidence/version-installer/failure-developer-adapter/index.html). Shared product tests reject modified bytes, symlinks and unsafe native permissions; version tests cover first install, upgrade, same/newer skip, concurrent changes, malformed versions, validation/install/verification failures and no retries.

Security and permission boundaries checked: developer-only fixed VS Code CLI operations, exact verified temporary archive, no source/model command dispatch, no downloads or new dependencies, bounded metadata/installed-file reads, no force/downgrade/retry, post-install integrity, owned temporary cleanup, and existing app permission/contract/layer suites. Sessions, SecretStorage and application settings are outside the installer's mutation paths. The owner profile was upgraded only after the disposable-profile and package gates passed.

Skipped tests / blockers / unresolved risks: default2 runtime unit skips,19 ignored native opt-in cases and3 runtime integration skips remain documented in raw results. Stable versions only; the recheck is not a global lock over unrelated external installers. Running-window activation is not verified or forced; the owner must reload once when ready. Existing icon appearance is unchanged. Other OS/Remote/WSL and blocked account-login paths remain unchanged; no live API/model experiments or weight downloads occurred.

Diff and rollback / recovery notes: source changes are reviewable on the existing branch. No DB migration or credential/session deletion. Revert the source commit if needed; the normal updater will still skip an older package. Deliberate recovery/downgrade requires separate explicit action under RECOVERY.md and is never performed automatically. Raw evidence whitespace is preserved. Public-file hashes and secret scan are checked before publication.

Gate checklist: README/version behavior pass; installer/conformance and cross-layer tests pass; reproducibility pass; actual owner-profile upgrade and repeated-run skip pass; running-window activation not verified; human production gate not accepted.

Next stage (do not start without approval): human review; no dependent stage or account activation started.
