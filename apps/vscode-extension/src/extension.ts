/**
 * Agent Studio VS Code extension. Integrates through native VS Code features only:
 * an activity-bar webview view, a status bar item, commands/keybindings and an output channel.
 * The extension delegates isolated execution to its bundled runtime worker and native broker.
 */
import * as vscode from "vscode";
import type { Event, Mode, Session } from "@agent-studio/contracts";
import { AgentStudio, StructuredLog } from "./studio.js";
import { CHAT_VIEW_ID, ChatViewProvider, handleWebviewMessage, runOp, type WebviewMessageResult } from "./webview/provider.js";
import type { RuntimeStatus, ViewState } from "./webview/messages.js";

export const COMMANDS = {
  setMode: {
    PLAN: "agentStudio.setMode.plan",
    CODE: "agentStudio.setMode.code",
    ORCHESTRATOR: "agentStudio.setMode.orchestrator",
    REVIEWER: "agentStudio.setMode.reviewer",
  } satisfies Record<Mode, string>,
  togglePolicy: "agentStudio.togglePolicy",
  selectMode: "agentStudio.selectMode",
  showLogs: "agentStudio.showLogs",
  newSession: "agentStudio.newSession",
  restartRuntime: "agentStudio.restartRuntime",
  runIsolatedCommand: "agentStudio.runIsolatedCommand",
} as const;

const MODE_DESCRIPTIONS: Record<Mode, string> = {
  PLAN: "Read, analyze and plan; no source edits",
  CODE: "Implement in a scratch workspace; no original edits",
  ORCHESTRATOR: "Plan a task graph and delegate; scratch only",
  REVIEWER: "Read-only investigation and findings",
};

/** Exposed ONLY when the extension runs in ExtensionMode.Test (E2E). */
export interface AgentStudioTestApi {
  whenStarted(): Promise<void>;
  runtimeStatus(): { status: RuntimeStatus; message?: string };
  statusBarText(): string;
  session(): Session | null;
  events(): readonly Event[];
  viewState(): ViewState;
  viewResolved(): boolean;
  webviewClientReady(): boolean;
  workerPid(): number | undefined;
  dbPath(): string;
  outputLines(): readonly string[];
  send(text: string): Promise<{ runId: string }>;
  postWebviewMessage(raw: unknown): Promise<WebviewMessageResult>;
}

let studio: AgentStudio | undefined;

function statusBarText(s: AgentStudio): { text: string; tooltip: string; command: string } {
  const rt = s.runtimeStatus;
  const session = s.session;
  if (rt.status === "ready" && session) {
    return { text: `${session.mode} · ${session.policy}`, tooltip: `Agent Studio: ${session.mode} mode, ${session.policy} policy (v${session.policyVersion}). Click to change mode.`, command: COMMANDS.selectMode };
  }
  switch (rt.status) {
    case "starting":
      return { text: "$(sync~spin) Agent Studio", tooltip: "Agent Studio: starting runtime…", command: COMMANDS.showLogs };
    case "restricted":
      return { text: "$(shield) Agent Studio", tooltip: "Agent Studio is disabled in Restricted Mode.", command: COMMANDS.showLogs };
    case "failed":
      return { text: "$(error) Agent Studio", tooltip: `Agent Studio runtime unavailable: ${rt.message ?? "unknown"}. Click to restart.`, command: COMMANDS.restartRuntime };
    default:
      return { text: "$(circle-slash) Agent Studio", tooltip: "Agent Studio runtime stopped. Click to restart.", command: COMMANDS.restartRuntime };
  }
}

async function selectMode(s: AgentStudio): Promise<Session | undefined> {
  const current = s.session;
  type Item = vscode.QuickPickItem & { mode?: Mode; toggle?: true };
  const items: Item[] = (Object.keys(MODE_DESCRIPTIONS) as Mode[]).map((m) => ({
    label: m,
    description: current?.mode === m ? "(current)" : "",
    detail: MODE_DESCRIPTIONS[m],
    mode: m,
  }));
  items.push({ label: "", kind: vscode.QuickPickItemKind.Separator });
  items.push({ label: `Execution policy: ${current?.policy ?? "?"} → ${current?.policy === "AUTO" ? "MANUAL" : "AUTO"}`, toggle: true });
  const pick = await vscode.window.showQuickPick(items, { title: "Agent Studio mode", placeHolder: "Mode applies to the next action; running work stays pinned." });
  if (!pick) return undefined;
  if (pick.toggle) return runOp(s, () => s.togglePolicy());
  if (pick.mode) {
    const mode = pick.mode;
    return runOp(s, () => s.setMode(mode));
  }
  return undefined;
}

export function activate(context: vscode.ExtensionContext): AgentStudioTestApi | undefined {
  const channel = vscode.window.createOutputChannel("Agent Studio");
  const commandOutput = vscode.window.createOutputChannel("Agent Studio Isolated Command");
  const log = new StructuredLog(channel);
  const s = new AgentStudio(context, log);
  studio = s;
  const provider = new ChatViewProvider(context.extensionUri, s);

  const status = vscode.window.createStatusBarItem("agentStudio.mode", vscode.StatusBarAlignment.Right, 100);
  status.name = "Agent Studio Mode";
  const refreshStatus = () => {
    const v = statusBarText(s);
    status.text = v.text;
    status.tooltip = v.tooltip;
    status.command = v.command;
  };
  refreshStatus();
  status.show();

  context.subscriptions.push(
    channel,
    commandOutput,
    s,
    provider,
    status,
    s.onDidChange(refreshStatus),
    vscode.window.registerWebviewViewProvider(CHAT_VIEW_ID, provider),
    ...(Object.entries(COMMANDS.setMode) as [Mode, string][]).map(([mode, id]) => vscode.commands.registerCommand(id, () => runOp(s, () => s.setMode(mode)))),
    vscode.commands.registerCommand(COMMANDS.togglePolicy, () => runOp(s, () => s.togglePolicy())),
    vscode.commands.registerCommand(COMMANDS.selectMode, () => selectMode(s)),
    vscode.commands.registerCommand(COMMANDS.showLogs, () => channel.show(true)),
    vscode.commands.registerCommand(COMMANDS.newSession, () => runOp(s, () => s.newSession())),
    vscode.commands.registerCommand(COMMANDS.runIsolatedCommand, () => runOp(s, () => s.runIsolatedCommand({
      promptArgv: async () => vscode.window.showInputBox({
        title: "Isolated command arguments",
        prompt: "Enter a JSON array with the executable first and each argument as a separate string.",
        placeHolder: '["/usr/bin/printf", "hello"]',
        ignoreFocusOut: true,
      }),
      confirm: async (detail) => {
        const answer = await vscode.window.showWarningMessage("Approve one isolated command?", { modal: true, detail }, "Approve Once", "Deny");
        return answer === "Approve Once" ? "approve" : answer === "Deny" ? "deny" : undefined;
      },
      recordDecision: (trace, decision) => log.write("isolated_command_decision", { ...trace, decision }),
      progress: async (run) => vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: "Running isolated command",
        cancellable: true,
      }, (_progress, cancellation) => run(cancellation)),
      showResult: (result, trace) => {
        log.write("isolated_command_result", {
          ...trace,
          state: result.state, exitCode: result.exitCode, cancelled: result.cancelled,
          timedOut: result.timedOut, outputExceeded: result.outputExceeded,
          stdoutBytes: Buffer.byteLength(result.stdout), stderrBytes: Buffer.byteLength(result.stderr),
        });
        commandOutput.clear();
        commandOutput.appendLine(`State ${result.state}. Exit code ${result.exitCode ?? "unavailable"}.`);
        if (result.cancelled) commandOutput.appendLine("Cancelled.");
        if (result.timedOut) commandOutput.appendLine("Time limit reached.");
        if (result.outputExceeded) commandOutput.appendLine("Output limit reached.");
        if (result.error) commandOutput.appendLine(result.error);
        if (result.stdout) { commandOutput.appendLine("\nStandard output"); commandOutput.appendLine(result.stdout); }
        if (result.stderr) { commandOutput.appendLine("\nStandard error"); commandOutput.appendLine(result.stderr); }
        commandOutput.show(true);
      },
    }))),
    vscode.commands.registerCommand(COMMANDS.restartRuntime, async () => {
      await s.restart();
      return s.runtimeStatus.status;
    }),
  );

  log.write("activated", { extensionMode: vscode.ExtensionMode[context.extensionMode], vscode: vscode.version, trusted: vscode.workspace.isTrusted });
  const started = s.start();

  if (context.extensionMode !== vscode.ExtensionMode.Test) return undefined;
  return {
    whenStarted: () => started,
    runtimeStatus: () => s.runtimeStatus,
    statusBarText: () => status.text,
    session: () => s.session,
    events: () => s.events,
    viewState: () => s.viewState(),
    viewResolved: () => provider.resolved,
    webviewClientReady: () => provider.clientReady,
    workerPid: () => s.workerPid,
    dbPath: () => s.dbPath,
    outputLines: () => log.lines(),
    send: (text) => s.send(text),
    postWebviewMessage: (raw) => handleWebviewMessage(s, raw),
  };
}

export async function deactivate(): Promise<void> {
  const s = studio;
  studio = undefined;
  await s?.shutdown();
}
