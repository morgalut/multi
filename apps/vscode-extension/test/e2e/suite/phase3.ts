import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { SafetyRunState } from "@agent-studio/contracts";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import type { ScriptedDecision } from "../../../src/scripted-approval.js";
import { getApi, waitFor } from "./common.js";

const COMMAND = "agentStudio.runIsolatedCommand";

interface LogLine {
  type: string;
  level?: string;
  message?: string;
  decision?: string;
  requestDigest?: string;
  state?: string;
  exitCode?: number | null;
}

/** Path -> sha256(mode + content) for every entry below root, including .git. Fails on symlinks. */
function treeDigest(root: string, dir = root, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = full.slice(root.length + 1);
    const st = lstatSync(full);
    assert.ok(!st.isSymbolicLink(), `unexpected symlink ${rel}`);
    if (st.isDirectory()) {
      out.set(`${rel}/`, String(st.mode));
      treeDigest(root, full, out);
    } else out.set(rel, createHash("sha256").update(String(st.mode)).update(readFileSync(full)).digest("hex"));
  }
  return out;
}

interface Outcome {
  prompt: string | undefined;
  result: SafetyRunState | undefined;
  log: LogLine[];
}

/** Invokes the real palette command with scripted human answers and returns what was newly shown/logged. */
async function runScripted(api: AgentStudioTestApi, argv: readonly string[], decision: ScriptedDecision): Promise<Outcome> {
  const prompts = api.isolatedCommandPrompts().length;
  const results = api.isolatedCommandResults().length;
  const lines = api.outputLines().length;
  api.scriptIsolatedCommand({ argv: JSON.stringify(argv), decision });
  await vscode.commands.executeCommand(COMMAND);
  const shown = api.isolatedCommandPrompts().slice(prompts);
  const finished = api.isolatedCommandResults().slice(results);
  assert.ok(shown.length <= 1 && finished.length <= 1, "one command invocation shows at most one approval and one result");
  return { prompt: shown[0], result: finished[0], log: api.outputLines().slice(lines).map((l) => JSON.parse(l) as LogLine) };
}

function shownDigest(prompt: string): string {
  const m = /^Command digest: ([0-9a-f]{64})$/m.exec(prompt);
  assert.ok(m?.[1], "approval text shows the command digest");
  return m[1];
}

function failures(log: readonly LogLine[]): string[] {
  return log.filter((l) => l.type === "log" && l.level === "warn" && l.message?.startsWith("operation failed:")).map((l) => l.message ?? "");
}

export function registerPhase3(): void {
  suite("Agent Studio E2E — launch 3 (Stage 02 isolated command, clean Git workspace)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi;
    let workspace: string;
    let baseline: Map<string, string>;

    const assertOriginalUnchanged = () => assert.deepEqual(treeDigest(workspace), baseline, "original workspace (including .git) is byte-for-byte unchanged");

    suiteSetup(async () => {
      api = await getApi();
      const ws = process.env["AS_E2E_WORKSPACE"];
      assert.ok(ws, "AS_E2E_WORKSPACE set");
      workspace = ws;
      assert.equal(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath, workspace);
      baseline = treeDigest(workspace);
      assert.ok(baseline.has("README.txt") && baseline.has("src/hello.txt") && baseline.has(".git/"));
    });

    test("PLAN mode offers CODE; declining runs nothing, before any argv prompt or approval", async () => {
      assert.equal(api.session()?.mode, "PLAN");
      const out = await runScripted(api, ["/bin/busybox", "printf", "nope"], "approve");
      assert.equal(out.prompt, undefined);
      assert.equal(out.result, undefined);
      assert.equal(api.modelUiPrompts().at(-1)?.title, "Switch to CODE mode?");
      assert.equal(api.session()?.mode, "PLAN");
      assert.deepEqual(failures(out.log), []);
      assert.deepEqual(out.log.filter((l) => l.type === "isolated_command_decision"), []);
    });

    test("approve: the exact argv runs in the sandbox snapshot and its output is surfaced", async () => {
      await vscode.commands.executeCommand("agentStudio.setMode.code");
      await waitFor(() => api.session()?.mode === "CODE", "mode CODE");
      const argv = ["/bin/busybox", "printf", "%s|%s", "sandbox-ok", "a b"];
      const out = await runScripted(api, argv, "approve");
      assert.deepEqual(failures(out.log), []);
      assert.ok(out.prompt, "approval text was shown");
      console.log(`[evidence] approval text:\n${out.prompt}`);
      assert.ok(out.prompt.includes(`Exact argv: ${JSON.stringify(argv)}`), "exact argv shown");
      assert.ok(out.prompt.includes(`Original workspace: ${JSON.stringify(workspace)} (outside the sandbox)`));
      assert.match(out.prompt, /^Base commit: [0-9a-f]{40}$/m);
      assert.match(out.prompt, /^Network: denied\./m);
      const digest = shownDigest(out.prompt);
      const decision = out.log.filter((l) => l.type === "isolated_command_decision");
      assert.deepEqual(decision.map((l) => [l.decision, l.requestDigest]), [["approve", digest]]);
      assert.ok(out.result, "result surfaced");
      console.log(`[evidence] sandbox result: ${JSON.stringify(out.result)}`);
      assert.equal(out.result.state, "finished");
      assert.equal(out.result.exitCode, 0);
      assert.equal(out.result.stdout, "sandbox-ok|a b");
      assert.equal(out.result.cancelled || out.result.timedOut || out.result.outputExceeded, false);
      const logged = out.log.filter((l) => l.type === "isolated_command_result");
      assert.deepEqual(logged.map((l) => [l.requestDigest, l.state, l.exitCode]), [[digest, "finished", 0]]);
      assertOriginalUnchanged();
    });

    test("approve: writes and deletes happen only in scratch; the original workspace is unchanged", async () => {
      for (const argv of [
        ["/bin/busybox", "touch", "created-in-scratch.txt"],
        ["/bin/busybox", "rm", "-f", "README.txt", "src/hello.txt"],
      ]) {
        const out = await runScripted(api, argv, "approve");
        assert.deepEqual(failures(out.log), []);
        assert.ok(out.prompt?.includes(`Exact argv: ${JSON.stringify(argv)}`));
        assert.equal(out.result?.state, "finished", JSON.stringify(out.result));
        assert.equal(out.result?.exitCode, 0, JSON.stringify(out.result));
        assertOriginalUnchanged();
      }
      // A fresh snapshot is taken per command: the scratch deletion above did not leak forward.
      const out = await runScripted(api, ["/bin/busybox", "cat", "src/hello.txt"], "approve");
      assert.equal(out.result?.exitCode, 0, JSON.stringify(out.result));
      assert.equal(out.result?.stdout, "original content\n");
      assertOriginalUnchanged();
    });

    test("ordinary command text runs against a selected project path after exact approval",async()=>{
      const count=api.isolatedCommandResults().length;
      api.scriptIsolatedCommand({argv:`/bin/busybox cat "${join(workspace,'src/hello.txt')}"`,decision:'approve'});
      await vscode.commands.executeCommand(COMMAND);
      const result=api.isolatedCommandResults()[count];assert.equal(result?.exitCode,0,JSON.stringify(result));assert.equal(result?.stdout,'original content\n');
      assert.ok(api.isolatedCommandPrompts().at(-1)?.includes('/work/src/hello.txt'));assertOriginalUnchanged();
    });
    test("deny: the approval is shown and recorded as denied; nothing runs", async () => {
      const argv = ["/bin/busybox", "touch", "denied.txt"];
      const out = await runScripted(api, argv, "deny");
      assert.ok(out.prompt, "approval text was shown");
      assert.ok(out.prompt.includes(`Exact argv: ${JSON.stringify(argv)}`));
      const digest = shownDigest(out.prompt);
      assert.deepEqual(out.log.filter((l) => l.type === "isolated_command_decision").map((l) => [l.decision, l.requestDigest]), [["deny", digest]]);
      assert.equal(out.result, undefined, "no result surfaced");
      assert.deepEqual(out.log.filter((l) => l.type === "isolated_command_result"), [], "no outcome recorded");
      assert.deepEqual(failures(out.log), []);
      assertOriginalUnchanged();
    });

    test("dismiss: closing the modal records no decision and runs nothing", async () => {
      const out = await runScripted(api, ["/bin/busybox", "touch", "dismissed.txt"], "dismiss");
      assert.ok(out.prompt, "approval text was shown");
      assert.deepEqual(out.log.filter((l) => l.type === "isolated_command_decision" || l.type === "isolated_command_result"), []);
      assert.equal(out.result, undefined);
      assert.deepEqual(failures(out.log), []);
      assertOriginalUnchanged();
    });

    test("refusal: untracked or modified workspace content is refused before any approval", async () => {
      const untracked = join(workspace, "untracked.txt");
      writeFileSync(untracked, "not committed\n");
      try {
        const out = await runScripted(api, ["/bin/busybox", "printf", "dirty"], "approve");
        console.log(`[evidence] untracked refusal: ${JSON.stringify(failures(out.log))}`);
        assert.equal(out.prompt, undefined, "no approval shown for a dirty workspace");
        assert.equal(out.result, undefined);
        assert.equal(failures(out.log).length, 1);
        assert.match(failures(out.log)[0] ?? "", /untracked/i);
      } finally {
        rmSync(untracked);
      }

      const tracked = join(workspace, "src", "hello.txt");
      const original = readFileSync(tracked);
      appendFileSync(tracked, "uncommitted edit\n");
      try {
        const out = await runScripted(api, ["/bin/busybox", "printf", "dirty"], "approve");
        console.log(`[evidence] modified-file refusal: ${JSON.stringify(failures(out.log))}`);
        assert.equal(out.prompt, undefined, "no approval shown for a modified tracked file");
        assert.equal(out.result, undefined);
        assert.equal(failures(out.log).length, 1);
      } finally {
        writeFileSync(tracked, original);
      }

      // Once clean again, the same flow succeeds: the refusals were caused by the dirty state.
      const out = await runScripted(api, ["/bin/busybox", "printf", "clean-again"], "approve");
      assert.deepEqual(failures(out.log), []);
      assert.equal(out.result?.stdout, "clean-again", JSON.stringify(out.result));
    });

    test("every result surfaced in this launch came from an approved, digest-matched decision", () => {
      const lines = api.outputLines().map((l) => JSON.parse(l) as LogLine);
      const approved = new Set(lines.filter((l) => l.type === "isolated_command_decision" && l.decision === "approve").map((l) => l.requestDigest));
      const results = lines.filter((l) => l.type === "isolated_command_result");
      assert.equal(results.length, api.isolatedCommandResults().length);
      for (const r of results) assert.ok(approved.has(r.requestDigest), `result ${r.requestDigest} has a matching approval`);
    });
  });
}
