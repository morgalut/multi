/** Stage10 compatibility UI and logging. External processes/accounts are deliberately never opened. */
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";
export function registerPhase11(): void {
  suite("Agent Studio E2E — launch 11 (external harness compatibility)", function () {
    this.timeout(30000); let api: AgentStudioTestApi;
    suiteSetup(async () => { api = await getApi(); assert.equal(api.protocolVersion(), 11); });
    test("explains Codex containment gaps in the UI and durable activity log without changing model/session", async () => {
      const before = api.session(), model = api.binding();
      api.scriptModelUi(["Codex App Server"]); await vscode.commands.executeCommand("agentStudio.harness.inspect"); assert.equal(api.modelUiRemaining(), 0);
      assert.ok(api.modelUiMessages().some(message => message.includes("Codex App Server is disabled") && message.includes("TOOL_MEDIATION_UNVERIFIED") && message.includes("experimental native bridge")), api.modelUiMessages().join("\n"));
      await waitFor(() => api.events().some(e => e.payload.kind === "harness.compatibility_checked" && e.payload.harness === "codex_app_server"), "durable harness assessment");
      assert.ok(api.viewState().transcript.some(e => e.kind === "notice" && e.text.includes("External harness codex_app_server: disabled")));
      assert.deepEqual(api.session(), before); assert.deepEqual(api.binding(), model); assert.ok(!api.events().some(e => e.payload.kind === "model.stream_started"));
    });
    test("keeps ACP and Claude subscription launch disabled and does not offer account inputs", async () => {
      for (const label of ["Agent Client Protocol", "Claude Code"]) { api.scriptModelUi([label]); await vscode.commands.executeCommand("agentStudio.harness.inspect"); assert.equal(api.modelUiRemaining(), 0); }
      assert.ok(api.modelUiMessages().some(m => m.includes("Claude Code is disabled")));
      assert.ok(api.modelUiPrompts().every(p => p.kind === "pick"));
    });
    test("replays the assessment after runtime restart with original event identity", async () => {
      const id = api.events().find(e => e.payload.kind === "harness.compatibility_checked")!.id;
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await waitFor(() => api.events().some(e => e.id === id), "harness event replay");
      assert.equal(api.events().filter(e => e.id === id).length, 1); assert.ok(api.viewState().transcript.some(e => e.kind === "notice" && e.text.includes("External harness")));
    });
  });
}
