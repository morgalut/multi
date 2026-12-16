import * as assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { isRunPinnedToOlderPolicy } from "../../../src/webview/messages.js";
import { EXT_ID, getApi, waitFor, type Phase1State } from "./common.js";

const OUR_CHORD = "ctrl+alt+a";

function finishedRuns(api: AgentStudioTestApi): number {
  return api.events().filter((e) => e.payload.kind === "model.stream_finished").length;
}

/** Strips // and /* *\/ comments outside strings (default keybindings document is JSONC). */
function stripJsonComments(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += ch;
  }
  return out.replace(/,(\s*[\]}])/g, "$1");
}

export function registerPhase1(): void {
  suite("Agent Studio E2E — launch 1", () => {
    let api: AgentStudioTestApi;

    suiteSetup(async () => {
      api = await getApi();
    });

    test("activation smoke: runtime worker ready, trusted workspace, fresh PLAN · MANUAL session", async () => {
      console.log(
        "[evidence]",
        JSON.stringify({ vscode: vscode.version, node: process.versions.node, electron: process.versions["electron"], trusted: vscode.workspace.isTrusted, folder: vscode.workspace.workspaceFolders?.[0]?.uri.scheme }),
      );
      assert.equal(vscode.workspace.isTrusted, true);
      assert.deepEqual(api.runtimeStatus(), { status: "ready" });
      assert.ok(api.workerPid(), "worker pid");
      const s = api.session();
      assert.ok(s, "session exists");
      assert.equal(s.mode, "PLAN");
      assert.equal(s.policy, "MANUAL");
      assert.equal(s.policyVersion, 0);
      assert.equal(api.statusBarText(), "PLAN · MANUAL");
      assert.match(api.dbPath(), /[/\\]sessions[/\\][0-9a-f]{64}\.db$/);
      assert.equal(api.events()[0]?.payload.kind, "session.created");
    });

    test("every contributed command is registered", async () => {
      const ext = vscode.extensions.getExtension(EXT_ID);
      const contributed = ((ext?.packageJSON as { contributes: { commands: Array<{ command: string }> } }).contributes.commands ?? []).map((c) => c.command);
      // Reviewed command surface, including explicit read-only session-history recovery.
      assert.equal(contributed.length, 90);
      assert.ok(contributed.includes('agentStudio.tools'));
      assert.ok(contributed.includes('agentStudio.agents.create'));
      assert.ok(contributed.includes('agentStudio.agents.manage'));
      assert.ok(contributed.includes('agentStudio.patch.addFileComment'));
      assert.ok(contributed.includes('agentStudio.patch.fixComments'));
      assert.ok(contributed.includes("agentStudio.modelSettings"), "model settings gear command contributed");
      assert.equal(new Set(contributed).size, contributed.length, "command IDs must be unique");
      assert.ok(contributed.includes("agentStudio.resumeHistory"));
      assert.ok(contributed.includes("agentStudio.harness.inspect"));
      for (const action of ["preview", "clearCache"]) assert.ok(contributed.includes(`agentStudio.context.${action}`));
      for (const action of ["reviewFiles", "reviewSelection", "reviewPatch", "findings", "inspectFinding", "acceptFinding", "rejectFinding", "disputeFinding", "resolveFinding", "rereview", "createCorrectionPlan", "cancelReview", "memoryPolicy"]) {
        assert.ok(contributed.includes(`agentStudio.reviewer.${action}`));
      }
      for (const action of ["createPlan", "reviewPlan", "approvePlan", "runPlan", "approveEdits", "cancelTask", "resumeTask", "status", "timeline", "reviewPatch"]) {
        assert.ok(contributed.includes(`agentStudio.workflow.${action}`));
      }
      for (const action of ["draft", "submit", "review", "addComment", "resolveComment", "requestChanges", "reject", "apply", "rollback", "finalize", "runTest", "close"]) {
        assert.ok(contributed.includes(`agentStudio.patch.${action}`));
      }
      for (const action of ["add", "connect", "disconnect", "remove", "credential", "classify", "import", "toggle", "refresh", "configure", "signIn", "refreshAuth"]) {
        assert.ok(contributed.includes(`agentStudio.mcp.${action}`), `MCP command ${action} contributed`);
      }
      assert.ok(contributed.includes("agentStudio.runIsolatedCommand"), "Stage 02 isolated-command entry point is contributed");
      for (const c of ["agentStudio.addModelConnection", "agentStudio.removeModelConnection", "agentStudio.selectModel", "agentStudio.refreshModels"]) {
        assert.ok(contributed.includes(c), `Stage 03 command ${c} is contributed`);
      }
      const all = new Set(await vscode.commands.getCommands(true));
      for (const c of contributed) assert.ok(all.has(c), `command ${c} registered`);
    });

    test("mode commands update the status bar and bump policyVersion; togglePolicy switches MANUAL/AUTO", async () => {
      const expected: Array<[string, string]> = [
        ["agentStudio.setMode.code", "CODE"],
        ["agentStudio.setMode.orchestrator", "ORCHESTRATOR"],
        ["agentStudio.setMode.reviewer", "REVIEWER"],
        ["agentStudio.setMode.plan", "PLAN"],
      ];
      let v = api.session()?.policyVersion ?? -1;
      for (const [cmd, mode] of expected) {
        await vscode.commands.executeCommand(cmd);
        await waitFor(() => api.session()?.mode === mode, `mode ${mode}`);
        assert.equal(api.session()?.policyVersion, ++v);
        assert.equal(api.statusBarText(), `${mode} · MANUAL`);
      }
      // Same mode again: no change, no version bump.
      await vscode.commands.executeCommand("agentStudio.setMode.plan");
      assert.equal(api.session()?.policyVersion, v);

      await vscode.commands.executeCommand("agentStudio.togglePolicy");
      await waitFor(() => api.session()?.policy === "AUTO", "policy AUTO");
      assert.equal(api.session()?.policyVersion, ++v);
      assert.equal(api.statusBarText(), "PLAN · AUTO");
      await vscode.commands.executeCommand("agentStudio.togglePolicy");
      await waitFor(() => api.session()?.policy === "MANUAL", "policy MANUAL");
      assert.equal(api.session()?.policyVersion, v + 1);
      assert.equal(api.statusBarText(), "PLAN · MANUAL");
      const kinds = api.events().map((e) => e.payload.kind);
      assert.equal(kinds.filter((k) => k === "session.mode_changed").length, 4);
      assert.equal(kinds.filter((k) => k === "session.policy_changed").length, 2);
    });

    test("the sidebar webview view resolves and rejects malformed webview messages", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.agentStudio");
      await waitFor(() => api.viewResolved(), "webview view resolved");
      // The bundled client script ran under the nonce CSP and its `ready` message passed validation.
      await waitFor(() => api.webviewClientReady(), "webview client script loaded and sent ready");
      for (const bad of [{ type: "runShell", argv: ["id"] }, { type: "send", text: "" }, { type: "setMode", mode: "ROOT" }, "x", null]) {
        const r = await api.postWebviewMessage(bad);
        assert.equal(r.accepted, false, JSON.stringify(bad));
      }
      const r = await api.postWebviewMessage({ type: "setMode", mode: "CODE" });
      assert.equal(r.accepted, true);
      await waitFor(() => api.session()?.mode === "CODE", "mode CODE via webview");
      assert.equal(api.statusBarText(), "CODE · MANUAL");
      assert.equal(api.viewState().modelLabel, "Configure a real API or local model using ⚙");
    });

    test("chat.send from the webview streams fake output to finished", async () => {
      const before = finishedRuns(api);
      const r = await api.postWebviewMessage({ type: "send", text: "hello from e2e" });
      assert.equal(r.accepted, true);
      await waitFor(() => finishedRuns(api) === before + 1, "stream finished");
      const t = api.viewState().transcript;
      const last = t.filter((x) => x.kind === "assistant").pop();
      assert.ok(last && last.kind === "assistant");
      assert.equal(last.state, "finished");
      assert.equal(last.mode, "CODE");
      assert.equal(last.text, "[fake CODE] hello from e2e");
      const deltas = api.events().filter((e) => e.payload.kind === "model.text_delta").length;
      assert.ok(deltas >= 2, `streamed in ${deltas} deltas`);
      assert.equal(api.viewState().activeRun, null);
    });

    test("a mode change during a run leaves the run pinned to its starting mode; cancel works", async () => {
      const { runId } = await api.send("x".repeat(600)); // ~76 deltas x 30 ms
      await waitFor(() => api.viewState().activeRun?.runId === runId, "run active");
      await vscode.commands.executeCommand("agentStudio.setMode.reviewer");
      await waitFor(() => api.session()?.mode === "REVIEWER", "mode REVIEWER");
      const vs = api.viewState();
      assert.equal(vs.activeRun?.mode, "CODE", "run stays pinned to CODE");
      assert.ok(isRunPinnedToOlderPolicy(vs), "UI flags the pinned run");
      const r = await api.postWebviewMessage({ type: "cancel" });
      assert.equal(r.accepted, true);
      await waitFor(() => api.events().some((e) => e.payload.kind === "model.stream_cancelled" && e.payload.runId === runId), "run cancelled");
      const entry = api.viewState().transcript.find((x) => x.key === `a-${runId}`);
      assert.ok(entry && entry.kind === "assistant" && entry.state === "cancelled" && entry.mode === "CODE");
      assert.equal(api.viewState().activeRun, null);
    });

    test("output channel has one structured JSON line per event", () => {
      const lines = api.outputLines().map((l) => JSON.parse(l) as { type: string; seq?: number; kind?: string });
      const eventLines = lines.filter((l) => l.type === "event");
      assert.equal(eventLines.length, api.events().length);
      assert.deepEqual(
        eventLines.map((l) => l.seq),
        api.events().map((e) => e.seq),
      );
      assert.ok(lines.some((l) => l.type === "worker"), "worker stderr is forwarded");
      assert.ok(!api.outputLines().some((l) => l.includes("hello from e2e")), "chat text is not logged");
    });

    test("restartRuntime restores the same session with the same events (no duplicates)", async () => {
      const sid = api.session()?.id;
      const ids = api.events().map((e) => e.id);
      const pid = api.workerPid();
      const status = await vscode.commands.executeCommand<string>("agentStudio.restartRuntime");
      assert.equal(status, "ready");
      assert.notEqual(api.workerPid(), pid, "a new worker process");
      assert.equal(api.session()?.id, sid);
      const after = api.events().map((e) => e.id);
      assert.deepEqual(after, ids);
      assert.equal(new Set(after).size, after.length);
      assert.equal(api.statusBarText(), "REVIEWER · MANUAL");
    });

    test("keybindings: no VS Code default binding uses the ctrl+alt+a chord prefix", async function () {
      let text: string;
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse("vscode://defaultsettings/keybindings.json"));
        text = doc.getText();
      } catch (e) {
        console.log(`[evidence] default keybindings document unavailable: ${e instanceof Error ? e.message : String(e)}`);
        this.skip();
        return;
      }
      const defaults = JSON.parse(stripJsonComments(text)) as Array<{ key: string; command: string }>;
      // The document lists core + built-in extension defaults and this extension's contributed bindings.
      const using = defaults.filter((k) => k.key.toLowerCase() === OUR_CHORD || k.key.toLowerCase().startsWith(`${OUR_CHORD} `));
      const ours = using.filter((k) => k.command.startsWith("agentStudio."));
      const clashes = using.filter((k) => !k.command.startsWith("agentStudio."));
      console.log(`[evidence] keybindings parsed: ${defaults.length}; ours: ${JSON.stringify(ours)}; other entries using ${OUR_CHORD}: ${JSON.stringify(clashes)}`);
      assert.ok(defaults.length > 100);
      assert.equal(ours.length, 5);
      assert.deepEqual(clashes, []);
    });

    suiteTeardown(() => {
      const s = api.session();
      if (!s) return;
      const state: Phase1State = { sessionId: s.id, eventIds: api.events().map((e) => e.id), statusBarText: api.statusBarText(), policyVersion: s.policyVersion };
      const file = process.env["AS_E2E_STATE"];
      if (file) writeFileSync(file, JSON.stringify(state));
    });
  });
}
