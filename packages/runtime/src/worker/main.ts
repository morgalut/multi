import { HarnessService } from "../models/harnesses/service.js";
/**
 * Runtime worker entry point.
 *
 * Invocation contract (relied on by the extension launcher):
 *   node worker.js --db <absolute sqlite path>
 * - Protocol ONLY on fd 3 (inherited socketpair/pipe), length-prefixed JSON frames (ADR 0003).
 * - The worker is the handshake RESPONDER: the extension sends `hello` first.
 * - stdout/stderr carry logs only (JSON lines on stderr) and are never protocol.
 * - Exit codes: see ExitCode in ./protocol-server.ts (64 = bad invocation / fd 3 missing).
 *
 * Static imports only (bundleable by esbuild; no dynamic requires).
 */
import { fstatSync } from "node:fs";
import { NativeSafetyConfig } from "@agent-studio/contracts";
import { SafetyService } from "../workflow/safety-service.js";
import { ReviewService } from "../review/review-service.js";
import { CodeService } from "../workflow/code-service.js";
import { ReviewerService } from "../review/reviewer-service.js";
import { ContextService } from "../context/service.js";
import { ScopedReadCache } from "../context/read-cache.js";
import { OrchestratorService } from "../workflow/orchestration/service.js";
import { McpHost } from "../mcp/host.js";
import { Socket } from "node:net";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { FakeBroker } from "../adapters/fake-broker.js";
import { randomIds, systemClock } from "../adapters/system.js";
import { RuntimeService, type LogFn } from "../application/runtime-service.js";
import { isDomainError } from "../domain/errors.js";
import type { RuntimeToolGateway } from "../mcp/ports.js";
import { defaultAdapters } from "../models/adapters/index.js";
import { remoteAdapters } from "../models/adapters/remote.js";
import { CredentialVault } from "../models/credentials.js";
import { ModelGateway } from "../models/gateway.js";
import { AdapterRegistry } from "../models/registry.js";
import { SqliteUnitOfWork } from "../persistence/sqlite.js";
import { ExitCode, createWorker } from "./protocol-server.js";

export const RUNTIME_BUILD = "0.1.0";
const PROTOCOL_FD = 3;

const log: LogFn = (level, message) => {
  process.stderr.write(`${JSON.stringify({ ts: new Date().toISOString(), level, component: "runtime-worker", message })}\n`);
};

function exitNow(code: number): never {
  process.exit(code);
}

function parseInvocation(argv: string[]): { db: string; safety?: NativeSafetyConfig; allowTestModels:boolean } {
  let safety: NativeSafetyConfig | undefined;
  let db: string | undefined;
  let allowTestModels=false;
  try {
    const { values } = parseArgs({ args: argv, options: { db: { type: "string" }, "safety-config": { type: "string" }, "test-models": {type:"boolean"} }, strict: true, allowPositionals: false });
    db = values.db;allowTestModels=values["test-models"]===true;
    if (values["safety-config"] !== undefined) safety = NativeSafetyConfig.parse(JSON.parse(values["safety-config"]));
  } catch (e) {
    log("error", `invalid arguments: ${e instanceof Error ? e.message : String(e)}`);
    exitNow(ExitCode.USAGE);
  }
  if (!db || !isAbsolute(db)) {
    log("error", "usage: worker.js --db <absolute sqlite path>");
    exitNow(ExitCode.USAGE);
  }
  return { db, allowTestModels, ...(safety ? { safety } : {}) };
}

function assertProtocolFd(): void {
  try {
    const st = fstatSync(PROTOCOL_FD);
    if (!st.isSocket() && !st.isFIFO()) throw new Error("fd 3 is not a socket or pipe");
  } catch (e) {
    log("error", `protocol fd 3 unavailable: ${e instanceof Error ? e.message : String(e)}`);
    exitNow(ExitCode.USAGE);
  }
}

async function main(): Promise<void> {
  const { db, safety: safetyConfig, allowTestModels } = parseInvocation(process.argv.slice(2));
  assertProtocolFd();

  let uow: SqliteUnitOfWork;
  try {
    uow = SqliteUnitOfWork.open(db, { clock: systemClock, ids: randomIds });
  } catch (e) {
    const code = !isDomainError(e)
      ? ExitCode.INTERNAL
      : e.code === "PERSISTENCE_UNAVAILABLE"
        ? ExitCode.PERSISTENCE_UNAVAILABLE
        : e.code === "CONFLICT"
          ? ExitCode.DB_IN_USE
          : ExitCode.INTERNAL;
    log("error", `persistence unavailable: ${e instanceof Error ? e.message : String(e)}`);
    exitNow(code);
  }
  log("info", `database ready: sqlite ${uow.info.sqliteVersion}, schema v${uow.info.schemaVersion}, journal ${uow.info.journalMode}`);

  // Credentials live only in this process's memory (ADR 0012); the fake streams 8 chars / 30 ms as before.
  const gateway = new ModelGateway({
    registry: new AdapterRegistry([...defaultAdapters({ delayMs: 30 }), ...remoteAdapters]),
    vault: new CredentialVault(),
    onInternalError: (m) => log("error", m),
  });
  const tools: RuntimeToolGateway = {
    // The callbacks run only after synchronous service/host construction has completed.
    definitions: session => mcp.definitions(session),
    call: (...args) => mcp.call(...args),
  };
  const service = new RuntimeService({ allowTestModels, uow, clock: systemClock, ids: randomIds, gateway, log, tools });
  const recovered = service.recover();
  if (recovered > 0) log("warn", `closed ${recovered} run(s) interrupted by a previous crash`);
  const caps = await new FakeBroker().capabilities();
  log("info", `native broker: fake=${caps.fake} strictExecution=${caps.strictExecution}`);

  const socket = new Socket({ fd: PROTOCOL_FD, readable: true, writable: true });
  const safety = new SafetyService(service, safetyConfig);
  const mcp = new McpHost({ uow, ids: randomIds, clock: systemClock, safety,
    getSession: id => service.getSession(id), emit: (id, event) => service.recordEvent(id, event) });
  const review = new ReviewService({ service, safety, uow, ids: randomIds });
  const reads = new ScopedReadCache();
  const harness = new HarnessService(service);
  const context = new ContextService({ service, review, uow, reads, ids: randomIds, clock: systemClock });
  const workflow = new CodeService({ service, review, uow, reads, ids: randomIds, clock: systemClock });
  const reviewer = new ReviewerService({ service, review, workflow, uow, ids: randomIds, clock: systemClock });
  const orchestrator = new OrchestratorService({ service, review, uow, reads, ids: randomIds, clock: systemClock });
  orchestrator.recover();
  reviewer.recover();
  const interrupted = workflow.recover();
  if (interrupted) log("warn", `marked ${interrupted} workflow task(s) interrupted; no operation replayed`);
  const handle = createWorker({ input: socket, output: socket, service, safety, mcp, review, workflow, reviewer, orchestrator, context, harness, peer: { name: "agent-studio-runtime", build: RUNTIME_BUILD }, log });

  const onSignal = () => handle.close(ExitCode.OK);
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);

  const code = await handle.exited;
  await service.dispose();
  uow.close();
  // Let queued frames (e.g. hello_reject) flush, bounded.
  await new Promise<void>((resolve) => {
    if (socket.writableFinished || socket.destroyed) return resolve();
    const t = setTimeout(resolve, 1000);
    socket.once("finish", () => {
      clearTimeout(t);
      resolve();
    });
  });
  socket.destroy();
  log("info", `exiting with code ${code}`);
  exitNow(code);
}

process.on("uncaughtException", (e) => {
  log("error", `uncaught: ${e.stack ?? e.message}`);
  exitNow(ExitCode.INTERNAL);
});
process.on("unhandledRejection", (e) => {
  log("error", `unhandled rejection: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  exitNow(ExitCode.INTERNAL);
});

void main();
