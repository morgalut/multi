import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { AgentStudio } from "../studio.js";
import { WebviewToExtension, type ExtensionToWebview } from "./messages.js";

export const CHAT_VIEW_ID = "agentStudio.chat";

export type WebviewMessageResult = { accepted: true } | { accepted: false; reason: string };

/**
 * Validates and dispatches one message from the webview. The webview is untrusted: anything that does
 * not match the schema is dropped and logged; valid messages map onto the same operations as commands.
 */
export async function handleWebviewMessage(studio: AgentStudio, raw: unknown): Promise<WebviewMessageResult> {
  const parsed = WebviewToExtension.safeParse(raw);
  if (!parsed.success) {
    const reason = parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; ");
    studio.log.log("warn", `rejected webview message: ${reason}`);
    return { accepted: false, reason };
  }
  const msg = parsed.data;
  switch (msg.type) {
    case "ready":
      return { accepted: true };
    case "send":
      await runOp(studio, () => studio.send(msg.text));
      return { accepted: true };
    case "cancel":
      await runOp(studio, () => studio.cancel());
      return { accepted: true };
    case "setMode":
      await runOp(studio, () => studio.setMode(msg.mode));
      return { accepted: true };
    case "togglePolicy":
      await runOp(studio, () => studio.togglePolicy());
      return { accepted: true };
    case "restartRuntime":
      await vscode.commands.executeCommand("agentStudio.restartRuntime");
      return { accepted: true };
    case "resumeHistory":
      await runOp(studio,()=>studio.resumeHistory());return {accepted:true};
    case "openModelSettings":
      await vscode.commands.executeCommand("agentStudio.modelSettings");return {accepted:true};
    case "newSession":
      await runOp(studio, () => studio.newSession());
      return { accepted: true };
    case "selectModel":
      await vscode.commands.executeCommand("agentStudio.selectModel");
      return { accepted: true };
    case "showLogs":
      await vscode.commands.executeCommand("agentStudio.showLogs");
      return { accepted: true };
  }
}

/** Runs an operation, surfacing failures as a non-blocking error notification. */
export async function runOp<T>(studio: AgentStudio, op: () => Promise<T>): Promise<T | undefined> {
  try {
    return await op();
  } catch (e) {
    // Redaction guard: an error message never carries an API key to the log or a notification.
    const msg = studio.log.redact(e instanceof Error ? e.message : String(e));
    studio.log.log("warn", `operation failed: ${msg}`);
    void vscode.window.showErrorMessage(`Agent Studio: ${msg}`);
    return undefined;
  }
}

function nonce(): string {
  return randomBytes(18).toString("base64url");
}

export class ChatViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  resolved = false;
  /** Set when the real webview script (loaded under the nonce CSP) has sent a valid `ready`. */
  clientReady = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly studio: AgentStudio,
  ) {
    this.disposables.push(studio.onDidChange(() => this.schedulePost()));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.resolved = true;
    const dist = vscode.Uri.joinPath(this.extensionUri, "dist");
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    view.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [dist, media] };
    view.webview.html = this.html(view.webview, vscode.Uri.joinPath(dist, "webview.js"));
    this.disposables.push(
      view.webview.onDidReceiveMessage(async (raw: unknown) => {
        const r = await handleWebviewMessage(this.studio, raw);
        if (r.accepted && (raw as { type?: unknown }).type === "ready") {
          this.clientReady = true;
          this.post();
        }
      }),
      view.onDidDispose(() => {
        this.view = undefined;
      }),
    );
  }

  private schedulePost(): void {
    if (!this.view || this.pending) return;
    // Coalesce bursts of streaming deltas into ~60 updates/s.
    this.pending = setTimeout(() => {
      this.pending = undefined;
      this.post();
    }, 16);
  }

  private post(): void {
    if (!this.view) return;
    const msg: ExtensionToWebview = { type: "state", state: this.studio.viewState() };
    void this.view.webview.postMessage(msg);
  }

  private html(webview: vscode.Webview, script: vscode.Uri): string {
    const n = nonce();
    const csp = [`default-src 'none'`, `script-src 'nonce-${n}'`, `style-src ${webview.cspSource} 'nonce-${n}'`].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Agent Studio</title>
<style nonce="${n}">${STYLE}</style>
</head>
<body>
<div id="app" aria-live="polite"></div>
<script nonce="${n}" src="${webview.asWebviewUri(script).toString()}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (this.pending) clearTimeout(this.pending);
    for (const d of this.disposables) d.dispose();
  }
}

/** Styling uses VS Code theme tokens only. */
const STYLE = `
body { padding: 0 8px; color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
.bar { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 8px 0 4px; }
button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); padding: 2px 8px; cursor: pointer; font: inherit; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.primary, button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.primary:hover, button[aria-pressed="true"]:hover { background: var(--vscode-button-hoverBackground); }
button:disabled { opacity: 0.5; cursor: default; }
button:focus-visible, textarea:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.activity { margin: 10px 0; border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 6px; }
.activity > summary { cursor: pointer; font-weight: 600; }
.activity-status { margin-top: 6px; color: var(--vscode-descriptionForeground); }
.activity-list { max-height: 260px; overflow: auto; }
.activity-card { border-left: 2px solid var(--vscode-panel-border); padding: 4px 6px; margin: 4px 0; }
.activity-card > summary { cursor: pointer; overflow-wrap: anywhere; }
.activity-badge { font-size: .85em; margin-right: 6px; color: var(--vscode-descriptionForeground); }
.activity-card.error { border-color: var(--vscode-errorForeground); }
.activity-card.error .activity-badge { color: var(--vscode-errorForeground); }
.activity-card.warning, .activity-card.waiting { border-color: var(--vscode-editorWarning-foreground); }
.activity-card.success { border-color: var(--vscode-testing-iconPassed); }
.activity-card time { color: var(--vscode-descriptionForeground); font-size: .85em; margin-left: 8px; }
.activity-detail { white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0; }
.activity input { flex: 1; min-width: 90px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); padding: 3px; }
.model { color: var(--vscode-descriptionForeground); margin: 2px 0 6px; }
.banner { padding: 6px; margin: 6px 0; border-left: 3px solid var(--vscode-inputValidation-warningBorder); background: var(--vscode-inputValidation-warningBackground); }
.banner.error { border-left-color: var(--vscode-inputValidation-errorBorder); background: var(--vscode-inputValidation-errorBackground); }
.transcript { display: flex; flex-direction: column; gap: 6px; margin: 8px 0; }
.msg { white-space: pre-wrap; word-break: break-word; padding: 4px 6px; border-radius: 2px; }
.msg.user { background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }
.msg.assistant { border-left: 2px solid var(--vscode-textLink-foreground); }
.msg .meta { display: block; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
.notice { color: var(--vscode-descriptionForeground); font-style: italic; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.tool { border-left: 2px dashed var(--vscode-descriptionForeground); }
.msg.tool code { display: block; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); }
textarea { width: 100%; box-sizing: border-box; min-height: 4em; resize: vertical; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); font: inherit; }
`;
