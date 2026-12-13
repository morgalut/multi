/** Stage09 through real VS Code, runtime, SQLite FTS and native snapshot broker. No inference. */
import * as assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";
export function registerPhase10(): void {
  suite("Agent Studio E2E — launch 10 (scoped context and visible decisions)", function () {
    this.timeout(60_000);
    let api: AgentStudioTestApi;
    const workspace = process.env["AS_E2E_WORKSPACE"]!, path = "src/context.ts", original = "export function normalizeEmailAddress(value: string) { return value.trim(); }\n";
    const config = (maxBytes = 8192) => JSON.stringify({ scope: [path], query: "normalizeEmailAddress", required: [{ id: "feedback-1", kind: "feedback", text: "Keep the user's requested behavior intact." }], requiredPaths: [path], budget: { maxContextTokens: 16384, reservedOutputTokens: 4096, reservedSystemTokens: 2048, maxBytes, maxItems: 4 } });
    const preview = async (answers: string[]) => { api.scriptModelUi(answers); await vscode.commands.executeCommand("agentStudio.context.preview"); assert.equal(api.modelUiRemaining(), 0, api.modelUiMessages().join("\n")); };
    suiteSetup(async () => { api = await getApi(); assert.equal(api.protocolVersion(), 12); assert.equal(readFileSync(join(workspace, path), "utf8"), original); });
    test("requires local retention consent and displays immutable source and required feedback", async () => {
      await preview([config(), "Cancel"]); assert.equal(api.contextState().pack, null);
      await preview([config(), "Capture and preview"]);
      const pack = api.contextState().pack; assert.ok(pack, api.modelUiMessages().join("\n")); assert.equal(pack.payload.required[0]?.id, "feedback-1"); assert.equal(pack.payload.evidence[0]?.kind, "file");
      assert.equal(vscode.window.activeTextEditor?.document.uri.scheme, "agentstudio-context"); assert.ok(vscode.window.activeTextEditor?.document.getText().includes(pack.packDigest));
      await waitFor(() => api.events().some(e => e.payload.kind === "context.packed"), "durable context event");
      const notices = api.viewState().transcript.filter(e => e.kind === "notice").map(e => e.text).join("\n"); assert.ok(notices.includes("Required items retained whole: feedback-1")); assert.ok(notices.includes("Included src/context.ts:1"));
      assert.equal(readFileSync(join(workspace, path), "utf8"), original); assert.ok(!api.events().some(e => e.payload.kind === "model.stream_started"));
    });
    test("reuses immutable reads and exposes omitted overlap decisions", async () => {
      const digest = api.contextState().pack!.packDigest; await preview([config(), "Capture and preview"]); assert.equal(api.contextState().pack!.packDigest, digest);
      await waitFor(() => api.events().some(e => e.payload.kind === "context.prepared" && e.payload.cacheHits === 1 && e.payload.sourceLoads === 0), "cached read notice");
      assert.ok(api.contextState().pack!.decisions.some(d => d.status === "omitted" && d.reason === "overlap"));
    });
    test("fails required overflow without replacing the prior preview and clears the read cache explicitly", async () => {
      const digest = api.contextState().pack!.packDigest; await preview([config(512), "Capture and preview"]); assert.equal(api.contextState().pack!.packDigest, digest);
      await waitFor(() => api.events().some(e => e.payload.kind === "context.refused" && e.payload.code === "BUDGET_EXCEEDED"), "overflow explanation");
      await vscode.commands.executeCommand("agentStudio.context.clearCache"); await waitFor(() => api.events().some(e => e.payload.kind === "context.cache_cleared"), "cache clear event");
      assert.equal(readFileSync(join(workspace, path), "utf8"), original);
    });
    test("source drift refuses a fresh capture without inference or original-source mutation", async () => {
      const logStart = api.outputLines().length;
      writeFileSync(join(workspace, path), original + "// external owner edit\n");
      try { const digest = api.contextState().pack!.packDigest; await preview([config(), "Capture and preview"]); assert.equal(api.contextState().pack!.packDigest, digest); await waitFor(() => api.outputLines().slice(logStart).some(line => line.includes("operation failed:")), "visible source drift warning");
        const warning = api.outputLines().slice(logStart).find(line => line.includes("operation failed:"))!;
        assert.match(warning, /Source editors changed|STALE_BASE|workspace|base|source/i, warning);
        await waitFor(() => api.events().some(e => e.payload.kind === "context.refused" && e.payload.operation === "context.prepare" && e.payload.code === "STALE_BASE"), "durable stale context refusal");
        assert.equal(readFileSync(join(workspace, path), "utf8"), original + "// external owner edit\n"); }
      finally { writeFileSync(join(workspace, path), original); }
    });
  });
}
