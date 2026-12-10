# Stage 00 feasibility — VS Code UI, bundled worker, platform VSIX

Status: **proposed** (agent-produced evidence; not accepted). Date: 2026-12-08.
Scope: Stage 00 part B. DESIGN refs: §1.3 (native diff + CommentController, fallback), §2.1/§2.2 (bundled worker, IPC, packaging), §8.2 (virtual preview URIs, old/new side anchors).

Legend: **[EXEC]** = executed locally in this environment, output recorded; **[DOC]** = from official documentation (URL cited), not executed; **[INFER]** = reasoning from the above, not separately verified.

## 1. Environment (all [EXEC])

| Item | Value | Command (exit) |
|---|---|---|
| OS | Ubuntu 26.04.1 LTS, Linux 7.0.0-44-generic x86_64, Wayland session (`DISPLAY=:0`, `WAYLAND_DISPLAY=wayland-0`) | `uname -a`, `cat /etc/os-release` (0) |
| VS Code | 1.147.0, commit `8a14f0cc1b08d531eb83255ea3764ae22aa932b5`, x64, quality stable, build date 2026-11-17 | `code --version` (0); `/usr/share/code/resources/app/product.json` |
| VS Code install | `/usr/share/code` (`readlink -f $(which code)` → `/usr/share/code/bin/code`; Electron binary `/usr/share/code/code`) | (0) |
| Bundled Electron / Node | Electron **43.8.9**, Node **24.22.1**, V8 15.0.245.31-electron.0, Chrome 150.0.7871.250, NODE_MODULE_VERSION (ABI) **148**, N-API 10 | `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code -p 'JSON.stringify({...process.versions})'` (0) — also confirmed inside the extension host by the test (§3) |
| System Node / npm | Node 22.22.1 (ABI 127), npm 9.2.0 | `node --version`, `npm --version` (0) |
| pnpm | **not installed**. `corepack` 0.24.0 present at `/usr/bin/corepack`; **not enabled** (no global changes made) | `which pnpm` (not found), `corepack --version` (0) |
| xvfb | **absent** (`which xvfb-run Xvfb` → nothing). Tests ran against the live desktop display. | |
| Local devDependencies (prototype only, `package-lock.json` committed in prototype dir) | `@types/vscode` 1.146.0 (latest published; no 1.147 types yet), `@vscode/test-electron` 3.1.0, `@vscode/vsce` 4.1.1, `mocha` 12.0.3 | `npm install --no-audit --no-fund` (0, 171 packages) |

Note: system Node (22, ABI 127) ≠ VS Code's Electron Node (24, ABI 148). Any native Node addon would need to be built against Electron ABI 148 — reinforcing the decision to keep native code in a separate Rust **executable** (not a `.node` addon); see ADR 0001.

## 2. Prototype

Path: `prototypes/vscode-comments/` (disposable; plain CommonJS, no build step; not production scaffolding).

- `src/extension.js` — registers a `TextDocumentContentProvider` for scheme `agentstudio-proto:` (URIs encode snapshot + revision + side, e.g. `agentstudio-proto:/snap-0001/base/sample.ts?side=old`), a `CommentController` with a `commentingRangeProvider` that records every document it is asked about, opens `vscode.diff(left, right)`, and creates one comment thread on the **left (original)** and one on the **right (modified)** URI. Manifest sets `capabilities.untrustedWorkspaces.supported=false`; the worker helper also refuses when `workspace.isTrusted` is false.
- `src/protocol.js`, `src/worker.js`, `src/workerClient.js` — bundled worker started with `process.execPath` (VS Code's Electron binary) and `ELECTRON_RUN_AS_NODE=1`, explicit minimal env (extension-host env not forwarded), `execArgv: []`. Two transports: (a) `child_process.fork` IPC channel with `serialization: 'json'`; (b) a private inherited pipe on **fd 3** with uint32 big-endian length-prefixed JSON frames. Versioned `hello`/`hello_ack`/`hello_reject` handshake, 64 KiB message cap, structural validation, request (has `id`) vs notification (no `id`) separation. stdout is ignored; never used for protocol.
- `test/runTest.js` + `test/suite/*.js` — `@vscode/test-electron` `runTests` with `vscodeExecutablePath=/usr/share/code/code` (no download), temp `--user-data-dir`/`--extensions-dir`, `--disable-extensions`.
- `test/worker-node-check.js` — plain-Node smoke check of the worker protocol.
- `bin/linux-x64/agentstudio-core` — 135-byte shell-script **placeholder** (mode 755) standing in for the Rust native binary.

## 3. Results

### 3.1 Comments on both sides of a native diff — **YES, at API level [EXEC]; visual rendering not machine-verified**

Command: `cd prototypes/vscode-comments && npm test` → **exit 0**, mocha **12 passing, 0 failing** (VS Code 1.147.0 test instance, `workspace.isTrusted = true`, empty window). Evidence: `prototypes/vscode-comments/evidence/test-run.summary.log` (full log `evidence/test-run.full.log`, 442+ lines; scanned for secrets: none).

Observed (verbatim from the log):

```
[evidence] diff tab original = agentstudio-proto:/snap-0001/base/sample.ts?side%3Dold modified = agentstudio-proto:/snap-0001/rev-0001/sample.ts?side%3Dnew
[evidence] visibleTextEditors = ['agentstudio-proto:/snap-0001/base/sample.ts?side%3Dold', 'agentstudio-proto:/snap-0001/rev-0001/sample.ts?side%3Dnew']
[evidence] commentingRangeRequests = ["agentstudio-proto:/snap-0001/base/sample.ts?side%3Dold","agentstudio-proto:/snap-0001/rev-0001/sample.ts?side%3Dnew"]
[evidence] threads = [{"uri":"agentstudio-proto:/snap-0001/base/sample.ts?side%3Dold","line":1,"label":"old-side"},{"uri":"agentstudio-proto:/snap-0001/rev-0001/sample.ts?side%3Dnew","line":1,"label":"new-side"}]
```

Interpretation:
1. `vscode.diff` produced a native `TabInputTextDiff` whose `original`/`modified` are our two virtual URIs. [EXEC]
2. Both diff sides are exposed as `window.visibleTextEditors`. [EXEC]
3. VS Code invoked `commentingRangeProvider.provideCommentingRanges` for **both** the original and the modified document — i.e. the workbench treats both sides of the diff as commentable for this controller. [EXEC]
4. `createCommentThread` on each URI succeeded; threads retain uri/range/comments. [EXEC]
5. `vscode.d.ts` 1.146.0: "The comment thread will be displayed in visible text editors (if the resource matches) and Comments Panel once created." Combined with (2), threads on both URIs are expected to render inline on both sides. [DOC — `node_modules/@types/vscode/index.d.ts` `CommentController.createCommentThread`; https://code.visualstudio.com/api/references/vscode-api#CommentController]

Limitation: the extension API does not expose whether a thread widget was actually painted. No screenshot was taken (would capture the user's whole desktop; privacy). **Manual confirmation step (pending, human):** run `code --extensionDevelopmentPath=$PWD/prototypes/vscode-comments --user-data-dir /tmp/as-proto-ud`, then run command *"Agent Studio Proto: Open review diff with comments"*, and confirm an expanded thread on line 2 of both panes. Until a human confirms, treat rendering as **unverified**; the API-level path is proven.

Fallback (if human check fails or a future pinned VS Code regresses): per DESIGN §1.3, a focused custom review webview (nonce CSP, sanitized Markdown, typed messages only) rendering old/new hunks with its own anchors (side, range, content hash, context per §8.2), plus explicit jump-to-source commands opening the virtual URI at the anchor. Keep the same anchor model so it is UI-independent. The stage-01+ e2e suite should keep the `commentingRangeRequests` both-sides assertion as a regression canary on each pinned VS Code version.

### 3.2 Bundled worker [EXEC]

Same test run (inside the VS Code extension host):

| Case | Result |
|---|---|
| fork IPC, offer `[1]` | `hello_ack` v1; worker runtime `{"node":"24.22.1","electron":"43.8.9","modules":"148","electronRunAsNode":true}` = host versions; `ping` → `pong` |
| fork IPC, offer `[2]` (mismatch) | `hello_reject "no common version; worker supports 1"`, worker exit 3 |
| fork IPC, request before hello | rejected, exit 2 |
| fork IPC, notification carrying `id` | rejected `invalid message: notification must not carry id`, exit 5 |
| fork IPC, >64 KiB hello | rejected `message exceeds cap`, exit 4 (**post-parse** check — see below) |
| fd3 framed, offer `[1]` / `[7]` | ack + pong / reject exit 3 |
| fd3 framed, header length 65537 | rejected `frame length 65537 exceeds cap 65536` **before reading/parsing the body**, exit 6 |

Plain-Node check: `npm run test:worker-node` → exit 0, "4 checks passed; node 22.22.1".

Findings:
- `process.execPath` in the extension host is `/usr/share/code/code`; with `ELECTRON_RUN_AS_NODE=1` the worker runs on the bundled Node 24.22.1 — **no system Node needed** for the shipped VSIX. [EXEC]
- The extension host itself reports `process.type = utility` and `execArgv = ["--dns-result-order=ipv4first","--experimental-network-inspection","--expose-gc"]`. `fork()` inherits `execArgv` by default → production must pass `execArgv: []` (or an explicit allowlist). [EXEC]
- `require('electron')` in the extension host returns an object but `utilityProcess` is `undefined`: Electron's `utilityProcess` (main-process-only API, https://www.electronjs.org/docs/latest/api/utility-process) is **not available to extensions**. Use `child_process`. [EXEC + DOC]
- Node's fork IPC deserializes before user code sees a message, so a size cap there is advisory; a hard pre-parse cap requires our own length-prefixed framing on a private pipe (demonstrated on fd 3). [EXEC + INFER]
- `ELECTRON_RUN_AS_NODE` leaking to grandchildren can break tools that expect plain Node (e.g. https://github.com/kahole/edamagit/pull/305). Workers must strip it from any env they pass to tool processes (tool spawning belongs to the Rust broker anyway). [DOC]

### 3.3 Platform-specific VSIX packaging [EXEC]

```
npx vsce package --target linux-x64 --allow-missing-repository --out agentstudio-proto-linux-x64.vsix   -> exit 0, "Packaged ... (10 files, 9.24 KB)"
unzip -l agentstudio-proto-linux-x64.vsix                                                               -> exit 0
```

Contents (`evidence/vsix-contents.txt`): `extension.vsixmanifest`, `[Content_Types].xml`, `extension/{LICENSE.txt,readme.md,package.json}`, `extension/src/{extension,protocol,worker,workerClient}.js`, `extension/bin/linux-x64/agentstudio-core`. `unzip -Z` shows `-rwxr-xr-x ... unx` for the placeholder binary (**exec bit preserved** when packaged on Linux). Manifest: `TargetPlatform="linux-x64"`. sha256 `3dde77d6d3070a01d8e202907378775bdaceb591a9199d21bfd3246fb7fc8a8c`.

- First attempt accidentally included `evidence/*.log` (30 KB test log) because `.vscodeignore` is a denylist. Production packaging must use an allowlist (`files` in package.json or a strict `.vscodeignore`) plus a CI check of `vsce ls` output. [EXEC]
- Install into a throwaway profile: `code --user-data-dir $T/ud --extensions-dir $T/ext --install-extension ./agentstudio-proto-linux-x64.vsix` → exit 0, binary installed with mode `-rwxr-xr-x`. [EXEC]
- **Important:** a `--target darwin-arm64` VSIX of the same prototype also installed via the local CLI on linux-x64 with **exit 0 and no warning**. VS Code 1.147.0's local VSIX install did **not** enforce TargetPlatform in this test. Marketplace selection by platform is documented [DOC: https://code.visualstudio.com/api/working-with-extensions/publishing-extension#platformspecific-extensions], but the product must itself verify at activation that `process.platform`/`process.arch` match a bundled binary manifest (name, target, sha256, protocol version) and **fail closed** (disable execution features) otherwise. [EXEC + INFER]
- Supported `--target` values [DOC, same URL]: win32-x64, win32-arm64, linux-x64, linux-arm64, linux-armhf, alpine-x64, alpine-arm64, darwin-x64, darwin-arm64, web. Packaging on Windows loses POSIX exec bits [DOC] → build Linux/macOS VSIXs on Linux/macOS CI.
- vsce prompts interactively if LICENSE is missing / warns on missing `repository`; the prototype includes a placeholder LICENSE and uses `--allow-missing-repository`. Project license remains undecided (separate Stage 00 ADR).

### 3.4 Workspace trust [DOC; partially EXEC]

`capabilities.untrustedWorkspaces.supported: false` → extension not activated in Restricted Mode; `'limited'` allows partial features with `workspace.isTrusted` / `onDidGrantWorkspaceTrust` gating (https://code.visualstudio.com/api/extension-guides/workspace-trust). Prototype uses `false` and additionally checks `isTrusted` before spawning. Only the trusted path was executed (empty window, `isTrusted = true`); the untrusted path was **not run**. Recommendation for production: `'limited'` (read-only review UI may work untrusted) with all process execution gated on trust, decided in a later ADR.

### 3.5 Test tooling [DOC + EXEC]

`@vscode/test-electron` `runTests({ vscodeExecutablePath, launchArgs })` works with the installed binary, avoiding a network download (https://code.visualstudio.com/api/working-with-extensions/testing-extension). `@vscode/test-cli` (0.0.15) with `.vscode-test.mjs` is the documented higher-level runner; not used here to keep the prototype minimal. Headless Linux CI needs xvfb (not installed here); this run used the live desktop and briefly opened VS Code windows.

## 4. Commands and exit codes

| # | Command (cwd `prototypes/vscode-comments` unless noted) | Exit |
|---|---|---|
| 1 | `code --version` | 0 |
| 2 | `ELECTRON_RUN_AS_NODE=1 /usr/share/code/code -p 'JSON.stringify({node:...,electron:...})'` | 0 |
| 3 | `node test/worker-node-check.js` (before npm install) | 0 |
| 4 | `npm install --no-audit --no-fund` | 0 |
| 5 | `timeout 240 npm test` (3 runs; final run adds the electron-module probe → 12 passing) | 0, 0, 0 |
| 6 | `npx vsce package --target linux-x64 --allow-missing-repository --out agentstudio-proto-linux-x64.vsix` (2 runs; second after excluding `evidence/**`) | 0, 0 |
| 7 | `unzip -l agentstudio-proto-linux-x64.vsix`; `unzip -Z ... \| grep agentstudio-core` | 0 |
| 8 | `code --user-data-dir $T/ud --extensions-dir $T/ext --install-extension ./agentstudio-proto-linux-x64.vsix` | 0 |
| 9 | `npx vsce package --target darwin-arm64 ... --out /tmp/agentstudio-proto-darwin-arm64.vsix` then install as in 8 | 0, 0 (not rejected) |

Temp profiles under `/tmp/agentstudio-*` were deleted afterwards.

## 5. Unknowns / not run / fail-closed boundaries

- Visual rendering of both inline threads: **unverified** (human step in §3.1).
- Untrusted-workspace path, Remote/WSL/Codespaces extension hosts, web target: **not run**. Remote extension hosts run on plain Node (not Electron) — `ELECTRON_RUN_AS_NODE` is harmless there but the bundled native binary must match the *remote* platform. Until tested, Agent Studio execution features are unsupported in remote/web hosts (fail closed).
- Only linux-x64 executed. macOS/Windows packaging, signing/notarization and Windows named-pipe transport: **not run**.
- `@types/vscode` latest is 1.146.0 while the installed VS Code is 1.147.0; pin `engines.vscode` to the minimum tested version.
- Electron/Node versions change with each VS Code release; the handshake must include runtime/protocol versions and the e2e suite must run on the minimum and current pinned VS Code.
