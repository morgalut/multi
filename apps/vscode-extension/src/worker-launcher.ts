/**
 * Starts the bundled runtime worker (the ONLY process this extension spawns; ADR 0003) and performs the
 * initiator handshake on fd 3. No shell, no host environment forwarding, no inherited execArgv.
 * No vscode import so it can be exercised against the real Electron binary outside the extension host.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { isAbsolute } from "node:path";
import { offeredVersions, performHandshake, HandshakeError } from "./handshake.js";
import { RpcClient } from "./rpc-client.js";
import { FrameTransport } from "./transport.js";
import type { HelloAck, NativeSafetyConfig } from "@agent-studio/contracts";

/** Worker exit codes (contract with packages/runtime/src/worker/protocol-server.ts ExitCode). */
export const WORKER_EXIT_MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  0: "The runtime stopped normally.",
  2: "The runtime rejected the connection: protocol error during the handshake.",
  3: "The runtime and the extension share no protocol version (version mismatch). Reinstall the extension.",
  4: "The runtime gave up waiting for the handshake (timeout).",
  5: "The runtime closed the connection after receiving an invalid message.",
  6: "The runtime closed the connection after a framing error (oversize or malformed frame).",
  64: "The runtime was started incorrectly (missing protocol pipe or invalid database path).",
  69: "The session database is unavailable (PERSISTENCE_UNAVAILABLE). Check disk space and permissions of the extension storage folder.",
  70: "The runtime hit an internal error.",
  76: "The runtime stopped to bound queued message memory. Saved events remain available. Restart the runtime and inspect the session before retrying an operation.",
  75: "This workspace's Agent Studio session is already open in another VS Code window. Close Agent Studio there (or that window), then run \"Agent Studio: Restart Runtime\".",
});

export interface WorkerExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export function describeWorkerExit(exit: WorkerExit): string {
  if (exit.code !== null) return WORKER_EXIT_MESSAGES[exit.code] ?? `The runtime exited with unexpected code ${exit.code}.`;
  return `The runtime was terminated by signal ${exit.signal ?? "unknown"}.`;
}

export class WorkerStartError extends Error {
  constructor(
    message: string,
    public readonly exit: WorkerExit | null,
  ) {
    super(message);
    this.name = "WorkerStartError";
  }
}

export interface LaunchOptions {
  /** Set exclusively by ExtensionMode.Test or an explicit integration fixture. */
  readonly allowTestModels?: boolean;
  /** Executable that runs the worker; in the extension host this is process.execPath (VS Code's Electron). */
  readonly execPath: string;
  /** Absolute path of the bundled dist/worker.js. */
  readonly workerPath: string;
  /** Absolute path of the per-workspace SQLite database. */
  readonly dbPath: string;
  readonly peer: { readonly name: string; readonly build: string };
  /** Trusted extension-host configuration, assembled from workspace trust and packaged artifacts. */
  readonly safety?: NativeSafetyConfig;
  readonly onStderrLine?: (line: string) => void;
  readonly handshakeTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

export interface WorkerConnection {
  readonly rpc: RpcClient;
  readonly ack: HelloAck;
  readonly pid: number | undefined;
  /** Resolves when the worker process has exited. */
  readonly exited: Promise<WorkerExit>;
  /** Closes the protocol pipe (worker exits 0), then SIGKILLs after `graceMs`. */
  stop(graceMs?: number): Promise<WorkerExit>;
}

/** Explicit minimal environment: the extension host environment (which may hold secrets) is NOT forwarded. */
export function workerEnv(): NodeJS.ProcessEnv {
  return { ELECTRON_RUN_AS_NODE: "1" };
}

function lineSplitter(onLine: (line: string) => void): (chunk: Buffer) => void {
  let buf = "";
  return (chunk) => {
    buf += chunk.toString("utf8");
    if (buf.length > 64 * 1024) {
      onLine(buf.slice(0, 64 * 1024));
      buf = "";
    }
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.length > 0) onLine(line);
    }
  };
}

export async function launchWorker(opts: LaunchOptions): Promise<WorkerConnection> {
  if (!isAbsolute(opts.workerPath) || !isAbsolute(opts.dbPath)) throw new WorkerStartError("worker and database paths must be absolute", null);
  const argv = [opts.workerPath, "--db", opts.dbPath];
  if(opts.allowTestModels)argv.push("--test-models");
  if (opts.safety) argv.push("--safety-config", JSON.stringify(opts.safety));
  const child: ChildProcess = spawn(opts.execPath, argv, {
    env: workerEnv(),
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
  });
  const exited = new Promise<WorkerExit>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  const onLine = opts.onStderrLine ?? (() => {});
  child.stderr?.on("data", lineSplitter(onLine));
  child.stdout?.on("data", lineSplitter((l) => onLine(`[stdout] ${l}`)));
  let spawnError: Error | undefined;
  child.once("error", (e) => {
    spawnError = e;
    opts.log?.("error", `worker spawn failed: ${e.message}`);
  });

  const pipe = child.stdio[3] as (Readable & Writable) | null | undefined;
  if (!pipe) {
    child.kill("SIGKILL");
    throw new WorkerStartError("could not open the protocol pipe (fd 3)", null);
  }
  const transport = new FrameTransport(pipe, pipe);

  let ack: HelloAck;
  try {
    ack = await performHandshake(transport, {
      peer: opts.peer,
      versions: offeredVersions(opts.safety !== undefined),
      ...(opts.handshakeTimeoutMs !== undefined ? { timeoutMs: opts.handshakeTimeoutMs } : {}),
    });
  } catch (e) {
    // Fail closed: kill the worker and report the most specific reason (its exit code if it exited).
    const exit = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 1000))]);
    if (exit === null) child.kill("SIGKILL");
    const reason = spawnError
      ? `could not start the runtime: ${spawnError.message}`
      : exit
        ? `${describeWorkerExit(exit)} (${e instanceof HandshakeError ? e.message : String(e)})`
        : e instanceof Error
          ? e.message
          : String(e);
    throw new WorkerStartError(reason, exit);
  }

  const rpc = new RpcClient(transport, {
    protocolVersion: ack.version,
    ...(opts.requestTimeoutMs !== undefined ? { timeoutMs: opts.requestTimeoutMs } : {}),
    ...(opts.log ? { log: opts.log } : {}),
  });

  // If the worker dies, close the transport so pending requests reject.
  void exited.then((exit) => transport.close({ kind: "remote", message: describeWorkerExit(exit) }));

  return {
    rpc,
    ack,
    pid: child.pid,
    exited,
    async stop(graceMs = 2000) {
      rpc.close("extension stopping the runtime");
      const t = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, graceMs);
      const exit = await exited;
      clearTimeout(t);
      return exit;
    },
  };
}
