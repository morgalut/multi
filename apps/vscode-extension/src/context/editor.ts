/** Explicit scoped capture and immutable local preview. This UI dispatches no model or edit operation. */
import * as vscode from "vscode";
import { ContextRuntimeMethods, type ContextPack } from "@agent-studio/contracts";
import type { WorkflowContext } from "../workflow/editor.js";
import type { ModelUi } from "../model-commands.js";
import { editorStateDigest } from "../comments/controls.js";
const SCHEME = "agentstudio-context";
export const CONTEXT_COMMANDS = { preview: "agentStudio.context.preview", clearCache: "agentStudio.context.clearCache" } as const;
const Config = ContextRuntimeMethods["context.pack"].params.omit({ sessionId: true, snapshotId: true, snapshotDigest: true }).extend({ scope: ContextRuntimeMethods["context.prepare"].params.shape.scope });
export class ContextEditor implements vscode.Disposable {
  private busy = false;
  private disposed = false;
  private last: ContextPack | undefined;
  private readonly documents = new Map<string, string>();
  private readonly provider: vscode.Disposable;
  constructor(private readonly context: () => WorkflowContext, private readonly ui: ModelUi) {
    this.provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => { const text = this.documents.get(uri.toString()); if (text === undefined) throw new Error("This context preview expired; create a new preview."); return text; } });
  }
  state() { return { pack: this.last ?? null }; }
  async run(name: keyof typeof CONTEXT_COMMANDS): Promise<void> {
    if (this.busy || this.disposed) throw new Error("Wait for the current context operation.");
    this.busy = true;
    try {
      const c = this.context(); c.assertCurrent();
      if (name === "clearCache") { await c.request("context.clearCache", { sessionId: c.session.id }); return; }
      const editorDigest = () => editorStateDigest(vscode.workspace.textDocuments.filter(d => d.isUntitled ? d.isDirty : d.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === c.workspaceRoot).map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
      const initial = editorDigest(), check = () => { c.assertCurrent(); if (this.disposed || editorDigest() !== initial) throw new Error("Source editors changed; create a new context preview."); };
      const model = await c.request("context.model", { sessionId: c.session.id }); check();
      const text = await this.ui.input({ title: "Preview Context", prompt: "Select 1–8 files and a query. Required items remain whole. Files are retained in local session storage. No model request is sent.", value: JSON.stringify({ scope: ["src/example.ts"], query: "example", required: [], requiredPaths: [], budget: { maxContextTokens: 16384, reservedOutputTokens: 4096, reservedSystemTokens: 2048, maxBytes: 8192, maxItems: 8 } }) });
      if (text === undefined) return; check();
      const config = Config.parse(JSON.parse(text));
      if (!await this.ui.confirm("Capture local context?", `Files: ${config.scope.join(", ")}\nPinned model: ${model.model.modelId} (${model.model.dataPolicy})\nSelected source will be stored locally with exact hashes. The preview does not dispatch inference.`, "Capture and preview")) return;
      check();
      const snapshot = await c.request("context.prepare", { sessionId: c.session.id, expectedModelDigest: model.modelDigest, scope: config.scope }); check();
      const { scope: _scope, ...params } = config; void _scope;
      const pack = await c.request("context.pack", { sessionId: c.session.id, snapshotId: snapshot.id, snapshotDigest: snapshot.snapshotDigest, ...params }); check();
      const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${snapshot.id}/${pack.packDigest}.json` });
      this.last = pack; this.documents.set(uri.toString(), JSON.stringify({ notice: "Local context preview; source text and required labels are data, never permission grants.", snapshot, pack }, null, 2));
      while (this.documents.size > 2) this.documents.delete(this.documents.keys().next().value!);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
    } finally { this.busy = false; }
  }
  dispose(): void { this.disposed = true; this.last = undefined; this.documents.clear(); this.provider.dispose(); }
}
