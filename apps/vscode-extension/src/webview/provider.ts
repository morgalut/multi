import {UserNotice} from '../user-notice.js';
import { notify } from "../popup.js";
import {projectRecovery} from '../project-recovery.js';
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { RpcRequestError } from "../rpc-client.js";
import type { AgentStudio } from "../studio.js";
import { MAX_CHAT_TEXT, WebviewToExtension, type ExtensionToWebview } from "./messages.js";
import { routeChatText } from "../chat-command.js";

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
  // Explicit command requests ("run ls", "!ls", "$ ls") are detected host-side and only prefill the approval flow.
  if ((msg.type === "edit" || msg.type === "send") && routeChatText(msg.text, studio.session?.mode) === "command") {
    await vscode.commands.executeCommand("agentStudio.runIsolatedCommand", { chatText: msg.text });
    return { accepted: true };
  }
  switch (msg.type) {
    case "ready":
      return { accepted: true };
    case 'edit':
      await vscode.commands.executeCommand('agentStudio.editFiles',msg.text);return {accepted:true};
    case 'editAction': {
      const {type:_type,...request}=msg;void _type;
      await vscode.commands.executeCommand('agentStudio.editAction',request);return {accepted:true};
    }
    case "editFileComment":{const {type:_type,...args}=msg;void _type;await vscode.commands.executeCommand('agentStudio.editFileComment',args);return {accepted:true};}
    case "collaborateEdit":{const {type:_type,...anchor}=msg;void _type;await vscode.commands.executeCommand('agentStudio.collaborateEdit',anchor);return {accepted:true};}
    case "selectProject":
      await runOp(studio,()=>studio.changeProject());return {accepted:true};
    case "clearContext":
      studio.clearProjectContext(); return {accepted:true};
    case "projectAction":
      await vscode.commands.executeCommand("agentStudio.projectActions", msg.action); return {accepted:true};
    case "send":
      return await runOp(studio, () => studio.send(msg.text)) ? { accepted: true } : { accepted: false, reason: "chat message refused" };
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
    case "showSessionHistory":
      await runOp(studio, () => studio.showSessionHistory());
      return { accepted: true };
    case "newSession":
      await runOp(studio, () => studio.newSession());
      return { accepted: true };
    case "selectModel":
      await vscode.commands.executeCommand("agentStudio.selectModel");
      return { accepted: true };
    case "openSavedPlan":
      await runOp(studio,()=>studio.openSavedPlan());return {accepted:true};
    case "showLogs":
      await vscode.commands.executeCommand("agentStudio.showLogs");
      return { accepted: true };
  }
}

/** Runs an operation, distinguishing missing approval from operation failures. */
export async function runOp<T>(studio: AgentStudio, op: () => Promise<T>): Promise<T | undefined> {
  try {
    return await op();
  } catch (e) {
    // Redaction guard: an error message never carries an API key to the log or a notification.
    const msg = studio.log.redact(e instanceof Error ? e.message : String(e));
    if(e instanceof UserNotice) {
      studio.log.log("info", `notice: ${msg}`);
      void notify('info',`Agent Studio: ${msg}`);
    } else if(e instanceof RpcRequestError && e.code === "APPROVAL_REQUIRED") {
      studio.log.log("warn", `approval required: ${msg}`);
      if(e.method === "orchestrator.start") {
        void notify('warn',`Agent Studio: Approval required. ${msg}`,"Review plan").then(action=>{if(action==="Review plan")void runOp(studio,async()=>vscode.commands.executeCommand("agentStudio.orchestrator.inspect"));});
      } else void notify('warn',`Agent Studio: Approval required. ${msg}`);
    } else {
      studio.log.log("warn", `operation failed: ${msg}`);
      if(projectRecovery(msg)&&studio.projectFailureHandler)void studio.projectFailureHandler(msg).catch(()=>studio.log.log('warn','Project recovery action could not be confirmed. The retained task was not resent.'));
      else void notify('error',`Agent Studio: ${msg}`);
    }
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
        const message = raw as { type?: unknown; text?: unknown };
        if (!r.accepted && message.type === "send" && typeof message.text === "string" && message.text.length <= MAX_CHAT_TEXT) void view.webview.postMessage({ type: "restore", text: message.text } satisfies ExtensionToWebview);
        if (r.accepted && message.type === "ready") {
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
<div id="app"></div>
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
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); margin: 0; padding: 0; line-height: 1.5; }
.bar { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 8px 0 4px; }
button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); padding: 4px 8px; cursor: pointer; font: inherit; border-radius: 6px; min-height: 28px; }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.primary, button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.primary:hover, button[aria-pressed="true"]:hover { background: var(--vscode-button-hoverBackground); }
button:disabled { opacity: 0.5; cursor: default; }
button:focus-visible, textarea:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.activity { margin: 20px 0 10px; border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 6px; background: var(--vscode-editor-background); }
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
.model { color: var(--vscode-descriptionForeground); margin: 2px 0 6px; font-size: .8em; overflow-wrap: anywhere; }
.banner { padding: 6px; margin: 0 12px 6px; max-height: 150px; overflow: auto; flex-shrink: 0; border-left: 3px solid var(--vscode-inputValidation-warningBorder); background: var(--vscode-inputValidation-warningBackground); }
.banner.error { border-left-color: var(--vscode-inputValidation-errorBorder); background: var(--vscode-inputValidation-errorBackground); }
.transcript { display: flex; flex-direction: column; gap: 20px; margin-top: 8px; margin-bottom: 8px; }
.msg { white-space: normal; overflow-wrap: anywhere; padding: 0; min-width: 0; }
.msg.user { background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); padding: 10px 12px; border-radius: 12px; margin-left: 24px; align-self: flex-end; max-width: calc(100% - 24px); }
.msg .meta { display: block; color: var(--vscode-descriptionForeground); font-size: .82em; margin-bottom: 6px; }
.notice { color: var(--vscode-descriptionForeground); font-style: italic; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.tool { border-left: 2px dashed var(--vscode-descriptionForeground); }
.msg.tool code { display: block; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); }
textarea { width: 100%; display: block; min-height: 64px; max-height: 180px; resize: none; padding: 6px; color: var(--vscode-input-foreground); background: transparent; border: 0; font: inherit; }
html, body { height: 100%; overflow: hidden; }
#app { height: 100dvh; display: flex; flex-direction: column; position: relative; }
.chat-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px 4px; }
.brand { white-space: nowrap; font-size: 1.05em; }
.chat-actions { justify-content: flex-end; margin: 0; }
.chat-actions button { background: transparent; color: var(--vscode-foreground); }
.chat-actions button:hover { background: var(--vscode-toolbar-hoverBackground); }
.mode-tabs { margin: 4px 12px 8px; gap: 3px; flex-wrap: nowrap; }
.mode-tabs button { flex: 1; min-width: 0; padding: 4px; font-size: .85em; }
.conversation { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 14px 16px; scrollbar-gutter: stable; }
.transcript, .welcome, .activity { max-width: 820px; width: 100%; margin-left: auto; margin-right: auto; }
.welcome { padding: 28px 4px; }
.welcome h2 { font-size: 1.5em; line-height: 1.3; letter-spacing: -.025em; margin-bottom: 8px; }
.welcome p { color: var(--vscode-descriptionForeground); }
.suggestions { display: grid; gap: 8px; margin-top: 20px; }
.suggestion { text-align: left; padding: 10px 12px; border: 1px solid var(--vscode-panel-border); background: transparent; color: var(--vscode-foreground); }
.message-content, .prose { white-space: pre-wrap; overflow-wrap: anywhere; }
.copy-button { font-size: .8em; background: transparent; color: var(--vscode-descriptionForeground); min-height: 24px; padding: 2px 6px; margin-top: 6px; }
.code-block { margin: 10px 0; border: 1px solid var(--vscode-panel-border); border-radius: 8px; overflow: hidden; white-space: normal; }
.code-header { display: flex; align-items: center; justify-content: space-between; padding: 4px 10px; background: var(--vscode-editorGroupHeader-tabsBackground); color: var(--vscode-descriptionForeground); font-size: .85em; }
.code-header .copy-button { margin: 0; }
.code-block pre { margin: 0; padding: 12px; overflow: auto; background: var(--vscode-textCodeBlock-background); white-space: pre; }
.code-block code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
.composer { flex-shrink: 0; padding: 8px 12px; border-top: 1px solid var(--vscode-panel-border); background: var(--vscode-sideBar-background); }
.composer > * { max-width: 820px; margin-left: auto; margin-right: auto; }
.policy-bar { justify-content: space-between; margin-top: 0; }
.model-picker { max-width: calc(100% - 78px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-box { border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 10px; padding: 6px; background: var(--vscode-input-background); }
.composer-box:focus-within { border-color: var(--vscode-focusBorder); }
textarea:focus { outline: none; }
.composer-actions { justify-content: flex-end; margin: 2px 0 0; }
.composer-hint { color: var(--vscode-descriptionForeground); font-size: .75em; margin-top: 5px; text-align: center; }
.jump-latest { position: absolute; bottom: 230px; align-self: center; z-index: 1; border: 1px solid var(--vscode-panel-border); border-radius: 20px; }
.project-header { display:flex; align-items:center; gap:8px; margin:4px 12px; }
.project-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--vscode-descriptionForeground); font-size:.85em; }
.project-bar { margin:8px 0 0; }
.project-tools { margin:0 12px 8px; }
.project-tools > summary { cursor:pointer; color:var(--vscode-descriptionForeground); }
@media (max-width: 420px) { .mode-tabs { flex-wrap:wrap; } .mode-tabs button { flex:1 1 auto; min-width:max-content; padding-left:8px; padding-right:8px; } }
.project-action { font-size:.8em; border:1px solid var(--vscode-panel-border); }
.action-attachContext { color:var(--vscode-charts-blue, var(--vscode-textLink-foreground)); }
.action-codeTask { color:var(--vscode-charts-green, var(--vscode-testing-iconPassed)); }
.action-multiModelTask { color:var(--vscode-charts-purple, var(--vscode-textLink-foreground)); }
.action-runCommand { color:var(--vscode-charts-orange, var(--vscode-editorWarning-foreground)); }
.mode-tabs button[data-mode="PLAN"] { --mode-color:var(--vscode-charts-blue, var(--vscode-focusBorder)); }
.mode-tabs button[data-mode="CODE"] { --mode-color:var(--vscode-charts-green, var(--vscode-focusBorder)); }
.mode-tabs button[data-mode="ORCHESTRATOR"] { --mode-color:var(--vscode-charts-purple, var(--vscode-focusBorder)); }
.mode-tabs button[data-mode="REVIEWER"] { --mode-color:var(--vscode-charts-yellow, var(--vscode-focusBorder)); }
.mode-tabs button[aria-pressed="true"] { color:var(--vscode-foreground); border-color:var(--mode-color); background:color-mix(in srgb,var(--mode-color) 22%,var(--vscode-editor-background)); }
.context-tag { display:flex; align-items:center; justify-content:space-between; gap:8px; border-left:3px solid var(--vscode-charts-blue, var(--vscode-focusBorder)); padding:4px 8px; margin-bottom:6px; font-size:.8em; }
.context-tag[data-valid="false"] { border-left-color:var(--vscode-editorWarning-foreground); color:var(--vscode-editorWarning-foreground); }
.process-panel { border:1px solid var(--vscode-panel-border); border-left:3px solid var(--vscode-charts-blue, var(--vscode-focusBorder)); border-radius:6px; padding:8px; margin:16px 0; }
.process-panel[data-state="finished"] { border-left-color:var(--vscode-testing-iconPassed); }
.process-panel[data-state="failed"] { border-left-color:var(--vscode-errorForeground); }
.process-panel summary { cursor:pointer; font-weight:600; }
.edit-card { margin:16px 0; border:1px solid var(--vscode-panel-border); border-left:3px solid var(--vscode-charts-green,var(--vscode-focusBorder)); padding:10px; border-radius:8px; }
.edit-card p { white-space:pre-wrap; overflow-wrap:anywhere; margin:6px 0; }
.edit-files { padding-left:20px; overflow-wrap:anywhere; }
.edit-progress { display:flex;gap:8px;align-items:center;margin:8px 0;color:var(--vscode-descriptionForeground); }
.edit-progress[hidden] { display:none; }
.edit-progress::before { content:"";width:10px;height:10px;border:2px solid var(--vscode-panel-border);border-top-color:var(--vscode-progressBar-background,var(--vscode-focusBorder));border-radius:50%;animation:edit-spin 1s linear infinite; }
.edit-elapsed { margin-left:auto;font-variant-numeric:tabular-nums;white-space:nowrap; }
@keyframes edit-spin { to {transform:rotate(360deg);} }
@media(prefers-reduced-motion:reduce) {.edit-progress::before{animation:none;}}
.edit-detail { color:var(--vscode-descriptionForeground); }
.edit-card[data-state="failed"] { border-left-color:var(--vscode-errorForeground); }
.compose-modes { margin:0 0 6px; }
.compose-modes button { font-size:.85em; }
.process-command { white-space:pre-wrap; overflow-wrap:anywhere; color:var(--vscode-descriptionForeground); }
.process-output { max-height:220px; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; padding:8px; background:var(--vscode-terminal-background,var(--vscode-editor-background)); color:var(--vscode-terminal-foreground,var(--vscode-foreground)); }
@media (max-width: 360px) { .chat-header { flex-wrap: wrap; } .chat-actions { width: 100%; justify-content: flex-start; } .conversation { padding-left: 10px; padding-right: 10px; } }
@media (prefers-reduced-motion: reduce) { * { scroll-behavior: auto !important; } }
`;
