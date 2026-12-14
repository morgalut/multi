/** Stage07 real editor/native correction flow. Harness Git commits affect this disposable fixture only. */
import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import type { ReviewerFinding } from "@agent-studio/contracts";
import { getApi, waitFor } from "./common.js";

export function registerPhase8(): void {
  suite("Agent Studio E2E — launch 8 (read-only REVIEWER and selected correction)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi;
    const workspace = process.env["AS_E2E_WORKSPACE"]!;
    const target = join(workspace, "src/validation.ts");
    const embedding = join(workspace, "src/embedding.ts");
    const fixtures = process.env["AS_E2E_FIXTURE_ROOT"]!;
    const original = readFileSync(join(fixtures, "r004-duplicate-validation/vulnerable.ts"), "utf8");
    const fixed = readFileSync(join(fixtures, "r004-duplicate-validation/fixed.ts"), "utf8");
    const embeddingOriginal = readFileSync(join(fixtures, "r003-repeated-embedding/vulnerable.ts"), "utf8");
    let selected: ReviewerFinding;
    let rejectedId: string;
    let firstReview: string;
    const unchanged = () => {
      assert.equal(readFileSync(target, "utf8"), original);
      assert.equal(readFileSync(embedding, "utf8"), embeddingOriginal);
    };
    const command = async (name: string, answers: readonly string[] = [], argument?: string) => {
      api.scriptModelUi(answers);
      await vscode.commands.executeCommand(`agentStudio.${name}`, ...(argument ? [argument] : []));
    };
    suiteSetup(async () => {
      api = await getApi();
      assert.equal(api.protocolVersion(), 16);
      await vscode.commands.executeCommand("agentStudio.setMode.reviewer");
      await vscode.commands.executeCommand("agentStudio.togglePolicy");
      assert.equal(api.session()?.policy, "AUTO");
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(target)));
      unchanged();
    });
    test("REVIEWER Auto captures immutable evidence and publishes honest native diagnostics", async () => {
      await command("reviewer.reviewFiles", ['["src/validation.ts","src/embedding.ts"]', "Deterministic only"]);
      const state = api.reviewerState();
      assert.equal(state.review?.state, "completed", api.modelUiMessages().join("\n"));
      assert.equal(state.findings.length, 2);
      firstReview = state.review!.id;
      assert.ok(state.findings.every(f => f.verification === "supported" && f.source === "deterministic"));
      assert.ok(state.findings.every(f => f.introduced === "unknown"), "a single file snapshot cannot establish an introduced regression");
      selected = state.findings.find(f => f.category === "duplicated_validation")!;
      assert.ok(selected);
      const diagnostics = vscode.languages.getDiagnostics(vscode.Uri.file(target));
      assert.ok(diagnostics.some(d => d.source === "Agent Studio Reviewer" && d.message.includes(selected.title)));
      unchanged();
    });
    test("explicit rejected suggestion is retained and accepted evidence is not upgraded to proof", async () => {
      const rejected = api.reviewerState().findings.find(f => f.category === "repeated_embedding")!;
      rejectedId = rejected.id;
      await command("reviewer.inspectFinding", [], rejected.id);
      assert.notEqual(vscode.window.activeTextEditor?.document.uri.scheme, "file");
      await command("reviewer.rejectFinding", ["Upstream caching ownership must be checked before changing this client", "Reject Finding"]);
      assert.equal(api.reviewerState().selectedFinding?.lifecycle, "rejected");
      await command("reviewer.inspectFinding", [], selected.id);
      await command("reviewer.acceptFinding", ["These two names share the documented presentation contract; characterize equivalence", "Accept Finding"]);
      assert.equal(api.reviewerState().selectedFinding?.lifecycle, "accepted");
      assert.equal(api.reviewerState().selectedFinding?.verification, "supported");
      assert.ok(api.reviewerState().findings.some(f => f.id === rejectedId && f.lifecycle === "rejected"));
      unchanged();
    });
    test("selected finding hands off to PLAN and retains separate coding/batch approvals", async () => {
      await command("reviewer.createCorrectionPlan", ["Create Correction Plan"]);
      assert.equal(api.workflowState().plan, null, "REVIEWER Auto cannot create a coding plan");
      await vscode.commands.executeCommand("agentStudio.setMode.plan");
      await command("reviewer.createCorrectionPlan", ["Create Correction Plan"]);
      assert.ok(api.workflowState().plan, api.modelUiMessages().join("\n"));
      assert.deepEqual(api.workflowState().plan?.revision.scope, ["src/validation.ts"]);
      assert.equal(api.reviewerState().selectedFinding?.lifecycle, "fixing");
      await vscode.commands.executeCommand("agentStudio.setMode.code");
      await command("workflow.approvePlan", ["Approve Plan"]);
      await command("workflow.runPlan");
      assert.equal(api.workflowState().task?.state, "waiting_approval");
      unchanged();
      await command("workflow.approveEdits", ["Approve Scratch Edits Once"]);
      assert.equal(api.workflowState().task?.state, "review_pending", api.modelUiMessages().join("\n"));
      await command("workflow.reviewPatch", ["src/validation.ts"]);
      assert.equal(vscode.window.activeTextEditor?.document.getText(), fixed);
      unchanged();
    });
    test("verified exact patch apply is the only product write to original source", async () => {
      await command("patch.runTest", ['["/bin/true"]', "Approve Once"]);
      assert.equal(api.patchState().selected?.tests[0]?.state, "passed");
      unchanged();
      await command("patch.apply", ["Approve and Apply"]);
      assert.equal(readFileSync(target, "utf8"), fixed);
      assert.equal(readFileSync(embedding, "utf8"), embeddingOriginal);
      assert.equal(api.patchState().selected?.state, "applied");
      // Simulate an explicit human reload. Atomic replacement does not always refresh a hidden VS Code
      // buffer; the product must never revert/save user buffers to force that refresh.
      const sourceDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
      assert.equal(sourceDocument.isDirty, false);
      await vscode.window.showTextDocument(sourceDocument);
      await vscode.commands.executeCommand("workbench.action.files.revert");
      await waitFor(() => sourceDocument.getText() === fixed, "explicit clean source-buffer reload");
      // Simulate the human checkpoint required by the clean-Git review profile. The product never commits.
      const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
      execFileSync("/usr/bin/git", ["-C", workspace, "add", "src/validation.ts"], { env });
      execFileSync("/usr/bin/git", ["-C", workspace, "-c", "user.name=E2E Human", "-c", "user.email=e2e@invalid", "commit", "--no-gpg-sign", "-qm", "human-reviewed fixture correction"], { env });
    });
    test("re-review preserves old findings and requires explicit resolution with current evidence", async () => {
      await vscode.commands.executeCommand("agentStudio.setMode.reviewer");
      await command("reviewer.rereview", ["Deterministic only"]);
      const state = api.reviewerState();
      assert.equal(state.review?.state, "completed", api.modelUiMessages().join("\n"));
      assert.notEqual(state.review?.id, firstReview);
      assert.equal(state.review?.parentReviewId, firstReview);
      assert.notEqual(state.selectedFinding?.lifecycle, "resolved", "absence is not automatic resolution");
      assert.ok(["stale", "not_observed"].includes(state.selectedFinding?.evidenceState ?? ""));
      await command("reviewer.resolveFinding", ["Reviewed the descendant snapshot and characterized the shared validator behavior", "Resolve Finding"]);
      assert.equal(api.reviewerState().selectedFinding?.lifecycle, "resolved");
      assert.equal(api.reviewerState().selectedFinding?.resolutionReviewId, state.review!.id);
      assert.equal(api.reviewerState().selectedFinding?.verification, "supported", "human resolution does not claim runtime reproduction");
      assert.equal(readFileSync(target, "utf8"), fixed);
    });
    test("restart retains dispositions and memory policy never promotes findings automatically", async () => {
      const reviewId = api.reviewerState().review?.id;
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await api.reviewerRefresh();
      await waitFor(() => api.reviewerState().review?.id === reviewId, "retained read-only review");
      assert.equal(api.reviewerState().selectedFinding?.lifecycle, "resolved");
      await command("reviewer.memoryPolicy");
      assert.ok(api.modelUiMessages().some(m => /promotion|promoted|memory/i.test(m)));
      assert.equal(readFileSync(target, "utf8"), fixed);
      assert.equal(readFileSync(embedding, "utf8"), embeddingOriginal);
    });
  });
}
