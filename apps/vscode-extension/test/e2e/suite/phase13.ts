/** Live editor/native execution. Deterministic test model; no provider-quality claim. */
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi,waitFor } from "./common.js";
export function registerPhase13(): void {
  suite("Agent Studio E2E — direct chat edits", function () {
    this.timeout(120_000);
    let api: AgentStudioTestApi;
    const target = join(process.env["AS_E2E_WORKSPACE"]!, "src/hello.txt");
    const assets = ['home.png','document.png','sign-in.png'];
    const assetHashes = new Map<string,string>();
    const verifyAssets = () => {for(const name of assets)assert.equal(createHash('sha256').update(readFileSync(join(process.env['AS_E2E_WORKSPACE']!,name))).digest('hex'),assetHashes.get(name),`${name} must remain byte-exact`);};
    const unchanged = () => {assert.equal(readFileSync(target, "utf8"), "original content\n");verifyAssets();};
    const action = async (action: string, answers: readonly string[] = []) => {
      const v = api.viewState().edit; assert.ok(v);
      const { requestId, sessionId, planRevisionId, planDigest, taskId, patchRevisionId } = v;
      api.scriptModelUi(answers);
      await api.postWebviewMessage({ type: "editAction", action, requestId, sessionId, planRevisionId, planDigest, taskId, patchRevisionId });
    };
    suiteSetup(async () => { api = await getApi(); assert.equal(api.protocolVersion(), 16); for(const name of assets)assetHashes.set(name,createHash("sha256").update(readFileSync(join(process.env["AS_E2E_WORKSPACE"]!,name))).digest("hex")); unchanged(); });
    test("PLAN refuses an edit before file selection or generation", async () => {
      api.scriptModelUi([]);
      await api.postWebviewMessage({ type: "edit", text: "Append the direct edit fixture marker to src/hello.txt." });
      assert.equal(api.viewState().edit, null); unchanged();
      assert.equal(api.events().filter(e => e.payload.kind === "workflow.model_result").length, 0);
    });
    test("optional manual file selection can be cancelled without a request", async () => {
      await vscode.commands.executeCommand("agentStudio.setMode.code"); api.scriptModelUi([]);
      api.scriptModelUi(["Append the direct edit fixture marker."]);
      await vscode.commands.executeCommand("agentStudio.editSelectedFiles");
      assert.equal(api.viewState().edit, null); unchanged();
    });
    test("automatic discovery and one coding call stage a diff with no file picker or original writes", async () => {
      const promptCount=api.modelUiPrompts().length;
      api.scriptModelUi([]);
      await api.postWebviewMessage({ type: "edit", text: "Append the direct edit fixture marker to src/hello.txt." });
      assert.equal(api.modelUiPrompts().length,promptCount,'No file picker or diff picker is needed');
      assert.equal(api.viewState().edit?.state, "review_pending", api.modelUiMessages().join("\n"));
      assert.ok(api.viewState().edit?.patchRevisionId); assert.equal(api.modelUiRemaining(), 0); unchanged();
      const calls = api.events().filter(e => e.payload.kind === "workflow.model_result");
      assert.equal(calls.length, 2); assert.equal(calls[0]?.payload.kind === "workflow.model_result" && calls[0].payload.phase, "plan"); assert.equal(calls[1]?.payload.kind === "workflow.model_result" && calls[1].payload.phase, "code");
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
      assert.match(readFileSync(target, "utf8"), /Agent Studio change:/);verifyAssets();
    });
    test("restart refresh is read-only and exact rollback restores original bytes", async () => {
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      await action("refresh"); assert.equal(api.viewState().edit?.state, "applied");
      await action("rollback", ["Approve and Roll Back"]);
      assert.equal(api.viewState().edit?.state, "rolled_back", api.modelUiMessages().join("\n")); unchanged();
    });
    test("discovers the active file for a natural-language request with no path or picker", async()=>{
      const document=await vscode.workspace.openTextDocument(vscode.Uri.file(target));await vscode.window.showTextDocument(document);
      const before=api.events().filter(e=>e.payload.kind==='workflow.model_result').length;
      api.scriptModelUi([]);await api.postWebviewMessage({type:'edit',text:'Improve the greeting in the active file.'});
      assert.equal(api.viewState().edit?.state,'review_pending',api.modelUiMessages().join('\n'));assert.deepEqual(api.viewState().edit?.paths,['src/hello.txt']);
      const calls=api.events().filter(e=>e.payload.kind==='workflow.model_result').slice(before);assert.equal(calls.length,2);assert.equal(calls[0]?.payload.kind==='workflow.model_result'&&calls[0].payload.phase,'plan');assert.equal(calls[1]?.payload.kind==='workflow.model_result'&&calls[1].payload.phase,'code');
      assert.equal(api.modelUiRemaining(),0);unchanged();
      await action('cancel');assert.equal(api.viewState().edit?.state,'discarded');unchanged();
    });
    test("Fix review comments with no feedback opens entry; cancellation sends nothing",async()=>{
      const connection=api.connections().find(c=>c.kind==='fake'),model=api.models().find(m=>m.connectionId===connection?.id);assert.ok(model);
      api.scriptModelUi([model.displayName,'No fallback']);await vscode.commands.executeCommand('agentStudio.selectModel');assert.ok(api.binding());
      api.scriptModelUi([]);await api.postWebviewMessage({type:'edit',text:'Improve the greeting in src/hello.txt.'});
      const before=api.events().filter(e=>e.payload.kind==='workflow.model_result').length,revision=api.viewState().edit?.patchRevisionId;
      await action('fixComments');
      assert.ok(api.modelUiPrompts().some(p=>p.title==='File review comment'));
      assert.equal(api.events().filter(e=>e.payload.kind==='workflow.model_result').length,before);
      assert.equal(api.viewState().edit?.patchRevisionId,revision);assert.equal((await api.patchComments()).length,0);unchanged();
    });
    test("Fix review comments collects feedback then produces a separate immutable correction",async()=>{
      const parent=api.viewState().edit?.patchRevisionId;
      api.scriptModelUi(['src/hello.txt']);await action('fixComments',['src/hello.txt']);
      assert.ok(api.modelUiPrompts().some(p=>p.title==='File review comment'&&p.rejected?.includes('filename')));assert.equal((await api.patchComments()).length,0);unchanged();
      await action('fixComments',['Keep the greeting and add a friendly explanation.','Advisory','Create correction','Approve Plan','Approve Scratch Edits Once']);
      assert.equal(api.viewState().edit?.state,'review_pending',api.modelUiMessages().join('\n'));assert.notEqual(api.viewState().edit?.patchRevisionId,parent);
      assert.equal(api.workflowState().plan?.revision.parentRevisionId,parent);
      const comments=await api.patchComments();assert.ok(comments.some(c=>c.body.includes('friendly explanation')&&c.status!=='resolved'));
      assert.equal(api.modelUiRemaining(),0);unchanged();
    });
    test('Apply opens explicit comment review before native file approval',async()=>{
      await action('verify',[JSON.stringify(['/bin/busybox','printf','review check']),'Approve Once']);
      await action('apply');
      assert.ok(api.modelUiPrompts().some(prompt=>prompt.title==='Review comments before file approval'));
      assert.equal(api.viewState().edit?.state,'review_pending');unchanged();
    });
    test('Show Logs opens a read-only streaming terminal',async()=>{
      await vscode.commands.executeCommand('agentStudio.showLogs');
      await waitFor(()=>vscode.window.activeTerminal?.name==='Agent Studio Logs','streaming terminal registration');
      assert.equal(vscode.window.activeTerminal?.name,'Agent Studio Logs');
      const pid=await vscode.window.activeTerminal?.processId;assert.ok(pid===undefined||pid<=0,'custom terminal has no executable process');
    });
  });
}
