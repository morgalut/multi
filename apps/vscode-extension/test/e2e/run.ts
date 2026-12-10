// E2E launcher: two VS Code launches (@vscode/test-electron) against the SAME isolated profile and workspace.
// Phase 1 exercises the extension; phase 2 is a fresh VS Code process that must restore the session.
// Uses the locally installed VS Code (no download) unless VSCODE_EXECUTABLE=download. Opens real windows
// on the current display (no xvfb).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
      },
      null,
      2,
    ),
  );
  const stateFile = join(tmp, "phase1-state.json");
  const exe = process.env["VSCODE_EXECUTABLE"] ?? "/usr/share/code/code";
  console.log(`[e2e] vscode=${exe === "download" ? "(download)" : exe} tmp=${tmp}`);

  const launchArgs = [
    workspace,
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
  ];
  let failed = false;
  for (const phase of ["1", "2"]) {
    console.log(`[e2e] ---- launch ${phase} ----`);
    try {
      await runTests({
        ...(exe === "download" ? {} : { vscodeExecutablePath: exe }),
        extensionDevelopmentPath,
        extensionTestsPath,
        launchArgs,
        extensionTestsEnv: { AS_E2E_PHASE: phase, AS_E2E_STATE: stateFile },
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

void main();
