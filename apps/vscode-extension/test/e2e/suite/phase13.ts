/** Live editor/native execution. Deterministic test model; no provider-quality claim. */
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi } from "./common.js";
export function registerPhase13(): void {
  suite("Agent Studio E2E — direct chat edits", function () {
    this.timeout(120_000);
    let api: AgentStudioTestApi;
    const target = join(process.env["AS_E2E_WORKSPACE"]!, "src/hello.txt");
    const unchanged = () => assert.equal(readFileSync(target, "utf8"), "original content\n");
    const action = async (action: string, answers: readonly string[] = []) => {
      const v = api.viewState().edit; assert.ok(v);
      const { requestId, sessionId, planRevisionId, planDigest, taskId, patchRevisionId } = v;
      api.scriptModelUi(answers);
      await api.postWebviewMessage({ type: "editAction", action, requestId, sessionId, planRevisionId, planDigest, taskId, patchRevisionId });
    };
    suiteSetup(async () => { api = await getApi(); assert.equal(api.protocolVersion(), 14); unchanged(); });
    test("PLAN refuses an edit before file selection or generation", async () => {
      api.scriptModelUi([]);
      await api.postWebviewMessage({ type: "edit", text: "Append the direct edit fixture marker." });
      assert.equal(api.viewState().edit, null); unchanged();
      assert.equal(api.events().filter(e => e.payload.kind === "workflow.model_result").length, 0);
    });
    test("cancelled file selection leaves no edit request", async () => {
      await vscode.commands.executeCommand("agentStudio.setMode.code"); api.scriptModelUi([]);
      await api.postWebviewMessage({ type: "edit", text: "Append the direct edit fixture marker." });
      assert.equal(api.viewState().edit, null); unchanged();
    });
    test("one coding call automatically stages a native diff without original writes", async () => {
      api.scriptModelUi([JSON.stringify(["src/hello.txt"])]);
      await api.postWebviewMessage({ type: "edit", text: "Append the direct edit fixture marker." });
      assert.equal(api.viewState().edit?.state, "review_pending", api.modelUiMessages().join("\n"));
      assert.ok(api.viewState().edit?.patchRevisionId); assert.equal(api.modelUiRemaining(), 0); unchanged();
      const calls = api.events().filter(e => e.payload.kind === "workflow.model_result");
      assert.equal(calls.length, 1); assert.equal(calls[0]?.payload.kind === "workflow.model_result" && calls[0].payload.phase, "code");
      assert.equal(api.events().filter(e => e.payload.kind === "workflow.decision").length, 0);
    });
    test("missing verification approval cannot apply", async () => {
      await action("apply"); unchanged(); assert.equal(api.viewState().edit?.state, "review_pending");
    });
    test("actually executes the required test in native scratch", async () => {
      await action("verify", [JSON.stringify(["/bin/busybox", "grep", "-F", "Agent Studio change:", "/work/src/hello.txt"]), "Approve Once"]);
      assert.equal(api.viewState().edit?.verification, "passed", api.modelUiMessages().join("\n")); unchanged();
    });
    test("missing exact apply approval leaves source unchanged", async () => { await action("apply"); unchanged(); });
    test("exact apply approval changes the real selected file", async () => {
      await action("apply", ["Approve and Apply"]);
      assert.equal(api.viewState().edit?.state, "applied", api.modelUiMessages().join("\n"));
      assert.match(readFileSync(target, "utf8"), /Agent Studio change:/);
    });
    test("restart refresh is read-only and exact rollback restores original bytes", async () => {
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await action("refresh"); assert.equal(api.viewState().edit?.state, "applied");
      await action("rollback", ["Approve and Roll Back"]);
      assert.equal(api.viewState().edit?.state, "rolled_back", api.modelUiMessages().join("\n")); unchanged();
    });
  });
}
