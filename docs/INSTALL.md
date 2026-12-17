# Install a reviewed Linux x64 candidate

Check [PLATFORMS.md](PLATFORMS.md) and the exact candidate revision in [STATUS.md](STATUS.md). Existing local packages may be older development candidates. Keep a copy and checksum of the previously installed VSIX before replacing it; see [RECOVERY.md](RECOVERY.md) for data backup and downgrade constraints.

The consolidated source is on **`main`**, including the current installer, release scripts, media, runtime and background-agent changes. Download it with **Git clone into a new directory**. Existing local checkouts do not update when the VSIX is installed. Preserve the old checkout and its uncommitted work. A GitHub ZIP is unsuitable for this candidate's native project execution because it omits `.git` history.

For a fresh checkout, choose an unused directory so existing files and local changes are preserved:

```sh
git clone --branch main --single-branch https://github.com/morgalut/multi.git agent-studio-main
cd agent-studio-main
git branch --show-current
git status --short
```

If that directory already exists, choose another unused name or use a known clean checkout of `main`. Do not reset or overwrite an existing checkout to follow these instructions. The branch must be `main`; `git status --short` should print nothing. All remaining commands run from this new repository root. Running a root-relative `apps/...` path from inside `apps` looks for a nonexistent `apps/apps/...` path.

After installing the locked dependencies and pinned toolchains described in [DEVELOPMENT.md](DEVELOPMENT.md), build and verify the package. **This block does not install the extension.** Run it in a subshell that stops on the first failure:

```sh
(
  set -e
  test -f apps/vscode-extension/scripts/install.mjs
  test -f apps/vscode-extension/scripts/release-artifacts.mjs
  ./scripts/pnpm.sh install --frozen-lockfile
  cargo fetch --locked
  node apps/vscode-extension/scripts/build.mjs --release
  node apps/vscode-extension/scripts/release-artifacts.mjs
  (cd apps/vscode-extension && sha256sum --check agent-studio-vscode-linux-x64.vsix.sha256)
)
```

The first dependency installation/fetch requires network access unless the locked caches are already populated. Release Cargo invocations are offline; omitting the fetch on a fresh machine leaves them unable to resolve dependencies. The installed VSIX uses VS Code's bundled runtime and does not require separate Node/Rust services. This installer is Linux x64 only; other environments are described in [PLATFORMS.md](PLATFORMS.md).

The release command builds the extension/webview/worker sequentially, builds the Linux core and static shim offline with the Cargo lockfile, generates dependency notices, packages the fixed allowlist, verifies content and normalizes ZIP metadata. It writes a component manifest and SHA256 sidecar next to the VSIX. Verification against this checkout also requires each packaged product file to match the current build. The checksum detects changes relative to the reviewed checksum; obtain that checksum through the same trusted review channel as the candidate. A locally generated sidecar alone is not a signature or publisher attestation.

Only after the build and verification finish successfully, run the actual installation step from the same repository root:

```sh
node apps/vscode-extension/scripts/install.mjs
```

Before an actual installation, the script prints the exact package hash, host prerequisites and approval scope. Type `INSTALL <version>` in its terminal prompt; denial or an unanswered two-minute prompt stops without installation. Noninteractive use requires `--approve-install=<reviewed-SHA256>`. This grants only installation of that package. The script changes no OS security settings; missing native prerequisites need a separate administrator action. Workspace trust, egress, commands and original-file application retain their own scoped approvals.

The updater installs only if Agent Studio is absent or the candidate's stable `major.minor.patch` version is higher. Equal or newer installed versions are skipped before installation; malformed/ambiguous versions stop the operation. It rechecks the installed version immediately before mutation, uses a private snapshot of the verified VSIX, and checks the resulting version and installed product bytes. Installation errors are not retried automatically. It uses `code` from PATH, or the explicit `VSCODE_CLI` path. A skipped version check does not revalidate/repair installed contents or confirm the running window has reloaded; deliberate recovery belongs in [RECOVERY.md](RECOVERY.md).

Current candidate: **0.1.21**. Earlier different builds reused0.1.0, so their version label did not identify their contents. Future distinct releases require a version bump in the extension manifest and both handshake builds; a regression checks they agree. The normal updater never forces a same-version reinstall or downgrade. After an actual update, reload the VS Code window once to activate it; the updater does not close running editors. Version0.1.21 packages the dragon SVG and PNG supplied in `media`, with installed-byte verification.

Open a disposable, trusted, local single-folder **Git workspace** for agent tasks first. Unchanged non-executable PNGs and other opaque assets are preserved exactly in scratch and base hashes within existing quotas (16 MiB/file, 64 MiB source). Source editing and file creation can proceed beside them. Binary edits/deletions and binary model text context remain blocked, as do private-key content, credential paths and executable binary files. The application checkout contains native executable prototypes and remains unsupported as its own task target. See [the bounded binary snapshot change](adr/0033-opaque-binary-snapshot-support.md). The folder needs a real `.git` directory, a commit, saved editors and no pending tracked or unignored untracked changes. Check `git rev-parse --show-toplevel` and `git status --short` in that exact folder. Commit only changes you have reviewed, or use the fresh clean clone; installation never cleans or commits the old folder. Trust and verified native isolation are independent prerequisites, and Auto does not bypass them. Confirm the Agent Studio view opens with **New session**, **History**, **⚙ Settings**, a model picker above the composer, project/context/task/command controls, and Activity; configure a real API/local model. For public local models, start Ollama separately and choose **Connect local Ollama (no API key)**; download and activation remain explicit actions. Context preview explains retained/omitted sources, and restart restores the session. Chat refuses unconfigured or Fake models in production. Deterministic fake responses exist only in explicit test fixtures. Verify a proposed scratch change through the patch diff and exact revision approval. Original-source apply requires its own explicit approval and verified base. Native containment failure must leave commands disabled; do not repair installation by bypassing that check.

The install smoke uses a fresh disposable profile, verifies the complete archive, installs with the existing local VS Code CLI, checks installed content, proves equal/older versions are skipped with exactly one install, checks native digests and permissions, uninstalls, confirms an empty extension list, and removes its temporary directories. Every installed product file remains byte-exact except `package.json`: VS Code reformats it and adds `__metadata`. Every original manifest field must remain semantically identical, including nested objects and array order; only the observed installer fields `installedTimestamp`, `targetPlatform` and `size` are allowed with validated types and bounds. Unknown installer fields or changed product fields fail verification.

The supported local CLI install records `targetPlatform: "undefined"` in that installer bookkeeping even though the VSIX Identity declares `linux-x64`. The smoke validates the archive's actual Identity element, Linux host architecture and native ELF/hash evidence separately; this bookkeeping value does not establish compatibility with another platform. This behavior is consistent with VS Code's [local VSIX extraction path](https://github.com/microsoft/vscode/blob/main/src/vs/platform/extensionManagement/node/extensionManagementService.ts).

Run:

```sh
node apps/vscode-extension/scripts/install-smoke.mjs
```

It downloads nothing and does not exercise activation or the desktop workflows. `VSCODE_CLI` can select an already installed CLI. Run the desktop E2E suite separately under the repository's resource/test policy. Provider credentials are optional for offline verification; configure them through the product's model connection UI and SecretStorage when authorized. Do not put credentials in a VSIX, fixture, archive, or bug report.

Uninstall through **Extensions: Uninstall** or `code --uninstall-extension agent-studio-dev.agent-studio-vscode`. Uninstalling the extension is not a guaranteed deletion of its database, scratch files, backups, SecretStorage entries, or exported evidence. Remove configured model connections and MCP credentials through the application before uninstalling when appropriate. Data removal is a separate deliberate operation described in [RECOVERY.md](RECOVERY.md).

After Reload Window, open Agent Studio’s chat. **Change project** selects the current local folder; **Open plan** opens this session’s saved PLAN.md after its first complete PLAN response. **Coding task cost & model limits** previews the selected connection’s configured-price estimate before sending code work. A failed edit offers **Use two models · preview cost**. Use **Tasks** to review/approve/start its exact orchestration plan. Commands and Apply still require their own exact approvals. See the README’s six-step workflow.

Use **Project Git** in chat to inspect existing Git or initialize local metadata when none exists. Confirm the exact project folder, then review and make the first baseline commit in Source Control. The product does not automatically stage or commit project files. Git setup never configures or pushes a remote. Setup failures keep the task available and explain the exact cause in a popup; choose **Continue planning** for PLAN-only progress, or **Retry after setup** after fixing the baseline. Native isolation, binary-content policy, exact test approval and original Apply remain enforced. See [ADR0034](adr/0034-project-git-and-retained-task-recovery.md).
