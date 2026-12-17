/**
 * Sidebar webview client (browser bundle). Renders ONLY via textContent / DOM construction; model and
 * user text is never interpreted as HTML. Messages from the extension are validated before rendering.
 */
import { z } from "zod";
import { splitChatContent } from "./chat-content.js";
import {createEditView} from './edit-view.js';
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

const header = el("header", "chat-header");
const brand = el("strong", "brand", "Agent Studio");
const modeBar = el("div", "bar mode-tabs");
modeBar.setAttribute("role", "toolbar");
modeBar.setAttribute("aria-label", "Mode");
const modeButtons = new Map<Mode, HTMLButtonElement>();
for (const m of MODES) {
  const b = el("button", undefined, m);
  b.type = "button";
  b.title = `Switch to ${m} mode`;
  b.dataset["mode"] = m;
  b.addEventListener("click", () => post({ type: "setMode", mode: m }));
  modeButtons.set(m, b);
  modeBar.append(b);
}
const policyBar = el("div", "bar policy-bar");
const policyButton = el("button");
policyButton.type = "button";
policyButton.title = "Toggle Manual/Auto execution policy";
policyButton.addEventListener("click", () => post({ type: "togglePolicy" }));
const settingsButton=el("button",undefined,"⚙ Settings");
settingsButton.type="button";settingsButton.title="Model settings";settingsButton.setAttribute("aria-label","Model settings");
settingsButton.addEventListener("click",()=>post({type:"openModelSettings"}));
policyBar.append(policyButton);
const chatBar = el("div", "bar chat-actions");
chatBar.setAttribute("role", "toolbar");
chatBar.setAttribute("aria-label", "Chat actions");
const newSessionButton = actionButton("New session", { type: "newSession" });
newSessionButton.title = "Start a fresh conversation; previous history stays saved. Cancel active work first.";
const changeModelButton = actionButton("Change model", { type: "selectModel" });
changeModelButton.title = "Choose the model for future messages; active work keeps its selected model.";
for (const button of [newSessionButton, changeModelButton, settingsButton]) button.disabled = true;
const historyButton = actionButton("History", {type:"showSessionHistory"});
historyButton.title = "Browse saved conversations";
const openPlanButton=actionButton("Open plan",{type:"openSavedPlan"});
openPlanButton.title="Open this session’s saved PLAN.md. Follow-up messages reuse it as context.";
chatBar.append(newSessionButton, historyButton, openPlanButton, settingsButton);
header.append(brand, chatBar);
changeModelButton.classList.add("model-picker");

const projectBar = el("div", "bar project-bar");
projectBar.setAttribute("role","toolbar");projectBar.setAttribute("aria-label","Project tools");
const chooseProjectButton=actionButton("▣ Choose project",{type:"selectProject"});
chooseProjectButton.title="Choose a local folder for this window. Finish or cancel active work first.";
const projectName=el("div","project-name","No project selected");
const projectActions=new Map<string,HTMLButtonElement>();
for(const [label,action] of [["Manage tools","tools"],["Set up Git","projectGit"],["Add task notes","taskContext"],["Plan with agents","smartTask"],["New agent","createAgent"],["Manage agents","agents"],["Add project files","attachContext"],["Create a plan","codeTask"],["Choose task models","multiModelTask"],["Manage tasks","taskControls"],["Run a command","runCommand"],["Running commands","processes"],["Select files to edit","editSelectedFiles"],["Previous changes","editHistory"]] as const){
 const button=actionButton(label,{type:"projectAction",action});button.classList.add("project-action",`action-${action}`);projectActions.set(action,button);projectBar.append(button);
}
const projectHeader=el("div","project-header");projectHeader.append(chooseProjectButton,projectName);
const agentStatus=el('div','notice');agentStatus.hidden=true;agentStatus.setAttribute('role','status');
const contextTag=el("div","context-tag");contextTag.hidden=true;
const contextLabel=el("span");const removeContext=actionButton("Remove",{type:"clearContext"});contextTag.append(contextLabel,removeContext);
const processPanel=el("details","process-panel");processPanel.hidden=true;processPanel.open=true;
const processHeading=el("summary",undefined,"Process");
const processCommand=el("pre","process-command"),processOutput=el("pre","process-output");
const processActions=el("div","bar");processActions.append(actionButton("Refresh status",{type:"projectAction",action:"processes"}));
const stopProcess=actionButton("Stop process",{type:"projectAction",action:"cancelProcess"});processActions.append(stopProcess);
processPanel.append(processHeading,processCommand,processOutput,processActions,el("div","notice","Only this session’s approved isolated command is controlled. Output is bounded and retained in this app session."));
const model = el("div", "model");
const banner = el("div", "banner");
banner.hidden = true;
const bannerText = el("span");
const bannerActions = el("span", "bar");
banner.append(bannerText, bannerActions);

const conversation = el("main", "conversation");
conversation.setAttribute("aria-label", "Conversation");
const welcome = el("section", "welcome");
welcome.append(el("h2", undefined, "What would you like to build?"), el("p", undefined, "Plan a change, explore your code, or review your work."));
const suggestions = el("div", "suggestions");
for (const [title, prompt] of [["Explore this project", "Explain the structure of this project and its main components."], ["Plan a change", "Help me plan a change. Ask me what I want to build first."], ["Hello world", "Help me create a file that prints Hello, world! Explain the proposed change first."]]) {
  const button = el("button", "suggestion", title); button.type = "button";
  button.addEventListener("click", () => { input.value = prompt!; resizeInput(); input.focus(); });
  suggestions.append(button);
}
welcome.append(suggestions);
const transcript = el("div", "transcript");
transcript.setAttribute("role", "log");
transcript.setAttribute("aria-label", "Chat messages");
transcript.setAttribute("aria-live", "polite");
const jumpButton = el("button", "jump-latest", "↓ Latest message");
jumpButton.type = "button"; jumpButton.hidden = true;
jumpButton.addEventListener("click", scrollToEnd);
conversation.addEventListener("scroll", () => { jumpButton.hidden = isAtBottom(); });
const historyNotice = el("div", "notice");
historyNotice.textContent = "Showing a bounded conversation view. Full events remain saved in session history.";
historyNotice.hidden = true;

const input = el("textarea");
input.placeholder = "Ask the selected model… (Ctrl+Enter to send)";
input.maxLength = MAX_CHAT_TEXT;
input.setAttribute("aria-label", "Message");
const sendButton = el("button", "primary", "Send");
sendButton.type = "button";
const cancelButton = el("button", undefined, "Stop answer");
cancelButton.type = "button";
const composer = el("footer", "composer");
const composerBox = el("div", "composer-box");
const actions = el("div", "bar composer-actions");
actions.append(sendButton, cancelButton);
const editView=createEditView(post);
const composeModes=el('div','bar compose-modes');
const chatModeButton=el('button','chat-mode-button','Chat'),editModeButton=el('button','edit-mode-button','Edit files');
chatModeButton.type=editModeButton.type='button';
let editMode=false,lastState:ViewState|undefined,lastComposerMode:Mode|undefined,lastComposerSession:string|undefined;
/** While files are prepared the composer offers Chat, and returns to Edit files only if nothing was typed meanwhile. */
let editWasBusy=false,returnToEdit=false;
const chooseComposeMode=(editing:boolean)=>{editMode=editing;returnToEdit=false;if(lastState)render(lastState);input.focus();};
chatModeButton.addEventListener('click',()=>chooseComposeMode(false));editModeButton.addEventListener('click',()=>chooseComposeMode(true));
composeModes.append(chatModeButton,editModeButton);

const composerHint = el("div", "composer-hint", "Ctrl/⌘ + Enter to send · Enter for a new line");
composerBox.append(input, actions);
policyBar.prepend(changeModelButton);
const costPreview=el('details','task-cost-preview'),costTitle=el('summary',undefined,'Coding task cost & model limits'),costText=el('pre','notice');costText.style.whiteSpace='pre-wrap';costPreview.append(costTitle,costText);
composer.append(contextTag, policyBar, model, composeModes, costPreview, composerBox, composerHint);
conversation.append(welcome, historyNotice, transcript, editView.node, processPanel);
// Closed by default: the conversation and the file card need the space.
const projectTools=el("details","project-tools");projectTools.append(el("summary",undefined,"Project tools"),projectBar);
app.append(header, projectHeader, modeBar, projectTools, agentStatus, banner, conversation, jumpButton, composer);
function resizeInput(): void { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; }
input.addEventListener("input", resizeInput);
let canSend = false;
/** After sending, show the new reply or file card even if the user was reading above. */
let followNext = false;

function send(): void {
  const text = input.value.trim();
  if (!text || !canSend) return;
  if(editMode&&text.length>4096)return;
  canSend = false;
  sendButton.disabled = true;
  post({ type: editMode?'edit':'send', text });
  input.value = "";
  resizeInput();
  followNext = true;
}
sendButton.addEventListener("click", send);
input.addEventListener("keydown", (e) => {
  if (!e.isComposing && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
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

function appendCopy(node: HTMLElement, text: string, label: string): void {
  const button = el("button", "copy-button", label); button.type = "button";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
    catch { button.textContent = "Select text to copy"; }
  });
  node.append(button);
}
function renderEntry(entry: TranscriptEntry, node: HTMLElement): void {
  node.replaceChildren();
  if (entry.kind === "user") {
    node.className = "msg user";
    node.append(el("span", "meta", "You"), el("div", "message-content", entry.text));
    appendCopy(node, entry.text, "Copy message");
  } else if (entry.kind === "assistant") {
    node.className = "msg assistant";
    const meta = assistantMeta(entry, modelName);
    node.append(el("span", "meta", meta.header));
    const content = el("div", "message-content");
    for (const block of splitChatContent(entry.text)) {
      if (block.kind === "text") content.append(el("div", "prose", block.text));
      else {
        const codeBlock = el("section", "code-block");
        const codeHeader = el("div", "code-header");
        codeHeader.append(el("span", undefined, block.language));
        appendCopy(codeHeader, block.text, "Copy code");
        const pre = el("pre"); pre.append(el("code", undefined, block.text));
        codeBlock.append(codeHeader, pre); content.append(codeBlock);
      }
    }
    node.append(content);
    if (entry.text) appendCopy(node, entry.text, "Copy response");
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
  const atBottom = isAtBottom();
  for (const entry of entries) {
    if(entry.kind==='notice')continue;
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
function isAtBottom(): boolean { return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight <= 40; }
function scrollToEnd(): void {
  conversation.scrollTop = conversation.scrollHeight;
  jumpButton.hidden = true;
}

function render(state: ViewState): void {
  const followEnd=followNext||isAtBottom();
  lastState=state;
  if(state.session?.mode!==lastComposerMode||state.session?.id!==lastComposerSession){lastComposerMode=state.session?.mode;lastComposerSession=state.session?.id;editMode=!state.editBusy&&(lastComposerMode==='CODE'||lastComposerMode==='ORCHESTRATOR');}
  const mayEdit=!!state.project&&!!state.session&&['CODE','ORCHESTRATOR'].includes(state.session.mode);
  const editBusy=!!state.editBusy;
  if(editBusy&&!editWasBusy&&editMode&&!input.value.trim()){editMode=false;returnToEdit=true;}
  else if(!editBusy&&editWasBusy){if(returnToEdit&&!input.value.trim())editMode=true;returnToEdit=false;}
  editWasBusy=editBusy;
  if(!mayEdit)editMode=false;
  composerHint.textContent=state.chatBlocked?state.chatBlocked:editBusy?(editMode?"A file edit is running · choose Chat to keep talking, or wait to send this edit":"Files are being prepared · you can keep chatting"):editMode?"Describe the change · files are found automatically · review before Apply":"Ctrl/⌘ + Enter to send · Enter for a new line";
  editModeButton.disabled=!mayEdit||state.runtime.status!=='ready';
  chatModeButton.setAttribute('aria-pressed',String(!editMode));editModeButton.setAttribute('aria-pressed',String(editMode));
  editView.render(state.edit);
  projectName.textContent=state.project?.name??"No project selected";
  projectName.title=state.project?.root??"Choose a local project folder";
  chooseProjectButton.textContent=state.project?"▣ Change project":"▣ Choose project";
  for(const [action,button] of projectActions)button.disabled=state.runtime.status!=="ready"||!state.project||(state.activeRun!==null&&!["taskControls","processes","agents","taskContext"].includes(action));
  const taskContext=projectActions.get('taskContext')!;taskContext.disabled=taskContext.disabled||!state.agent?.acceptingContext;taskContext.title='Add a clarification or file excerpt to the running background agent. It is retained for the next model step.';
  agentStatus.hidden=!state.agent;agentStatus.textContent=state.agent?`${state.agent.stage} · Context: v${state.agent.contextVersionUsed} included${state.agent.contextVersion>state.agent.contextVersionUsed?`; v${state.agent.contextVersion} queued`:''}`:'';
  costPreview.hidden=!state.taskEstimate||!['CODE','ORCHESTRATOR'].includes(state.session?.mode??'');costText.textContent=state.taskEstimate??'';
  contextTag.hidden=!state.contextAttachment;
  contextLabel.textContent=state.contextAttachment?`${state.contextAttachment.valid===false?"Stale context — preview again · ":""}${state.contextAttachment.paths.length} file(s) · ${state.contextAttachment.model} · next chat message`:"";
  contextTag.dataset["valid"]=String(state.contextAttachment?.valid!==false);
  contextTag.title=state.contextAttachment?state.contextAttachment.paths.join("\n"):"";
  const process=state.process;
  processPanel.hidden=!process;
  if(process){
    const run=process.run;
    processPanel.dataset["state"]=run.state;
    processHeading.textContent=`Process · ${process.uncertain?"outcome unconfirmed":run.state}${run.exitCode===null?"":` · exit ${run.exitCode}`}${run.cancelled?" · cancelled":""}${run.timedOut?" · timed out":""}${run.outputExceeded?" · output limit":""}`;
    processCommand.textContent=JSON.stringify(process.argv);
    processOutput.textContent=[run.stdout?`stdout\n${run.stdout}`:"",run.stderr?`stderr\n${run.stderr}`:"",run.error??""].filter(Boolean).join("\n\n")||"Waiting for output…";
    stopProcess.disabled=!!process.uncertain||run.state!=="running";
  }
  modelName = state.modelLabel;
  const ready = state.runtime.status === "ready" && state.session !== null;
  const s = state.session;
  for (const [m, b] of modeButtons) {
    b.setAttribute("aria-pressed", String(s?.mode === m));
    b.disabled = !ready;
  }
  policyButton.textContent = s ? (s.policy === "MANUAL" ? "Manual" : "Auto") : "Manual";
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

  welcome.hidden = state.transcript.some(entry => entry.kind === "user" || entry.kind === "assistant");
  renderTranscript(state.transcript);
  if(followEnd)scrollToEnd(); // the file card grows below the transcript
  if(state.edit||state.transcript.length)followNext=false;
  historyNotice.hidden = !state.historyWindowed;
  canSend = ready && state.model !== null && !state.chatBlocked && (editMode ? !editBusy : state.activeRun === null);
  sendButton.textContent='Send';
  sendButton.disabled = !canSend;
  cancelButton.hidden = state.activeRun === null;
  sendButton.hidden = !editMode && state.activeRun !== null;
  historyButton.disabled = !ready || state.activeRun !== null || !!state.editBusy;
  changeModelButton.textContent = `▾ ${state.modelLabel || "Choose model"}`;
  changeModelButton.setAttribute("aria-label", "Change model");
  input.disabled = !ready || state.model===null;
  input.maxLength=editMode?4096:MAX_CHAT_TEXT;
  input.placeholder = state.model === null ? "Use Choose model or Change model to enable chat with a saved API/local connection" : editMode?'Describe what to change in this project…':'Ask the selected model… (Ctrl+Enter to send)';
  settingsButton.disabled = !ready;
  newSessionButton.disabled = !ready || state.activeRun !== null || !!state.editBusy;
  changeModelButton.disabled = !ready;
  cancelButton.disabled = !ready || state.activeRun === null;
}

window.addEventListener("message", (ev: MessageEvent<unknown>) => {
  const parsed = ExtensionToWebview.safeParse(ev.data);
  if (!parsed.success) return; // ignore anything that is not a valid state message
  if (parsed.data.type === "restore") { input.value = input.value.trim() ? `${parsed.data.text}\n${input.value}` : parsed.data.text; editMode = false; resizeInput(); if (lastState) render(lastState); return; }
  render(parsed.data.state);
});

post({ type: "ready" });
