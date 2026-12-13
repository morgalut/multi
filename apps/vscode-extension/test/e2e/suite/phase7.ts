/** Stage 06 single-model vertical slice; seventh isolated editor launch, disposable Git sources only. */
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";

export function registerPhase7(): void {
  suite("Agent Studio E2E — launch 7 (approved PLAN/CODE through patch review)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi;
    const original = "original content\n";
    const instruction = "Add a verified workflow footer";
    const target = join(process.env["AS_E2E_WORKSPACE"]!, "src", "hello.txt");
    let initialPlan: string;
    let firstPatch: string;
    const unchanged = () => assert.equal(readFileSync(target, "utf8"), original);
    const command = async (name: string, answers: readonly string[] = []) => {
      api.scriptModelUi(answers);
      await vscode.commands.executeCommand(`agentStudio.${name}`);
    };
    suiteSetup(async () => {
      api = await getApi();
      assert.equal(api.protocolVersion(), 10);
      assert.equal(api.session()?.mode, "PLAN");
      unchanged();
    });
    test("offline model creates a scoped immutable plan in read-only PLAN mode", async () => {
      await command("workflow.createPlan", [instruction, '["src/hello.txt"]', "The footer is present and existing content is retained"]);
      const plan = api.workflowState().plan;
      assert.ok(plan, api.modelUiMessages().join("\n"));
      initialPlan = plan.revision.id;
      assert.equal(plan.state, "proposed");
      assert.deepEqual(plan.revision.scope, ["src/hello.txt"]);
      assert.equal(plan.revision.contextFiles[0]?.text, original);
      assert.equal(api.workflowState().task, null);
      unchanged();
      await command("workflow.reviewPlan");
      assert.notEqual(vscode.window.activeTextEditor?.document.uri.scheme, "file");
    });
    test("CODE requires exact plan approval and generated edits remain virtual until approved", async () => {
      await vscode.commands.executeCommand("agentStudio.setMode.code");
      await command("workflow.runPlan");
      assert.equal(api.workflowState().task, null, "no task starts from an unapproved plan");
      await command("workflow.approvePlan", ["Approve Plan"]);
      assert.equal(api.workflowState().plan?.state, "approved");
      await command("workflow.runPlan");
      assert.equal(api.workflowState().task?.state, "waiting_approval", api.modelUiMessages().join("\n"));
      assert.ok(api.workflowState().task?.proposedEdits[0]?.text?.includes(instruction));
      assert.equal(api.workflowState().task?.patchRevisionId, null);
      unchanged();
    });
    test("dismissed edit approval preserves source; exact batch approval produces review revision", async () => {
      await command("workflow.approveEdits");
      unchanged();
      // An explicit denial may cancel a task. Start again only through a fresh plan approval.
      if (api.workflowState().task?.state !== "waiting_approval") {
        await command("workflow.approvePlan", ["Approve Plan"]);
        await command("workflow.runPlan");
      }
      await command("workflow.approveEdits", ["Approve Scratch Edits Once"]);
      assert.equal(api.workflowState().task?.state, "review_pending", api.modelUiMessages().join("\n"));
      firstPatch = api.workflowState().task!.patchRevisionId!;
      assert.ok(firstPatch);
      unchanged();
      await command("workflow.reviewPatch", ["src/hello.txt"]);
      assert.equal(api.patchState().selected?.revision.id, firstPatch);
      assert.ok(vscode.window.activeTextEditor?.document.getText().includes(instruction));
    });
    test("inline feedback creates a new plan and revision without losing the prior comment", async () => {
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor);
      editor.selection = new vscode.Selection(0, 0, 0, 16);
      await command("patch.addComment", ["Keep the original first line while refining the footer", "Blocking"]);
      await command("patch.requestChanges");
      await vscode.commands.executeCommand("agentStudio.setMode.plan");
      await command("workflow.createPlan", ["Refine the footer and preserve the original first line", '["src/hello.txt"]', "Original first line and refined footer are both retained"]);
      const plan = api.workflowState().plan;
      assert.ok(plan);
      assert.notEqual(plan.revision.id, initialPlan);
      assert.equal(plan.revision.parentRevisionId, firstPatch);
      assert.ok(plan.revision.feedback.some(c => c.body.includes("Keep the original first line")));
      await vscode.commands.executeCommand("agentStudio.setMode.code");
      await command("workflow.approvePlan", ["Approve Plan"]);
      await command("workflow.runPlan");
      await command("workflow.approveEdits", ["Approve Scratch Edits Once"]);
      assert.equal(api.workflowState().task?.state, "review_pending");
      assert.notEqual(api.workflowState().task?.patchRevisionId, firstPatch);
      await command("workflow.reviewPatch", ["src/hello.txt"]);
      const comments = await api.patchComments();
      assert.equal(comments.length, 1);
      assert.ok(comments[0]?.supersedes);
      assert.notEqual(comments[0]?.status, "resolved", "model cannot resolve human feedback");
      unchanged();
    });
    test("native verification and explicit human feedback resolution precede original apply", async () => {
      await command("patch.resolveComment", ["Keep the original first line", "Reviewed both revisions and verified retained first line"]);
      await command("patch.runTest", ['["/bin/true"]', "Approve Once"]);
      assert.equal(api.patchState().selected?.tests[0]?.state, "passed");
      unchanged();
      const proposed = vscode.window.activeTextEditor?.document.uri.scheme === "agentstudio-review" ? vscode.window.activeTextEditor.document.getText() : undefined;
      await command("patch.apply", ["Approve and Apply"]);
      assert.equal(api.patchState().selected?.state, "applied");
      const applied = readFileSync(target, "utf8");
      assert.ok(applied.startsWith(original));
      assert.ok(applied.includes("Refine the footer"));
      if (proposed) assert.equal(applied, proposed);
    });
    test("worker restart restores persisted task and comments without re-running model or apply", async () => {
      const before = readFileSync(target, "utf8");
      const taskId = api.workflowState().task?.id;
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await api.workflowRefresh();
      await waitFor(() => api.workflowState().task?.id === taskId, "restored workflow task");
      assert.equal(api.workflowState().task?.state, "review_pending");
      assert.equal(readFileSync(target, "utf8"), before);
      await command("workflow.reviewPatch", ["src/hello.txt"]);
      assert.equal(api.patchState().selected?.state, "applied");
      assert.equal((await api.patchComments())[0]?.status, "resolved");
      await command("workflow.timeline");
      assert.equal(readFileSync(target, "utf8"), before);
    });
  });
}
