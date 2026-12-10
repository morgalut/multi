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
import { Socket } from "node:net";
import { isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { FakeModel } from "../adapters/fake-model.js";
import { FakeBroker } from "../adapters/fake-broker.js";
import { randomIds, systemClock } from "../adapters/system.js";
import { RuntimeService, type LogFn } from "../application/runtime-service.js";
import { isDomainError } from "../domain/errors.js";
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

function parseInvocation(argv: string[]): { db: string; safety?: NativeSafetyConfig } {
  let safety: NativeSafetyConfig | undefined;
  let db: string | undefined;
  try {
    const { values } = parseArgs({ args: argv, options: { db: { type: "string" }, "safety-config": { type: "string" } }, strict: true, allowPositionals: false });
    db = values.db;
    if (values["safety-config"] !== undefined) safety = NativeSafetyConfig.parse(JSON.parse(values["safety-config"]));
  } catch (e) {
    log("error", `invalid arguments: ${e instanceof Error ? e.message : String(e)}`);
    exitNow(ExitCode.USAGE);
  }
  if (!db || !isAbsolute(db)) {
    log("error", "usage: worker.js --db <absolute sqlite path>");
    exitNow(ExitCode.USAGE);
  }
  return { db, ...(safety ? { safety } : {}) };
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
  const { db, safety: safetyConfig } = parseInvocation(process.argv.slice(2));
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

  const service = new RuntimeService({ uow, clock: systemClock, ids: randomIds, model: new FakeModel({ delayMs: 30 }), log });
  const recovered = service.recover();
  if (recovered > 0) log("warn", `closed ${recovered} run(s) interrupted by a previous crash`);
  const caps = await new FakeBroker().capabilities();
  log("info", `native broker: fake=${caps.fake} strictExecution=${caps.strictExecution}`);

  const socket = new Socket({ fd: PROTOCOL_FD, readable: true, writable: true });
  const safety = new SafetyService(service, safetyConfig);
  const handle = createWorker({ input: socket, output: socket, service, safety, peer: { name: "agent-studio-runtime", build: RUNTIME_BUILD }, log });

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
