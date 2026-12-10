/**
 * Extension-host composition root: runtime worker lifecycle, session controller and UI state.
 * Fails closed: if the worker cannot be started or the handshake fails, every feature is disabled and
 * the user is offered "Restart Runtime" / "Show Logs".
 */
import * as vscode from "vscode";
import { mkdir } from "node:fs/promises";
import { release } from "node:os";
import { NativeSafetyConfig, SAFETY_PROTOCOL_VERSION, type Event, type ExecutionPolicy, type Mode, type Session } from "@agent-studio/contracts";
import { RpcRequestError } from "./rpc-client.js";
import { requireCommandSession, runIsolatedCommand, type SafetyCommandUi } from "./safety-command.js";
import { SessionController, type EventSource } from "./session-controller.js";
import { ensureSessionDir, sessionDbPath, workspaceKey } from "./storage.js";
import { describeWorkerExit, launchWorker, type WorkerConnection } from "./worker-launcher.js";
import type { RuntimeStatus, ViewState } from "./webview/messages.js";

export const MODEL_LABEL = "Fake model (offline)";
export const EXTENSION_BUILD = "0.1.0";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** One structured JSON line per entry in the "Agent Studio" output channel. */
export class StructuredLog {
  private readonly recent: string[] = [];
  constructor(private readonly channel: vscode.OutputChannel) {}

  write(type: string, fields: Record<string, unknown>): void {
    const line = JSON.stringify({ ts: new Date().toISOString(), type, ...fields });
    this.channel.appendLine(line);
    this.recent.push(line);
    if (this.recent.length > 2000) this.recent.splice(0, this.recent.length - 2000);
  }

  log(level: LogLevel, message: string): void {
    this.write("log", { level, message });
  }

  event(e: Event, source: EventSource): void {
    const p = e.payload;
    const fields: Record<string, unknown> = { source, sessionId: e.sessionId, seq: e.seq, kind: p.kind, eventId: e.id, traceId: e.traceId };
    if ("runId" in p) fields["runId"] = p.runId;
    // Chat text is user/model content: log sizes, not content.
    if (p.kind === "chat.user_message" || p.kind === "model.text_delta") fields["chars"] = p.text.length;
    if (p.kind === "session.mode_changed" || p.kind === "session.policy_changed") Object.assign(fields, { from: p.from, to: p.to, policyVersion: p.policyVersion });
    if (p.kind === "model.stream_started") Object.assign(fields, { mode: p.mode, policyVersion: p.policyVersion, providerId: p.providerId, modelId: p.modelId });
    if (p.kind === "model.stream_failed") Object.assign(fields, { code: p.code });
    if (p.kind === "log") Object.assign(fields, { level: p.level, message: p.message });
    this.write("event", fields);
  }

  worker(line: string): void {
    let parsed: unknown = line;
    try {
      parsed = JSON.parse(line);
    } catch {
      /* keep raw */
    }
    this.write("worker", { line: parsed });
  }

  lines(): readonly string[] {
    return this.recent;
  }
}

export class AgentStudio implements vscode.Disposable {
  private status: RuntimeStatus = "stopped";
  private message: string | undefined;
  private connection: WorkerConnection | undefined;
  private controller: SessionController | undefined;
  private safetyConfig: NativeSafetyConfig | undefined;
  private isolatedCommandActive = false;
  private generation = 0;
  private starting: Promise<void> | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [this.changed];
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    readonly log: StructuredLog,
  ) {
    this.disposables.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        if (this.status === "restricted") void this.start();
      }),
    );
  }

  get runtimeStatus(): { status: RuntimeStatus; message?: string } {
    return this.message === undefined ? { status: this.status } : { status: this.status, message: this.message };
  }

  get session(): Session | null {
    return this.controller?.session ?? null;
  }

  get events(): readonly Event[] {
    return this.controller?.events ?? [];
  }

  get workerPid(): number | undefined {
    return this.connection?.pid;
  }

  get dbPath(): string {
    return sessionDbPath(this.context.globalStorageUri.fsPath, this.workspaceId);
  }

  get workspaceId(): string {
    return workspaceKey(vscode.workspace.workspaceFolders?.[0]?.uri.toString());
  }

  viewState(): ViewState {
    const base = { runtime: this.runtimeStatus, modelLabel: MODEL_LABEL };
    if (this.controller && this.status === "ready") return this.controller.viewState(base);
    return { ...base, session: null, transcript: [], activeRun: null };
  }

  /** Starts (or returns the in-flight start of) the runtime. Never throws; failures set status "failed". */
  start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  async restart(): Promise<void> {
    if (this.starting) await this.starting;
    await this.stop("restart requested");
    await this.start();
  }

  async stop(reason: string): Promise<void> {
    this.generation++;
    const conn = this.connection;
    this.connection = undefined;
    this.safetyConfig = undefined;
    this.controller?.dispose();
    this.controller = undefined;
    if (conn) {
      this.log.log("info", `stopping runtime (${reason})`);
      const exit = await conn.stop();
      this.log.write("runtime_exit", { code: exit.code, signal: exit.signal, expected: true });
    }
    this.setStatus("stopped", undefined);
  }

  // ---- operations used by commands and the webview ----

  async setMode(mode: Mode): Promise<Session> {
    return this.require().setMode(mode);
  }

  async setPolicy(policy: ExecutionPolicy): Promise<Session> {
    return this.require().setPolicy(policy);
  }

  async togglePolicy(): Promise<Session> {
    return this.require().togglePolicy();
  }

  async send(text: string): Promise<{ runId: string }> {
    return this.require().send(text);
  }

  async cancel(): Promise<boolean> {
    return this.require().cancel();
  }

  async newSession(): Promise<Session> {
    return this.require().newSession();
  }

  /** Only the extension's command palette route supplies UI callbacks for human approval. */
  async runIsolatedCommand(ui: SafetyCommandUi): Promise<void> {
    if (this.isolatedCommandActive) throw new Error("An isolated command is already being reviewed or run.");
    const connection = this.connection;
    const config = this.safetyConfig;
    const session = requireCommandSession(this.session);
    if (this.status !== "ready" || !config || connection?.ack.version !== SAFETY_PROTOCOL_VERSION) {
      throw new RpcRequestError("remote", "UNSUPPORTED_ISOLATION", "Isolated commands require a trusted single-folder local Linux workspace and a build with the native broker.", "safety.prepare");
    }
    const assertCurrent = () => {
      const folder = this.localSafetyFolder();
      const current = requireCommandSession(this.session);
      if (this.connection !== connection || folder?.uri.fsPath !== config.workspaceRoot || current.id !== session.id ||
        current.mode !== session.mode || current.policy !== session.policy || current.policyVersion !== session.policyVersion) {
        throw new Error("The workspace, session, or policy changed. Review a new isolated command before running it.");
      }
      if (vscode.workspace.textDocuments.some((doc) => doc.isDirty && vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === folder.uri.toString())) {
        throw new Error("Save or discard your workspace's unsaved editor changes before preparing an isolated command.");
      }
    };
    assertCurrent();
    this.isolatedCommandActive = true;
    try {
      await runIsolatedCommand({ session, workspaceRoot: config.workspaceRoot, request: connection.rpc.request.bind(connection.rpc), assertCurrent }, ui);
    } finally {
      this.isolatedCommandActive = false;
    }
  }

  dispose(): void {
    void this.stop("extension deactivated");
    for (const d of this.disposables) d.dispose();
  }

  /** Awaitable shutdown for deactivate(). */
  async shutdown(): Promise<void> {
    await this.stop("extension deactivated");
  }

  // ---- internals ----

  private require(): SessionController {
    if (this.status !== "ready" || !this.controller) {
      throw new RpcRequestError("closed", "INTERNAL", this.status === "restricted" ? "Agent Studio is disabled in Restricted Mode (untrusted workspace)." : "The Agent Studio runtime is not running.", "n/a");
    }
    return this.controller;
  }

  private setStatus(status: RuntimeStatus, message: string | undefined): void {
    this.status = status;
    this.message = message;
    this.changed.fire();
  }

  private localSafetyFolder(): vscode.WorkspaceFolder | undefined {
    if (!vscode.workspace.isTrusted || vscode.env.remoteName || process.platform !== "linux" || process.arch !== "x64" || /microsoft|wsl/i.test(release())) return undefined;
    const folders = vscode.workspace.workspaceFolders;
    return folders?.length === 1 && folders[0]?.uri.scheme === "file" ? folders[0] : undefined;
  }

  private async loadSafetyConfig(): Promise<NativeSafetyConfig | undefined> {
    const folder = this.localSafetyFolder();
    if (!folder || this.context.extensionUri.scheme !== "file" || this.context.globalStorageUri.scheme !== "file") return undefined;
    const native = vscode.Uri.joinPath(this.context.extensionUri, "native");
    try {
      const raw = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(native, "manifest.json"));
      const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as { target?: unknown; coreDigest?: unknown; shimDigest?: unknown };
      if (manifest?.target !== "x86_64-unknown-linux-gnu") return undefined;
      const config = NativeSafetyConfig.safeParse({
        workspaceRoot: folder.uri.fsPath,
        scratchParent: vscode.Uri.joinPath(this.context.globalStorageUri, "scratch").fsPath,
        corePath: vscode.Uri.joinPath(native, "agentstudio-core").fsPath,
        shimPath: vscode.Uri.joinPath(native, "agentstudio-exec-shim").fsPath,
        coreDigest: manifest.coreDigest, shimDigest: manifest.shimDigest, workspaceTrusted: true,
      });
      if (!config.success) return undefined;
      await mkdir(config.data.scratchParent, { recursive: true, mode: 0o700 });
      return config.data;
    } catch {
      return undefined;
    }
  }

  private async doStart(): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      this.log.log("warn", "workspace is not trusted: runtime not started (Restricted Mode)");
      this.setStatus("restricted", "Trust this workspace to enable Agent Studio.");
      return;
    }
    const gen = ++this.generation;
    this.setStatus("starting", undefined);
    const storage = this.context.globalStorageUri.fsPath;
    const dbPath = this.dbPath;
    try {
      ensureSessionDir(storage);
      const safety = await this.loadSafetyConfig();
      if (gen !== this.generation) return;
      // Single writer per workspace DB is enforced by the runtime itself (SQLite exclusive lock held for the
      // worker's lifetime; a second worker exits 75). No extension-side lock file (review R-01).
      const conn = await launchWorker({
        execPath: process.execPath,
        workerPath: vscode.Uri.joinPath(this.context.extensionUri, "dist", "worker.js").fsPath,
        dbPath,
        ...(safety ? { safety } : {}),
        peer: { name: "agent-studio-vscode", build: EXTENSION_BUILD },
        onStderrLine: (l) => this.log.worker(l),
        log: (level, m) => this.log.log(level, m),
      });
      if (gen !== this.generation) {
        await conn.stop();
        return;
      }
      this.connection = conn;
      this.safetyConfig = safety;
      this.log.write("runtime_ready", { pid: conn.pid, protocolVersion: conn.ack.version, peer: conn.ack.peer });
      void conn.exited.then((exit) => {
        if (this.connection !== conn) return; // expected stop/restart
        const msg = describeWorkerExit(exit);
        this.log.write("runtime_exit", { code: exit.code, signal: exit.signal, expected: false });
        this.connection = undefined;
        this.safetyConfig = undefined;
        this.controller?.dispose();
        this.controller = undefined;
        this.setStatus("failed", msg);
        this.reportFailure(msg);
      });
      const controller = new SessionController(conn.rpc, this.workspaceId, {
        log: (level, m) => this.log.log(level, m),
        onEvent: (e, source) => this.log.event(e, source),
      });
      controller.onDidChange(() => this.changed.fire());
      this.controller = controller;
      await controller.start();
      if (gen !== this.generation) return;
      this.setStatus("ready", undefined);
    } catch (e) {
      if (gen !== this.generation) return;
      const msg = e instanceof Error ? e.message : String(e);
      this.log.log("error", `runtime start failed: ${msg}`);
      const conn = this.connection;
      this.connection = undefined;
      this.safetyConfig = undefined;
      this.controller?.dispose();
      this.controller = undefined;
      if (conn) await conn.stop(500);
      this.setStatus("failed", msg);
      this.reportFailure(msg);
    }
  }

  private reportFailure(message: string): void {
    void vscode.window.showErrorMessage(`Agent Studio is disabled: ${message}`, "Restart Runtime", "Show Logs").then((choice) => {
      if (choice === "Restart Runtime") void vscode.commands.executeCommand("agentStudio.restartRuntime");
      else if (choice === "Show Logs") void vscode.commands.executeCommand("agentStudio.showLogs");
    });
  }
}
