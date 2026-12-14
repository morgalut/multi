/** Stage 05 product gate, sixth isolated editor launch. All source writes target a disposable Git fixture. */
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";

export function registerPhase6(): void {
  suite("Agent Studio E2E — launch 6 (patch review, exact apply and recovery)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi;
    const workspace = process.env["AS_E2E_WORKSPACE"]!;
    const target = join(workspace, "src", "hello.txt");
    const original = "original content\n";
    const first = "original content\nreview this line\n";
    const revised = "inserted line\noriginal content\nreview this line\n";
    let firstRevision: string;
    const unchanged = () => assert.equal(readFileSync(target, "utf8"), original);
    const command = async (name: string, answers: readonly string[] = []) => {
      api.scriptModelUi(answers);
      await vscode.commands.executeCommand(`agentStudio.patch.${name}`);
    };
    const replaceDraft = async (text: string) => {
      const draft = api.patchState().draft;
      assert.ok(draft, "draft is retained in editor memory");
      const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(draft.uri));
      assert.equal(document.uri.scheme, "untitled", "draft does not target original source");
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      await vscode.window.showTextDocument(document);
    };
    suiteSetup(async () => {
      api = await getApi();
      assert.equal(api.protocolVersion(), 15);
      await vscode.commands.executeCommand("agentStudio.setMode.code");
      unchanged();
    });
    test("draft and immutable capture leave original bytes untouched", async () => {
      await command("draft", ["src/hello.txt"]);
      await replaceDraft(first);
      unchanged();
      await command("submit", ["Require verification"]);
      const selected = api.patchState().selected;
      assert.ok(selected);
      firstRevision = selected.revision.id;
      assert.equal(selected.state, "review_pending");
      assert.equal(selected.tests.length, 1);
      assert.equal(selected.tests[0]?.state, "pending");
      unchanged();
    });
    test("native virtual diff and blocking line comment prevent approval", async () => {
      await command("review", ["src/hello.txt"]);
      const preview = vscode.window.activeTextEditor;
      assert.ok(preview);
      assert.notEqual(preview.document.uri.scheme, "file");
      assert.equal(preview.document.getText(), first);
      preview.selection = new vscode.Selection(1, 0, 1, 16);
      await command("addComment", ["Verify this line before applying", "Blocking"]);
      const comments = await api.patchComments();
      assert.equal(comments.length, 1);
      assert.equal(comments[0]?.body, "Verify this line before applying");
      assert.equal(comments[0]?.status, "open");
      assert.equal(comments[0]?.blocking, true);
      assert.equal(api.patchThreads().length, 1, "native VS Code comment thread is registered");
      assert.ok(api.patchThreads()[0]?.uri.startsWith("agentstudio-review:"));
      assert.equal(api.patchThreads()[0]?.startLine, 1);
      await command("apply");
      unchanged();
      assert.equal(api.patchState().selected?.state, "review_pending");
    });
    test("request changes retains and remaps feedback into a new revision", async () => {
      await command("requestChanges");
      assert.equal(api.patchState().selected?.state, "changes_requested");
      await command("draft", ["Revise current patch", "src/hello.txt"]);
      await replaceDraft(revised);
      await command("submit", ["Require verification"]);
      const selected = api.patchState().selected;
      assert.ok(selected);
      assert.notEqual(selected.revision.id, firstRevision);
      assert.equal(selected.revision.revision, 2);
      const comments = await api.patchComments();
      assert.equal(comments.length, 1);
      assert.ok(comments[0]?.supersedes);
      assert.ok(["open", "outdated"].includes(comments[0]!.status));
      assert.equal((await api.patchRevisions()).find(r => r.id === firstRevision)?.state, "superseded");
      unchanged();
    });
    test("human resolves feedback and approved native verification binds exact revision", async () => {
      await command("resolveComment", ["Verify this line before applying", "Reviewed the revised line and retained feedback"]);
      assert.equal((await api.patchComments())[0]?.status, "resolved");
      assert.equal(api.patchThreads()[0]?.comments[0]?.status, "resolved");
      await command("runTest", ['["/bin/true"]', "Approve Once"]);
      assert.equal(api.patchState().selected?.tests[0]?.state, "passed");
      assert.ok(api.patchState().selected?.tests[0]?.requestDigest);
      unchanged();
    });
    test("unsaved original buffer blocks apply without saving or discarding user edits", async () => {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
      await vscode.window.showTextDocument(document);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(document.uri, new vscode.Position(0, 0), "unsaved user edit\n");
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      assert.equal(document.isDirty, true);
      await command("apply", ["Approve and Apply"]);
      assert.equal(document.isDirty, true);
      assert.ok(document.getText().startsWith("unsaved user edit\n"));
      unchanged();
      // Discard only this test's unsaved edit in the disposable fixture.
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand("workbench.action.files.revert");
      await waitFor(() => !document.isDirty, "test fixture editor revert");
    });
    test("dismissed approval preserves originals; exact approved revision applies", async () => {
      await command("apply");
      unchanged();
      await command("apply", ["Approve and Apply"]);
      assert.equal(api.patchState().selected?.state, "applied");
      assert.equal(readFileSync(target, "utf8"), revised);
    });
    test("broker restart preserves review and denied rollback leaves applied bytes intact", async () => {
      const revisionId = api.patchState().selected?.revision.id;
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await command("review", [revisionId!, "src/hello.txt"]);
      assert.equal((await api.patchComments())[0]?.status, "resolved");
      await command("rollback");
      assert.equal(readFileSync(target, "utf8"), revised);
      await command("rollback", ["Approve and Roll Back"]);
      assert.equal(api.patchState().selected?.state, "rolled_back");
      unchanged();
    });
  });
}
