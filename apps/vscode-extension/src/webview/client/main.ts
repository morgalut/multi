/**
 * Sidebar webview client (browser bundle). Renders ONLY via textContent / DOM construction; model and
 * user text is never interpreted as HTML. Messages from the extension are validated before rendering.
 */
import { z } from "zod";
import { createActivityView } from "./activity-view.js";
import type { Mode } from "@agent-studio/contracts";
import { ExtensionToWebview, HISTORY_REPLAY_RECOVERY_MESSAGE, isRunPinnedToOlderPolicy, MAX_CHAT_TEXT, assistantMeta, modelLine, toolRequestLines, type TranscriptEntry, type ViewState, type WebviewToExtension } from "../messages.js";

// The CSP forbids eval; keep zod off its Function()-based fast path.
z.config({ jitless: true });

interface VsCodeApi {
  postMessage(message: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const post = (m: WebviewToExtension): void => vscode.postMessage(m);

const MODES: readonly Mode[] = ["PLAN", "CODE", "ORCHESTRATOR", "REVIEWER"];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const app = document.getElementById("app");
if (!app) throw new Error("missing #app");

const modeBar = el("div", "bar");
modeBar.setAttribute("role", "toolbar");
modeBar.setAttribute("aria-label", "Mode");
const modeButtons = new Map<Mode, HTMLButtonElement>();
for (const m of MODES) {
  const b = el("button", undefined, m);
  b.type = "button";
  b.title = `Switch to ${m} mode`;
  b.addEventListener("click", () => post({ type: "setMode", mode: m }));
  modeButtons.set(m, b);
  modeBar.append(b);
}
const policyBar = el("div", "bar");
const policyButton = el("button");
policyButton.type = "button";
policyButton.title = "Toggle Manual/Auto execution policy";
policyButton.addEventListener("click", () => post({ type: "togglePolicy" }));
const settingsButton=el("button",undefined,"⚙ Settings");
settingsButton.type="button";settingsButton.title="Model settings";settingsButton.setAttribute("aria-label","Model settings");
settingsButton.addEventListener("click",()=>post({type:"openModelSettings"}));
policyBar.append(policyButton);
const chatBar = el("div", "bar");
chatBar.setAttribute("role", "toolbar");
chatBar.setAttribute("aria-label", "Chat actions");
const newSessionButton = actionButton("New session", { type: "newSession" });
newSessionButton.title = "Start a fresh conversation; previous history stays saved. Cancel active work first.";
const changeModelButton = actionButton("Change model", { type: "selectModel" });
changeModelButton.title = "Choose the model for future messages; active work keeps its selected model.";
for (const button of [newSessionButton, changeModelButton, settingsButton]) button.disabled = true;
chatBar.append(newSessionButton, changeModelButton, settingsButton);

const model = el("div", "model");
const banner = el("div", "banner");
banner.hidden = true;
const bannerText = el("span");
const bannerActions = el("span", "bar");
banner.append(bannerText, bannerActions);

const transcript = el("div", "transcript");
transcript.setAttribute("role", "log");
const historyNotice = el("div", "notice");
historyNotice.textContent = "Showing a bounded conversation view. Full events remain saved in session history.";
historyNotice.hidden = true;

const input = el("textarea");
input.placeholder = "Ask the selected model… (Ctrl+Enter to send)";
input.maxLength = MAX_CHAT_TEXT;
input.setAttribute("aria-label", "Message");
const sendButton = el("button", "primary", "Send");
sendButton.type = "button";
const cancelButton = el("button", undefined, "Cancel");
cancelButton.type = "button";
const actions = el("div", "bar");
actions.append(sendButton, cancelButton);
const activity = createActivityView(post);

app.append(chatBar, modeBar, policyBar, model, banner, historyNotice, transcript, activity.node, input, actions);

function send(): void {
  const text = input.value.trim();
  if (!text) return;
  post({ type: "send", text });
  input.value = "";
}
sendButton.addEventListener("click", send);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    send();
  }
});
cancelButton.addEventListener("click", () => post({ type: "cancel" }));

function actionButton(label: string, msg: WebviewToExtension): HTMLButtonElement {
  const b = el("button", undefined, label);
  b.type = "button";
  b.addEventListener("click", () => post(msg));
  return b;
}

const rendered = new Map<string, HTMLElement>();
let modelName = "model";

function renderEntry(entry: TranscriptEntry, node: HTMLElement): void {
  node.replaceChildren();
  if (entry.kind === "user") {
    node.className = "msg user";
    node.append(el("span", "meta", "You"), document.createTextNode(entry.text));
  } else if (entry.kind === "assistant") {
    node.className = "msg assistant";
    const meta = assistantMeta(entry, modelName);
    node.append(el("span", "meta", meta.header), document.createTextNode(entry.text));
    if (meta.usage) node.append(el("span", "meta usage", meta.usage));
    if (entry.error) node.append(el("span", "meta", entry.error));
  } else if (entry.kind === "tool_request") {
    // Direct providers never execute tools: shown as a request only, with arguments as inert text.
    node.className = "msg tool";
    const lines = toolRequestLines(entry);
    node.append(el("span", "meta", lines.header), el("code", undefined, lines.args));
    if (lines.problem) node.append(el("span", "meta", lines.problem));
  } else {
    node.className = "notice";
    node.textContent = entry.text;
  }
}
function renderTranscript(entries: readonly TranscriptEntry[]): void {
  const keep = new Set<string>();
  let prev: HTMLElement | null = null;
  const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 24;
  for (const entry of entries) {
    keep.add(entry.key);
    let node = rendered.get(entry.key);
    if (!node) {
      node = el("div");
      rendered.set(entry.key, node);
    }
    const sig = JSON.stringify(entry);
    if (node.dataset["sig"] !== sig) {
      renderEntry(entry, node);
      node.dataset["sig"] = sig;
    }
    const expectedNext: ChildNode | null = prev ? prev.nextSibling : transcript.firstChild;
    if (expectedNext !== node) transcript.insertBefore(node, expectedNext);
    prev = node;
  }
  for (const [key, node] of rendered) {
    if (!keep.has(key)) {
      node.remove();
      rendered.delete(key);
    }
  }
  if (atBottom) scrollToEnd();
}
function scrollToEnd(): void {
  window.scrollTo(0, document.body.scrollHeight);
}

function render(state: ViewState): void {
  modelName = state.modelLabel;
  const ready = state.runtime.status === "ready" && state.session !== null;
  const s = state.session;
  for (const [m, b] of modeButtons) {
    b.setAttribute("aria-pressed", String(s?.mode === m));
    b.disabled = !ready;
  }
  policyButton.textContent = s ? (s.policy === "MANUAL" ? "Manual ⇄ Auto: MANUAL" : "Manual ⇄ Auto: AUTO") : "Manual ⇄ Auto";
  policyButton.setAttribute("aria-pressed", String(s?.policy === "AUTO"));
  policyButton.disabled = !ready;
  model.textContent = modelLine(state);

  bannerActions.replaceChildren();
  banner.classList.remove("error");
  if (state.runtime.status !== "ready") {
    banner.hidden = false;
    if (state.runtime.status === "failed") {
      banner.classList.add("error");
      bannerText.textContent = `Runtime unavailable: ${state.runtime.message ?? "unknown error"}`;
      if(state.runtime.message===HISTORY_REPLAY_RECOVERY_MESSAGE)bannerActions.append(actionButton("Resume Session History",{type:"resumeHistory"}));
      bannerActions.append(actionButton("Restart Runtime", { type: "restartRuntime" }), actionButton("Show Logs", { type: "showLogs" }));
    } else if (state.runtime.status === "restricted") {
      bannerText.textContent = state.runtime.message ?? "Restricted Mode: Agent Studio is disabled.";
    } else {
      bannerText.textContent = state.runtime.status === "starting" ? "Starting runtime…" : "Runtime stopped.";
      if (state.runtime.status === "stopped") bannerActions.append(actionButton("Restart Runtime", { type: "restartRuntime" }));
    }
  } else if (state.activeRun && isRunPinnedToOlderPolicy(state) && s) {
    banner.hidden = false;
    bannerText.textContent = `The running response is pinned to ${state.activeRun.mode} (policy v${state.activeRun.policyVersion}). ${s.mode} · ${s.policy} applies to the next message.`;
    bannerActions.append(actionButton("Cancel run", { type: "cancel" }));
  } else {
    banner.hidden = true;
    bannerText.textContent = "";
  }
  if(ready&&state.model===null&&state.activeRun===null){
    banner.hidden=false;
    bannerText.textContent="Choose a model to enable chat. Saved API keys stay in Settings; account sign-in is optional and separate.";
    bannerActions.append(actionButton("Choose model",{type:"selectModel"}),actionButton("Model settings",{type:"openModelSettings"}));
  }

  renderTranscript(state.transcript);
  activity.render(state);
  historyNotice.hidden = !state.historyWindowed;
  sendButton.disabled = !ready || state.activeRun !== null || state.model===null;
  input.disabled = !ready || state.model===null;
  input.placeholder = state.model === null ? "Use Choose model or Change model to enable chat with a saved API/local connection" : "Ask the selected model… (Ctrl+Enter to send)";
  settingsButton.disabled = !ready;
  newSessionButton.disabled = !ready || state.activeRun !== null;
  changeModelButton.disabled = !ready;
  cancelButton.disabled = !ready || state.activeRun === null;
}

window.addEventListener("message", (ev: MessageEvent<unknown>) => {
  const parsed = ExtensionToWebview.safeParse(ev.data);
  if (!parsed.success) return; // ignore anything that is not a valid state message
  render(parsed.data.state);
});

post({ type: "ready" });
