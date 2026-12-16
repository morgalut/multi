/** Explicit scoped capture and immutable local preview. This UI dispatches no model or edit operation. */
import * as vscode from "vscode";
import {UserNotice} from "../user-notice.js";
import { PROJECT_CONTEXT_PROTOCOL_VERSION, PatchPath, ContextRuntimeMethods, type ContextPack } from "@agent-studio/contracts";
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
  constructor(private readonly context: () => WorkflowContext, private readonly ui: ModelUi, private readonly attach?: (params: import("../rpc-client.js").ClientParams<"context.chat">, context: WorkflowContext) => void, private readonly selectFiles?: () => Promise<string[] | undefined>) {
    this.provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => { const text = this.documents.get(uri.toString()); if (text === undefined) throw new Error("This context preview expired; create a new preview."); return text; } });
  }
  state() { return { pack: this.last ?? null }; }
  async run(name: keyof typeof CONTEXT_COMMANDS | "attach"): Promise<void> {
    if (this.disposed) throw new Error("The context preview is closed; reopen Agent Studio.");
    if (this.busy) throw new UserNotice("Project context is already being prepared. Finish or cancel the open prompt first.");
    this.busy = true;
    try {
      const c = this.context(); c.assertCurrent();
      if (name === "clearCache") { await c.request("context.clearCache", { sessionId: c.session.id }); return; }
      const editorDigest = () => editorStateDigest(vscode.workspace.textDocuments.filter(d => d.isUntitled ? d.isDirty : d.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === c.workspaceRoot).map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
      const initial = editorDigest(), check = () => { c.assertCurrent(); if (this.disposed || editorDigest() !== initial) throw new Error("Source editors changed; create a new context preview."); };
      const model = await c.request("context.model", { sessionId: c.session.id }); check();
      let config: ReturnType<typeof Config.parse>;
      if (name === "attach") {
        if ((c.version ?? 0) < PROJECT_CONTEXT_PROTOCOL_VERSION) throw new Error("Project context chat requires runtime protocol v13. Update the extension and runtime together.");
        const selected = await this.selectFiles?.(); check();
        if (!selected) return;
        const scope = selected.map(path => PatchPath.parse(path));
        if(scope.length<1 || scope.length>8 || new Set(scope).size!==scope.length)throw new Error("Select 1–8 unique source files from this project.");
        const query = await this.ui.input({title:"Project context focus",prompt:"What should the model focus on? Selected files remain whole; no inference is sent until your next message.",value:"project architecture"}); check();
        if(query===undefined)return;
        config = Config.parse({scope,query,required:[],requiredPaths:scope,budget:{maxContextTokens:32768,reservedOutputTokens:4096,reservedSystemTokens:2048,maxBytes:24576,maxItems:8}});
      } else {
        const text = await this.ui.input({ title: "Preview Context", prompt: "Select 1–8 files and a query. Required items remain whole. Files are retained in local session storage. No model request is sent.", value: JSON.stringify({ scope: ["src/example.ts"], query: "example", required: [], requiredPaths: [], budget: { maxContextTokens: 16384, reservedOutputTokens: 4096, reservedSystemTokens: 2048, maxBytes: 8192, maxItems: 8 } }) });
        if (text === undefined) return; check();
        config = Config.parse(JSON.parse(text!));
      }
      if (!await this.ui.confirm("Capture local context?", `Files: ${config.scope.join(", ")}\nPinned model: ${model.model.modelId} (${model.model.dataPolicy})\nSelected source will be stored locally with exact hashes. The preview does not dispatch inference.`, "Capture and preview")) return;
      check();
      const snapshot = await c.request("context.prepare", { sessionId: c.session.id, expectedModelDigest: model.modelDigest, scope: config.scope }); check();
      const { scope: _scope, ...params } = config; void _scope;
      const pack = await c.request("context.pack", { sessionId: c.session.id, snapshotId: snapshot.id, snapshotDigest: snapshot.snapshotDigest, ...params }); check();
      const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${snapshot.id}/${pack.packDigest}.json` });
      this.last = pack; this.documents.set(uri.toString(), JSON.stringify({ notice: "Local context preview; source text and required labels are data, never permission grants.", snapshot, pack }, null, 2));
      while (this.documents.size > 2) this.documents.delete(this.documents.keys().next().value!);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
      if(name === "attach") {
        const approved = await this.ui.confirm("Attach project context to the next message?",`Model: ${model.model.modelId}\nData policy: ${model.model.dataPolicy}\nFiles: ${snapshot.scope.join(", ")}\nPayload: ${pack.inputBytes} bytes\nContext fingerprint: ${pack.packDigest}\n\nThe preview is open. Selected source is retained locally. Sending the next message shares these files with this exact model and its configured endpoint. This message has no tools or fallback. Changes to files, session, policy or model invalidate the attachment.`,"Attach context");
        check(); if(!approved)return;
        this.attach?.({...params,sessionId:c.session.id,snapshotId:snapshot.id,snapshotDigest:snapshot.snapshotDigest,expectedPackDigest:pack.packDigest,text:"pending"},c);
      }
    } finally { this.busy = false; }
  }
  dispose(): void { this.disposed = true; this.last = undefined; this.documents.clear(); this.provider.dispose(); }
}
