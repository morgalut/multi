# Agent Studio

A review-first VS Code extension with PLAN, CODE, ORCHESTRATOR and REVIEWER modes, local/cloud model connections, scoped context and explicit patch approvals. This is a development candidate; verified execution support is local Linux x64.

## Choose your environment

| Computer / environment | Installation status |
|---|---|
| Local Linux x64 desktop, one trusted Git folder with source and unchanged non-executable assets | Verified; use the instructions below. |
| Linux ARM64, Windows, macOS | No compatible native package; not supported by this candidate. |
| WSL, Remote SSH, containers, Codespaces, virtual machines | Unverified; a Linux guest alone does not establish sandbox support. |
| Browser VS Code / multi-root workspace | Unsupported. |
| Headless Linux x64 build machine | Source/package checks can run with the required toolchain and permissions; editor E2E needs a display. |

The package is **not a universal installer**. Use a verified local Linux x64 machine for the working application. Other platforms need their own tested native isolation adapter; changing the VSIX target does not supply one. See [supported environments](docs/PLATFORMS.md).

## Build and install on Linux x64

1. Check `uname -sm` reports Linux and `x86_64`. Install Git, Node.js **22.22.1**, Rust **1.100.1** through rustup, and desktop VS Code (verified **1.147.0**). Native execution needs distro-managed `/usr/bin/bwrap`, static BusyBox and successful namespace/seccomp probes; see [Development](docs/DEVELOPMENT.md) and [isolation prerequisites](docs/feasibility/isolation.md). Unsupported isolation leaves execution disabled.
2. Download the consolidated `main` branch into a new, unused directory. Use Git clone so the required `.git` history is retained:
   ```sh
   git clone --branch main --single-branch https://github.com/morgalut/multi.git agent-studio-main
   cd agent-studio-main
   git branch --show-current
   git status --short
   ```
   If `agent-studio-main` already exists, choose another unused directory. Keep existing checkouts and local changes intact. The branch should be `main`, and `git status --short` should print nothing. Keep the old folder until your files are backed up. A GitHub ZIP download has no `.git` directory and cannot supply this candidate's execution snapshot. Run the remaining commands from the new repository root.
3. Install locked dependencies, fetch Rust dependencies once, then build. This step does **not** install the extension:
   ```sh
   (
     set -e
     ./scripts/pnpm.sh install --frozen-lockfile
     cargo fetch --locked
     node apps/vscode-extension/scripts/build.mjs --release
     node apps/vscode-extension/scripts/release-artifacts.mjs
   )
   ```
   Initial dependency installation needs network access; release Cargo builds use the fetched cache offline. Keep both lockfiles unchanged.
   Stop if any command fails. `MODULE_NOT_FOUND` for `install.mjs` or `release-artifacts.mjs` indicates the wrong/incomplete checkout, not missing npm dependencies.
4. After a successful build, verify the checksum and run the actual installer; it installs only if the candidate is newer:
   ```sh
   (cd apps/vscode-extension && sha256sum --check agent-studio-vscode-linux-x64.vsix.sha256)
   node apps/vscode-extension/scripts/install.mjs
   ```
   The installer checks the installed version first. Before an actual installation, it displays host prerequisites and asks you to type the exact `INSTALL <version>` confirmation. The prompt expires after two minutes; denial or no response installs nothing. For reviewed noninteractive automation, `--approve-install=<SHA256>` grants only that exact package. OS setup needs separate administrator action; workspace, command, network and source-apply approvals remain scoped at runtime. It installs when Agent Studio is absent or the candidate version is higher; an equal or newer installed version is skipped. It verifies the package before installing and checks installed files afterward. Reload the VS Code window once after an actual update. Version0.1.19 includes the dragon activity-bar SVG and extension PNG from `media`; the updater verifies the installed assets. Current candidate: **0.1.19**.
   With a matching reviewed VSIX already built, skip step3 and run step4. Node is needed for this updater; the installed extension uses VS Code's bundled runtime. Rust is needed only to build the native package.
5. Open a disposable, trusted, single-folder **Git project with source and unchanged non-executable assets** for agent tasks (separate from this application source checkout), then **Agent Studio** in the activity bar. Click **⚙ Model settings**, add an API connection or local model server, and select a real model. Chat remains disabled until configured; production never replies through Fake. API keys are optional for a local server that does not require authentication.
6. Use CODE/ORCHESTRATOR to propose scratch edits. Review the diff and approve the exact revision before applying it to original files. REVIEWER stays read-only.

Click **Tools** in chat (or run **Agent Studio: Tools Dashboard**) to add an MCP server, use the GitHub preset, manage credentials, or create editable custom-tool source. Custom servers start disabled; follow their generated README to install/start them yourself, then enable and connect. Reconnect MCP after changing mode or permission policy. **Propose GitHub publish** shares an already applied text revision with your selected tool-capable model; configure your own GitHub MCP credential, commit reviewed local changes as a clean baseline, and review every tool call before a branch push. The handoff closes patch review before the separate MCP connection. See [Tools workflow and limits](docs/adr/0035-tools-dashboard-and-reviewed-publish.md).

The command box accepts quoted commands or JSON argv arrays. Absolute paths inside the selected project map to the private `/work` snapshot and appear in the exact approval preview. Shell operators and host execution are unsupported. The sandbox currently includes BusyBox, not host Python/Node. After verified **Approve and Apply**, newly created files open from the selected project folder. Review comments must describe a change rather than contain only a filename.

For later updates in this clean `main` checkout, pull with `git pull --ff-only`, rebuild using step3, then rerun step4. Every distinct release must have a new version number. Running the installer again with version0.1.19 already installed skips reinstallation and does not restart VS Code. Existing sessions and keys are retained. Set `VSCODE_CLI` to your installed VS Code CLI path if `code` is not on PATH.

### If project editing reports a snapshot or isolation warning

Run these commands in the project folder selected in Agent Studio:

```sh
git rev-parse --show-toplevel
git status --short
```

Click **Project Git** in chat. If this folder has no Git repository, confirm **Create local Git** to initialize `.git` locally. An existing repository is reused and opens in Source Control. Review files there and create the first baseline commit; credentials should remain excluded. Git setup leaves your source files unstaged and uncommitted. Parent repositories and existing worktree metadata are preserved.

Untracked files and staged changes have separate repair popups. Review new project files before committing; exclude credentials/generated files with committed `.gitignore` rules. No GitHub login or remote repository is required.

A setup failure opens a popup with its exact cause and repair actions. The task stays in chat with **Continue planning** and **Retry after setup**. Continue planning switches explicitly to PLAN and answers from the retained prompt; it does not retry editing. After reviewing the baseline, Retry starts a new explicit editing request with a fresh snapshot. Uncertain outcomes and existing tasks cannot use this retry path. No request is silently resent.

The project needs a real local `.git` directory, at least one commit, saved editors, a clean Git baseline, workspace trust and a successfully verified native sandbox. Review and commit changes you want to retain before retrying; the installer does not commit or discard your files. Switching to Auto does not remove these checks. Unchanged non-executable PNGs and other opaque data assets are preserved byte-for-byte in scratch and included in base hashes (16 MiB per file, 64 MiB total source). They do not enter model text context and cannot be changed or deleted through patches. Private keys, credential paths, executable binaries and unsupported file types remain refused. The Agent Studio source repository includes executable native prototype binaries, so it can be built/installed but is still not a supported task target. Use **Change project** for a clean task project. If a supported project is clean but execution still fails, open **Show Logs** and check the Linux isolation prerequisites in [INSTALL.md](docs/INSTALL.md).

`Cannot find module .../apps/apps/...` means the command was run from inside `apps` instead of the repository root. Return to the new `agent-studio-main` root before running the commands above. The installer is at `apps/vscode-extension/scripts/install.mjs` relative to that root. Existing local branches do not update when a newer version is installed; clone or pull `main` separately.

During project edits, the chat shows file discovery, generation, review preparation and approval/verification waits, with elapsed time. These are operational status updates. Errors remain visible; project files change only after exact Apply approval. Type `run ls` in CODE/ORCHESTRATOR to prefill an isolated command; review its exact argv and approve it. The current sandbox supplies BusyBox tools, not host Node/npm/Python.

### Model settings (gear)

Save an API key once in Settings: its provider connection is available across projects in this VS Code installation. In a new project, use **Refresh Models**, then **Change model**; no key re-entry is needed. Updating or removing that shared connection affects other projects too. Conversations, selected models, project context and approvals stay separate. Keys remain in VS Code SecretStorage. Existing keys migrate when their original project is opened after the update; keys are not automatically copied to other computers.


The chat header contains **New session**, **History**, and **⚙ Settings**. The model picker and **Manual/Auto** control sit above the fixed message composer. **History** opens saved conversations from the current workspace; cancel an active response before switching. Code blocks have **Copy code**, and **Latest message** returns to the newest reply without interrupting your scroll position. Activity details collapse when idle and open for new errors, warnings, or approval requests. Start a fresh conversation without deleting saved history, select a model for future messages, or configure providers directly from chat. New session is disabled during an active response; cancel it first. New session keeps your selected real model after revalidation, while starting fresh history. If no model is selected, use **Change model**; saving an API key alone does not select a model.

Use the controls inside chat:

1. **Choose project** opens VS Code's folder picker in a new window. This candidate needs one trusted local Git folder with a clean captured base; opening a folder alone sends no source to a model.
2. **Context** selects 1–8 files, captures them with separate local-retention consent, and opens a preview. **Attach context** approves the exact files and model for the next message. Changing the model, mode, policy or source invalidates that attachment; attach again. Context chat has no tools or provider fallback.
3. In **CODE** or **ORCHESTRATOR**, type the requested change and press **Send**. The open project is used automatically: the selected model locates up to eight relevant files from a bounded project filename map, with targeted lookup for named files. You do not need to choose paths first. The first proposed diff opens automatically. Use **Run verification**, then **Apply to project files** to approve the exact revision. **Choose files** remains available for manual scope, and **Chat** gives a text-only response. **Edit history** restores requests without regenerating them; **Roll back** restores an applied revision. PLAN/REVIEWER stay read-only.

   **Code task** creates an implementation plan. Enter the task, file scope (for example `["hello-world.js"]`) and acceptance criteria. In CODE, use **Tasks** to approve the plan, run it, approve scratch edits, and inspect the patch. Original apply always needs independent review and exact revision approval.
4. **Multi-model task** assigns two distinct readers, a writer that receives both summaries, and an independent judge. Edit the displayed task/scope JSON before capture, choose each model, then approve the exact plan before starting it through **Tasks**. Local inference is serialized to bound memory. An approval request is a waiting state; **Review plan** opens the plan without authorizing it.
5. **Run command** in CODE/ORCHESTRATOR accepts an argument array for isolated scratch execution. Review its exact arguments and permissions before approving once. **Processes** shows bounded output, status, refresh and cancellation. Commands default to 30 seconds, 8 KiB output and denied network. Persistent background services are not supported. After an interrupted worker, an uncertain outcome stays visible; it is never reported as success.

These controls reuse the existing workflow, scheduler and native permission checks. Ordinary chat produces text; it cannot execute commands or edit original files on its own.
Candidate 0.1.12 adds **＋ Agent** for an editable shared template and **Agents → Run an agent in the background** for a bounded scratch edit/test/repair run. Choose CODE or ORCHESTRATOR, enable Auto, choose files and a fixed test argv, then review the total model estimate and exact grant. The verified Linux sandbox supplies BusyBox; host Python, Node and npm are unavailable inside it. All changed files open in native diffs by default. Only an explicit unattended display choice suppresses intermediate diffs; original Apply still needs separate exact approval.

While a background writer runs, click **Task context** in chat (or **Agents → Add task context**). Add a clarification or file excerpt of up to 1,024 characters, at most eight updates per run. Notes are versioned in session history. A running model request keeps its original context; the next request incorporates later clarifications in order. Chat shows the latest queued and included versions. If newer context cannot be processed within the approved attempt limit, the task stops without claiming completion; the note and proof remain available. Notes cannot expand file scope, commands, permissions or cost limits. This control applies to background writer runs; it does not interrupt provider inference or silently alter an approved multi-agent graph.

The **Activity** area below messages shows context preparation, model binding, approvals, tool results, retries, usage and failures. Use **Issues**, **Approvals**, **Context**, or metadata search to inspect it; expand a row for details and saved event references. Errors open automatically. **Show Logs** opens the underlying structured output. The view is bounded; committed events remain in session history. Application diagnostics are separately marked and retained for the current app session.

Click **⚙ Model settings** in Agent Studio (or run **Agent Studio: Model Settings**). Choose **Add API key or local server** to enter a provider endpoint/key, then select the model for chat. **Update API key** replaces a saved credential securely. After upgrading an older Gemini connection, run **Agent Studio: Refresh Models** to replace cached capability results. API-key chat works separately from the unavailable account sign-in integration. Keys stay in VS Code SecretStorage and never enter chat or plaintext settings.

**Choose model for a stage** compares real models for planning, coding or review using reported streaming/structured-output support, context limits and cost information. Select the model for your next action; this is not an automatic quality ranking or a saved per-stage scheduler. **Assign models to orchestration tasks** opens a new ORCHESTRATOR plan with a model picker for every reader/writer/judge task. Review the resulting assignments and budgets before approving the plan. Running jobs and already approved plans keep their pinned models; changing a plan's model requires a new reviewed plan.

For local weights, start Ollama separately, then choose **Connect local Ollama (no API key)** in settings (normally `http://127.0.0.1:11434`). Public local models need no API key. For an older loopback connection with an unnecessary saved key, choose **Use local Ollama without API key** and confirm the change. Remote servers and cloud/private models retain their authentication requirements. Choose **Import local GGUF path** for an absolute path to one regular, non-symlink `.gguf` file (up to16GiB), or **Download local model** for an Ollama model name/tag. Review the exact operation before approving. Progress and cancellation are shown; imports stream to the Ollama store without loading the whole file into app memory. Downloads can use many GiB of disk/bandwidth. Cancellation may leave cached files. After completion, select the new model for chat. Other file formats, split GGUF files and automatic runtime installation are not supported by this flow.

**Browse local models** provides a dropdown of models installed on the selected Ollama server, four downloadable catalog suggestions, and a custom name/tag option. It also opens after adding a working local-only Ollama connection. Selecting a download requires explicit approval, then offers model activation. Selecting an installed model activates it directly. Ollama loads the selected weights when you send a chat message; opening settings starts no inference. The catalog is a small selection, not the full Ollama registry or a quality ranking.

For OpenAI, Gemini or Claude API access, choose **Add API key or local server**, then **OpenAI-compatible**, **Gemini** or **Anthropic** respectively. **Accounts & sign-in** explains current account availability and offers explicit API-key setup. Browser/subscription sign-in is unavailable in this build: Codex/Gemini need verified account bridges, and offering Claude.ai login requires Anthropic approval. See [ADR0023](docs/adr/0023-activity-provider-access.md).

Changing models keeps the conversation history, including any project text quoted by an assistant. Use **New session** before changing provider if you do not want that history sent to the next model.

Mode/model changes affect future actions. Active jobs retain their approved settings; changed plan budgets require a new plan approval. Native memory/CPU limits are not live VS Code settings. If a control reports stale or unknown state, inspect the retained timeline and reopen it rather than repeatedly submitting it.

## Verify

Run checks sequentially to limit memory use:

```sh
./scripts/pnpm.sh typecheck
./scripts/pnpm.sh lint
./scripts/pnpm.sh -r --workspace-concurrency=1 run test
cargo test --workspace --locked --offline
./scripts/pnpm.sh test:integration
./scripts/pnpm.sh test:e2e
node apps/vscode-extension/scripts/install-smoke.mjs
```

Desktop tests open disposable VS Code windows and require working native isolation. Ordinary tests use fixtures; paid provider tests are opt-in. For persistent HTML/log results, run `node scripts/ci.mjs --checks`, `--release`, then `--desktop` with pnpm **12.26.0** available on PATH. Process/IPC restrictions in an outer command sandbox can block these checks; use its normal approval flow for a permitted host run.

If startup fails, inspect **Output → Agent Studio**. `EPERM`/unsupported protocol descriptors point to execution-environment permissions; another window owning the database requires closing that instance. VS Code's SDK-receipt warning has a separate [investigation and tested workaround](docs/reviews/EDITOR-WARNINGS-2026-12-13.md). Never bypass containment to make execution start.

Uninstall: `code --uninstall-extension agent-studio-dev.agent-studio-vscode`. Local session data is retained separately; follow [Recovery](docs/RECOVERY.md) for deliberate backup/removal.

See [installation](docs/INSTALL.md), [current status](docs/STATUS.md) and [project controls and live verification](docs/reviews/PROJECT-CONTROLS-COMPLETION.md). External account harnesses remain disabled; the independent local-model quality failure is documented and is not a validated default.

## Plan, code and two-model work

1. Choose a local project with **Change project**. The picker changes this window; cancel leaves it open. Finish or cancel active work first.
2. Configure an API connection or keyless local Ollama in **⚙ Settings**, then select a model. API keys are shared across projects; conversations and approvals stay separate.
3. In **PLAN**, describe the task. Its first complete response becomes an app-owned, read-only **PLAN.md**. Click **Open plan** to see it. Its Markdown projection lives in VS Code extension global storage under `plans/<workspace-id>/<session-id>/<run-id>.md`, outside the project Explorer; this avoids modifying the project or creating untracked task files. Follow-up questions and CODE requests reuse that exact document. Use **New session** for a separate plan.
4. In **CODE**, check **Coding task cost & model limits**, then send the change, e.g. `create pong game in python`. Editing requires saved editors, a trusted local Linux x64 Git project with a clean baseline, and verified native isolation. Commit or stash your own changes before retrying a baseline refusal; the app does not commit them for you.
5. Review the diff, approve the exact verification command, then approve **Apply to project files**. PLAN never writes project source. A refused request retains its error; an unknown outcome must be refreshed before another action.
6. If a model reaches its limit, choose **Use two models · preview cost** or **Multi-model task**. Review the scope, assign two distinct analysis models and the implementation/judge stages, then inspect the cost dialog. OpenAI, Gemini, Claude and local connections can be selected explicitly. Capture, approve the exact plan, then start through **Tasks**. Verification and Apply remain separate.

Two models can make four calls. Estimates use your configured API prices and conservative token allowances; unknown cloud prices stay unknown. Local-only hardware has a zero API estimate, with hardware/electricity excluded. Model limits and game/code quality still require live verification; splitting work does not enlarge a model’s individual limits.

Automatic direct editing budgets at most three model calls: up to two bounded file-selection attempts and one code-generation call. Unknown outcomes are never resent. The failed-card two-model button is pinned to the displayed request; stale cards cannot hand off another request.

For review feedback, click **Comment** beside a changed file or use **Add File Review Comment** in the diff toolbar. Select lines and use **Add Line Review Comment** for a precise range. **Fix review comments** opens file-comment entry if no unresolved feedback exists (choose a file for multi-file diffs). Cancelling entry sends nothing. Once saved, it sends the retained feedback to the selected model, through exact plan/scratch approvals, and opens a fresh diff. Confirm satisfied blocking/outdated comments with **Resolve reviewed comment**, run verification again, then approve **Apply to project files**. Cancelling or withholding that final approval leaves original files unchanged. **Refresh status** only reads saved state; **View diff** opens the captured revision. Known failures with no task/diff hide unavailable buttons.

To automatically run an exact approved multi-model task graph, open chat **Tasks → Autonomous: approve and run bounded plan** (or the command palette equivalent). Review its scopes, models and budgets, then approve. This is opt-in for that run; it stops at failure or merged-edit approval. Inspect retained task results under **Tasks → Multi-model: inspect**. Project test execution, scratch integration, review and original Apply retain their separate approvals. Unattended command/repair loops and editable background-agent templates are not available yet.

### Review comments and file approval

Use **Send comment to model** to generate a corrected diff from saved feedback. For a split request, explicitly add the new project filenames when prompted. Review the new diff and mark satisfied comments addressed through **More actions**. Run **Check proposed files**, then use the separate **Approve & create / update files** button; its dialog lists full destination paths. The suggested file-presence check confirms existence only; enter an appropriate project test command to verify behavior.
