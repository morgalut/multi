/** Real editor/runtime/native Stage08 flow. All source writes occur in this disposable fixture only. */
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi } from "./common.js";

export function registerPhase9(): void {
  suite("Agent Studio E2E — launch 9 (bounded multi-model orchestration)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi, runId: string;
    const workspace = process.env["AS_E2E_WORKSPACE"]!;
    const files = ["src/a.ts", "src/b.ts"], originals = ["export const a = 1;\n", "export const b = 2;\n"];
    const unchanged = () => files.forEach((path, i) => assert.equal(readFileSync(join(workspace, path), "utf8"), originals[i]));
    const command = async (name: string, answers: readonly string[] = []) => { api.scriptModelUi(answers); await vscode.commands.executeCommand(`agentStudio.${name}`); };
    const config = () => {
      const connectionId = "fa4e0000-0000-4000-8000-000000000001";
      const writer = (id: string, path: string, modelId: string) => ({ id, role: "writer", dependsOn: [], readPaths: [path], writePaths: [path], instruction: "Add the authored fixture comment, preserving executable behavior.", priority: 0, maxOutputTokens: 2048, maxContextBytes: 16384, models: [{ connectionId, modelId }] });
      return JSON.stringify({ instruction: "Two disjoint authored offline corrections with independent advisory judge.", scope: files, tasks: [writer("writer_a", files[0]!, "fake-orchestrator-a"), writer("writer_b", files[1]!, "fake-orchestrator-b"), { id: "judge", role: "judge", dependsOn: ["writer_a", "writer_b"], readPaths: files, writePaths: [], instruction: "Inspect both authored comment-only changes.", priority: 0, maxOutputTokens: 2048, maxContextBytes: 32768, models: [{ connectionId, modelId: "fake-orchestrator-judge" }] }], policy: { maxConcurrency: 2, maxPerProvider: 2, maxPerResource: 2, maxCalls: 6, maxTokens: 200000, maxCostMicroUsd: 600000, unknownCost: "reserve", unknownCostReserveMicroUsd: 100000, timeoutMs: 30000, maxAttempts: 1, dataPolicy: "local_only" } });
    };
    suiteSetup(async () => { api = await getApi(); assert.equal(api.protocolVersion(), 16); await vscode.commands.executeCommand("agentStudio.setMode.orchestrator"); await vscode.commands.executeCommand("agentStudio.togglePolicy"); assert.equal(api.session()?.policy, "AUTO"); unchanged(); });
    test("captured DAG requires exact human plan approval even in Auto", async () => {
      await command("orchestrator.create", [config(), "Capture Plan"]);
      const run = api.orchestrationState().run;
      assert.ok(run, api.modelUiMessages().join("\n")); runId = run.plan.id;
      assert.equal(run.state, "proposed"); assert.equal(run.plan.tasks.length, 3); unchanged();
      await command("orchestrator.start");
      assert.equal(api.orchestrationState().run?.ledger.calls, 0);
      await command("orchestrator.autonomous", ["Cancel"]);
      assert.equal(api.orchestrationState().run?.ledger.calls, 0); unchanged();
      // Denial cancels the proposed plan. Capture a fresh exact plan for the enabled run.
      await command("orchestrator.create", [config(), "Capture Plan"]);
      runId=api.orchestrationState().run!.plan.id;
      assert.equal(api.orchestrationState().run?.state, "proposed"); unchanged();
    });
    test("two scoped model fixtures overlap in time, merge deterministically and retain unknown costs", async () => {
      await command("orchestrator.autonomous", ["Approve Plan"]);
      const run = api.orchestrationState().run!;
      assert.equal(run.state, "waiting_approval", api.modelUiMessages().join("\n"));
      assert.ok(run.tasks.every(t => t.state === "succeeded")); assert.equal(run.edits.length, 2);
      const a = run.tasks.find(t => t.id === "writer_a")!, b = run.tasks.find(t => t.id === "writer_b")!, judge = run.tasks.find(t => t.id === "judge")!;
      assert.notEqual(a.modelDigest, b.modelDigest);
      assert.ok(Date.parse(a.startedAt!) < Date.parse(b.finishedAt!) && Date.parse(b.startedAt!) < Date.parse(a.finishedAt!), "actual worker intervals must overlap");
      assert.ok(Date.parse(judge.startedAt!) >= Math.max(Date.parse(a.finishedAt!), Date.parse(b.finishedAt!)));
      assert.equal(judge.verdict, "accept"); assert.equal(run.ledger.calls, 3); assert.equal(run.ledger.unknownCalls, 3);
      assert.ok(run.ledger.chargedCostMicroUsd > 0, "unknown calls consume the explicitly reserved allowance"); unchanged();
    });
    test("merged batch has separate approval and only materializes private scratch", async () => {
      await command("orchestrator.integrate", ["Integrate Scratch"]);
      assert.equal(api.orchestrationState().run?.patchRevisionId, null); unchanged();
      await command("orchestrator.approveEdits", ["Approve Merged Edits"]);
      await command("orchestrator.integrate", ["Integrate Scratch"]);
      assert.equal(api.orchestrationState().run?.state, "review_pending", api.modelUiMessages().join("\n"));
      assert.ok(api.orchestrationState().run?.patchRevisionId); unchanged();
      await command("orchestrator.reviewPatch", ["src/a.ts"]);
      const diffTabs=vscode.window.tabGroups.all.flatMap(group=>group.tabs).filter(tab=>tab.input instanceof vscode.TabInputTextDiff);
      const previews=vscode.workspace.textDocuments.filter(doc=>doc.uri.scheme==='agentstudio-review');
      assert.ok(diffTabs.length>=2,'all changed files must open in native diff tabs');
      assert.ok(previews.some(doc=>doc.getText().includes('// Agent Studio orchestration: writer_a')));
      assert.ok(previews.some(doc=>doc.getText().includes('// Agent Studio orchestration: writer_b')));unchanged();
    });
    test("exact native verification cannot bypass the mandatory standalone reviewer gate", async () => {
      await command("patch.runTest", ['["/bin/true"]', "Approve Once"]);
      await command("patch.apply", ["Approve and Apply"]); unchanged();
      assert.equal(api.orchestrationState().run?.reviewerReviewId, null);
      assert.ok(api.modelUiMessages().some(m => /standalone review|reviewer gate/i.test(m)), api.modelUiMessages().join("\n"));
      await vscode.commands.executeCommand("agentStudio.setMode.reviewer");
      await command("orchestrator.reviewerGate", ["Run Read-only Review"]);
      assert.ok(api.orchestrationState().run?.reviewerReviewId, api.modelUiMessages().join("\n")); unchanged();
      await vscode.commands.executeCommand("agentStudio.setMode.orchestrator");
      await command("orchestrator.reviewPatch", ["src/a.ts"]);
      await command("patch.apply", ["Approve and Apply"]);
      files.forEach((path, i) => assert.equal(readFileSync(join(workspace, path), "utf8"), `${originals[i]}// Agent Studio orchestration: writer_${i === 0 ? "a" : "b"}\n`));
    });
    test("restart restores evidence without replaying completed model or scratch operations", async () => {
      const previous = api.orchestrationState().run!;
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      api.scriptModelUi([runId]); await api.orchestrationRefresh();
      const retained = api.orchestrationState().run!;
      assert.equal(retained.plan.id, runId); assert.equal(retained.reviewerReviewId, previous.reviewerReviewId); assert.deepEqual(retained.ledger, previous.ledger); assert.deepEqual(retained.tasks, previous.tasks);
    });
  });
}
