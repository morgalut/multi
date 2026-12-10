/* global console, TextEncoder, setImmediate */
// Snapshot compatibility probe, not a passing conformance test. Leaves source/history untouched.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { RuntimeService, SqliteUnitOfWork, FakeModel, randomIds, systemClock, createWorker } from "../../packages/runtime/src/index.ts";
import { encodeFrame, FrameDecoder } from "../../packages/contracts/src/index.ts";

const path = join(mkdtempSync(join(tmpdir(), "agent-studio-legacy-")), "legacy.db");
const uow = SqliteUnitOfWork.open(path, { ids: randomIds, clock: systemClock });
const service = new RuntimeService({ uow, ids: randomIds, clock: systemClock, model: new FakeModel() });
const session = await service.handle("session.create", { workspaceId: "legacy", mode: "PLAN", policy: "MANUAL" });
const text = "\0".repeat(10_880);
// Reproduce the old writer, which appended this valid schema without the new frame-size guard.
uow.write((tx) => tx.events.append(session.id, { kind: "chat.user_message", runId: randomIds.uuid(), text }, { traceId: randomIds.uuid() }));
const request = { type: "request", id: 2, method: "chat.send", params: { sessionId: session.id, text } };
const input = new PassThrough();
const output = new PassThrough();
const decoder = new FrameDecoder();
const messages = [];
output.on("data", (chunk) => messages.push(...decoder.push(chunk)));
const worker = createWorker({ input, output, service });
input.write(encodeFrame({ type: "hello", protocol: "agentstudio.rpc", versions: [1], peer: { name: "legacy-probe", build: "test" } }));
input.write(encodeFrame({ type: "request", id: 1, method: "events.replay", params: { sessionId: session.id, afterSeq: 1, limit: 1000 } }));
await new Promise((resolve) => setImmediate(resolve));
const response = messages.find((m) => m.type === "response");
console.log(JSON.stringify({
  acceptedLegacyRequestBodyBytes: new TextEncoder().encode(JSON.stringify(request)).length,
  replayError: response?.error,
  storedEventCount: uow.read((tx) => tx.events.replay(session.id, 0, 1000)).length,
}));
worker.close(0);
await service.dispose();
uow.close();
