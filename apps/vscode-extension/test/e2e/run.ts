// E2E launcher: VS Code launches (@vscode/test-electron) against an isolated throwaway profile.
// Phase 1 exercises the extension; phase 2 is a fresh VS Code process on the SAME profile and workspace that must
// restore the session. Phase 3 opens a separate clean Git workspace and drives the Stage 02 isolated-command
// approval flow through the real runtime worker, native broker and Bubblewrap sandbox (native binaries are built
// by `build.mjs --native` before this runner starts). Phase 4 opens a third folder and drives the Stage 03 model
// gateway against a loopback mock OpenAI-compatible server started inside the test; its VS Code SecretStorage uses
// the throwaway profile's basic password store (never the user's keyring).
import { execFileSync } from "node:child_process";
// Uses the locally installed VS Code (no download) unless VSCODE_EXECUTABLE=download. Opens real windows
// on the current display (no xvfb).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  const extensionDevelopmentPath = resolve(__dirname, "../..");
  const extensionTestsPath = resolve(__dirname, "suite/index.js");
  const tmp = mkdtempSync(join(tmpdir(), "agent-studio-e2e-"));
  const userData = join(tmp, "user-data");
  const workspace = join(tmp, "workspace");
  mkdirSync(join(userData, "User"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "README.txt"), "Agent Studio E2E workspace\n");
  const png=readFileSync(join(extensionDevelopmentPath,"media/icon.png"));
  const gitWorkspace = join(tmp, "git-workspace");
  createCleanGitWorkspace(gitWorkspace,{"image.png":png});
  const modelWorkspace = join(tmp, "model-workspace");
  mkdirSync(modelWorkspace, { recursive: true });
  writeFileSync(join(modelWorkspace, "README.txt"), "Agent Studio E2E model gateway workspace\n");
  const mcpWorkspace = join(tmp, "mcp-workspace");
  createCleanGitWorkspace(mcpWorkspace);
  const patchWorkspace = join(tmp, "patch-workspace");
  createCleanGitWorkspace(patchWorkspace);
  const workflowWorkspace = join(tmp, "workflow-workspace");
  createCleanGitWorkspace(workflowWorkspace);
  const fixtureRoot = resolve(extensionDevelopmentPath, "../../fixtures/reviews");
  const reviewerWorkspace = join(tmp, "reviewer-workspace");
  createCleanGitWorkspace(reviewerWorkspace, {
    "src/validation.ts": readFileSync(join(fixtureRoot, "r004-duplicate-validation/vulnerable.ts"), "utf8"),
    "src/embedding.ts": readFileSync(join(fixtureRoot, "r003-repeated-embedding/vulnerable.ts"), "utf8"),
  });
  const orchestrationWorkspace = join(tmp, "orchestration-workspace");
  createCleanGitWorkspace(orchestrationWorkspace, { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 2;\n" });
  const contextWorkspace = join(tmp, "context-workspace");
  createCleanGitWorkspace(contextWorkspace, { "src/context.ts": "export function normalizeEmailAddress(value: string) { return value.trim(); }\n" });
  const harnessWorkspace = join(tmp, "harness-workspace");
  createCleanGitWorkspace(harnessWorkspace);
  const projectWorkspace=join(tmp,"project-workspace");
  createCleanGitWorkspace(projectWorkspace,{"src/example.ts":"export const projectMarker = 'violet-bridge';\n"});
  const editWorkspace=join(tmp,"edit-workspace");
  createCleanGitWorkspace(editWorkspace,{"home.png":png,"document.png":png,"sign-in.png":png});
  const gitSetupWorkspace=join(tmp,"git-setup-workspace");
  mkdirSync(gitSetupWorkspace);writeFileSync(join(gitSetupWorkspace,'README.md'),'Local Git setup fixture\n');writeFileSync(join(gitSetupWorkspace,'main.sh'),'#!/bin/sh\nprintf "Original\\n"\n');writeFileSync(join(gitSetupWorkspace,'.gitignore'),'.env\n');writeFileSync(join(gitSetupWorkspace,'.env'),'PRIVATE_FIXTURE_NOT_A_PROVIDER_KEY=keep-local\n');
  const agentWorkspace=join(tmp,"agent-workspace");
  createCleanGitWorkspace(agentWorkspace,{"src/hello.txt":"original content\n","tests/check.sh":"#!/bin/sh\ngrep -F 'Untrusted test/validation feedback' /work/src/hello.txt >/dev/null || { echo 'Missing repair marker'; exit 1; }\nprintf 'repair verified\\n'\n"});
  const folderFor = (phase: string) => (phase === "15" ? gitSetupWorkspace : phase === "14" ? agentWorkspace : phase === "13" ? editWorkspace : phase === "12" ? projectWorkspace : phase === "11" ? harnessWorkspace : phase === "10" ? contextWorkspace : phase === "9" ? orchestrationWorkspace : phase === "8" ? reviewerWorkspace : phase === "7" ? workflowWorkspace : phase === "6" ? patchWorkspace : phase === "5" ? mcpWorkspace : phase === "3" ? gitWorkspace : phase === "4" ? modelWorkspace : workspace);
  // Workspace trust is disabled in this throwaway profile only, so the test workspace is trusted.
  writeFileSync(
    join(userData, "User", "settings.json"),
    JSON.stringify(
      {
        "security.workspace.trust.enabled": false,
        "workbench.startupEditor": "none",
        "update.mode": "none",
        "extensions.autoUpdate": false,
        "extensions.autoCheckUpdates": false,
        "telemetry.telemetryLevel": "off",
        "window.restoreWindows": "none",
        "files.autoSave": "off",
      },
      null,
      2,
    ),
  );
  const stateFile = join(tmp, "phase1-state.json");
  const exe = process.env["VSCODE_EXECUTABLE"] ?? "/usr/share/code/code";
  console.log(`[e2e] vscode=${exe === "download" ? "(download)" : exe} tmp=${tmp}`);

  const launchArgs = (folder: string, extra: readonly string[] = []) => [
    folder,
    "--user-data-dir",
    userData,
    "--extensions-dir",
    join(tmp, "extensions"),
    "--disable-extensions",
    "--disable-gpu",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
    "--new-window",
    ...extra,
  ];
  let failed = false;
  const allPhases = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"];
  const phases = process.env["AS_E2E_PHASES"]?.split(",") ?? allPhases;
  if (!phases.length || new Set(phases).size !== phases.length || phases.some(p => !allPhases.includes(p)) || phases.includes("2") && (!phases.includes("1") || phases.indexOf("1") > phases.indexOf("2"))) throw new Error("AS_E2E_PHASES must be distinct known phases; phase2 requires phase1 first.");
  for (const phase of phases) {
    console.log(`[e2e] ---- launch ${phase} ----`);
    try {
      await runTests({
        ...(exe === "download" ? {} : { vscodeExecutablePath: exe }),
        extensionDevelopmentPath,
        extensionTestsPath,
        launchArgs: launchArgs(folderFor(phase), ["4", "5"].includes(phase) ? ["--password-store=basic"] : []),
        extensionTestsEnv: { AS_E2E_PHASE: phase, AS_E2E_STATE: stateFile, AS_E2E_WORKSPACE: folderFor(phase), AS_E2E_FIXTURE_ROOT: fixtureRoot },
      });
    } catch (e) {
      console.error(`[e2e] launch ${phase} FAILED: ${e instanceof Error ? e.message : String(e)}`);
      failed = true;
      break;
    }
  }
  if (failed) {
    console.error(`[e2e] keeping ${tmp} for inspection`);
    process.exit(1);
  }
  rmSync(tmp, { recursive: true, force: true });
  console.log("[e2e] all launches passed");
}

/**
 * A clean, committed, text-only Git repository with no untracked content or symlinks: the snapshot shape the
 * native broker accepts (crates/native-core/src/workspace.rs). Global and system Git config are ignored.
 */
function createCleanGitWorkspace(dir: string, extraFiles: Readonly<Record<string, string | Uint8Array>> = {}): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "README.txt"), "Agent Studio E2E Git workspace\n");
  writeFileSync(join(dir, "src", "hello.txt"), "original content\n");
  for (const [path, text] of Object.entries(extraFiles)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: dir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Agent Studio E2E",
    GIT_AUTHOR_EMAIL: "e2e@invalid",
    GIT_COMMITTER_NAME: "Agent Studio E2E",
    GIT_COMMITTER_EMAIL: "e2e@invalid",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  };
  const git = (...args: string[]) => execFileSync("/usr/bin/git", args, { cwd: dir, env, stdio: ["ignore", "pipe", "inherit"] });
  git("init", "--quiet", "--initial-branch=main", "--object-format=sha1");
  git("add", "README.txt", "src/hello.txt", ...Object.keys(extraFiles));
  git("commit", "--quiet", "--no-gpg-sign", "-m", "e2e base");
}

void main();
