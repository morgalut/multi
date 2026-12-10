import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Event, HelloAck, MAX_FRAME_BYTES, Response, RuntimeNotifications, type Session } from "@agent-studio/contracts";
import { FakeModel } from "../src/adapters/fake-model.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { ExitCode, createWorker, type WorkerHandle } from "../src/worker/protocol-server.js";
import { FrameClient, fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let uow: SqliteUnitOfWork;
let service: RuntimeService;

beforeEach(() => {
  tmp = tempDir();
  const ids = seqIds(7);
  uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  service = new RuntimeService({ uow, clock: fixedClock(), ids, model: new FakeModel({ chunkSize: 5 }) });
});
afterEach(async () => {
  await service.dispose();
  uow.close();
  tmp.cleanup();
});

function start(handshakeTimeoutMs = 5000): { client: FrameClient; worker: WorkerHandle } {
  const toWorker = new PassThrough();
  const fromWorker = new PassThrough();
  const worker = createWorker({ input: toWorker, output: fromWorker, service, handshakeTimeoutMs });
  return { client: new FrameClient(toWorker, fromWorker), worker };
}

async function ready(): Promise<{ client: FrameClient; worker: WorkerHandle }> {
  const w = start();
  w.client.hello([1]);
  const ack = await w.client.wait((m) => m["type"] === "hello_ack");
  expect(HelloAck.parse(ack).version).toBe(1);
  return w;
}

describe("handshake", () => {
  it("acks the highest common version", async () => {
    const { client, worker } = start();
    client.hello([7, 1, 3]);
    const ack = HelloAck.parse(await client.wait((m) => m["type"] === "hello_ack"));
    expect(ack).toMatchObject({ protocol: "agentstudio.rpc", version: 1 });
    worker.close(0);
  });

  it("rejects an incompatible version with hello_reject and exit 3", async () => {
    const { client, worker } = start();
    client.hello([7, 8]);
    const rej = await client.wait((m) => m["type"] === "hello_reject");
    expect(rej["protocol"]).toBe("agentstudio.rpc");
    expect(await worker.exited).toBe(ExitCode.VERSION_MISMATCH);
  });

  it("does not expose safety methods after a v1 handshake", async () => {
    const { client, worker } = await ready();
    client.send({ type: "request", id: 1, method: "safety.prepare", params: { sessionId: "00000000-0000-4000-8000-000000000001" } });
    expect((await client.wait((m) => m["type"] === "response")) as Record<string, unknown>).toMatchObject({ type: "response", id: 1, error: { code: "VERSION_MISMATCH" } });
    worker.close(0);
  });

  it("rejects a request before hello (exit 2) and never executes it", async () => {
    const { client, worker } = start();
    client.send({ type: "request", id: 1, method: "session.create", params: { workspaceId: "w", mode: "PLAN", policy: "MANUAL" } });
    await client.wait((m) => m["type"] === "hello_reject");
    expect(await worker.exited).toBe(ExitCode.HANDSHAKE_PROTOCOL_ERROR);
    expect(client.messages.some((m) => (m as Record<string, unknown>)["type"] === "response")).toBe(false);
    expect(service.listSessions("w")).toEqual([]);
  });

  it("rejects an invalid hello (wrong protocol) with exit 2", async () => {
    const { client, worker } = start();
    client.send({ type: "hello", protocol: "other", versions: [1], peer: { name: "x", build: "y" } });
    expect(await worker.exited).toBe(ExitCode.HANDSHAKE_PROTOCOL_ERROR);
  });

  it("times out without hello (exit 4)", async () => {
    const { worker } = start(50);
    expect(await worker.exited).toBe(ExitCode.HANDSHAKE_TIMEOUT);
  });
});

describe("malformed IPC", () => {
  it("invalid JSON frame closes the transport (exit 6) without a response", async () => {
    const { client, worker } = await ready();
    const body = new TextEncoder().encode("{not json");
    const frame = new Uint8Array(4 + body.length);
    new DataView(frame.buffer).setUint32(0, body.length, false);
    frame.set(body, 4);
    client.raw(frame);
    expect(await worker.exited).toBe(ExitCode.FRAMING_ERROR);
    expect(client.messages.filter((m) => (m as Record<string, unknown>)["type"] === "response")).toEqual([]);
  });

  it("oversize header is rejected before the body is sent (exit 6)", async () => {
    const { client, worker } = await ready();
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES + 1, false);
    client.raw(header); // no body bytes at all
    expect(await worker.exited).toBe(ExitCode.FRAMING_ERROR);
  });

  it("oversize header before handshake is also rejected (exit 6)", async () => {
    const { client, worker } = start();
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, 0xffffffff, false);
    client.raw(header);
    expect(await worker.exited).toBe(ExitCode.FRAMING_ERROR);
  });

  it("notification with an id is invalid -> close (exit 5)", async () => {
    const { client, worker } = await ready();
    client.send({ type: "notification", id: 3, method: "event.appended", params: {} });
    expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
  });

  it("hello after handshake, unsolicited response and inbound notifications are invalid (exit 5)", async () => {
    for (const msg of [
      { type: "hello", protocol: "agentstudio.rpc", versions: [1], peer: { name: "x", build: "y" } },
      { type: "response", id: 1, result: null },
      { type: "notification", method: "event.appended", params: {} },
      { type: "request", id: 0, method: "session.get", params: {} },
    ]) {
      const { client, worker } = await ready();
      client.send(msg);
      expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
    }
  });

  it("unknown method -> exactly one error response; the connection stays open", async () => {
    const { client, worker } = await ready();
    client.send({ type: "request", id: 5, method: "shell.exec", params: { cmd: "rm -rf /" } });
    const res = Response.parse(await client.response(5));
    expect("error" in res && res.error.code).toBe("INVALID_MESSAGE");
    client.send({ type: "request", id: 6, method: "session.create", params: { workspaceId: "w", mode: "PLAN", policy: "MANUAL" } });
    const ok = Response.parse(await client.response(6));
    expect("result" in ok).toBe(true);
    expect(client.messages.filter((m) => (m as Record<string, unknown>)["id"] === 5)).toHaveLength(1);
    worker.close(0);
    expect(await worker.exited).toBe(0);
  });

  it("invalid params -> INVALID_MESSAGE error response", async () => {
    const { client, worker } = await ready();
    client.send({ type: "request", id: 9, method: "session.get", params: { sessionId: "not-a-uuid" } });
    const res = Response.parse(await client.response(9));
    expect("error" in res && res.error.code).toBe("INVALID_MESSAGE");
    worker.close(0);
  });
});

describe("session over the protocol", () => {
  it("reconciles a lost creation response by reading committed state after reopening the database", async () => {
    const first = await ready();
    first.client.send({ type: "request", id: 1, method: "session.create", params: { workspaceId: "w", mode: "PLAN", policy: "MANUAL" } });
    first.worker.close(ExitCode.INTERNAL);
    expect(await first.worker.exited).toBe(ExitCode.INTERNAL);
    expect(first.client.messages.filter((message) => Response.safeParse(message).success)).toEqual([]);
    await service.dispose();
    uow.close();

    const ids = seqIds(7);
    uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
    service = new RuntimeService({ uow, clock: fixedClock(), ids, model: new FakeModel({ chunkSize: 5 }) });
    const second = await ready();
    second.client.send({ type: "request", id: 1, method: "session.list", params: { workspaceId: "w" } });
    const response = Response.parse(await second.client.response(1));
    second.worker.close(ExitCode.OK);

    const expected = service.listSessions("w");
    expect(expected).toHaveLength(1);
    expect(response).toHaveProperty("result", expected);
    expect(uow.read(({ events }) => events.replay(expected[0]!.id, 0, 10)).map((event) => event.payload.kind)).toEqual(["session.created"]);
  });

  it("session.create, chat.send -> event.appended notifications (after commit) and one response per request", async () => {
    const { client, worker } = await ready();
    client.send({ type: "request", id: 1, method: "session.create", params: { workspaceId: "w", mode: "CODE", policy: "MANUAL" } });
    const created = Response.parse(await client.response(1));
    const session = ("result" in created ? created.result : undefined) as Session;
    client.send({ type: "request", id: 2, method: "chat.send", params: { sessionId: session.id, text: "stream please" } });
    const sent = Response.parse(await client.response(2));
    const runId = ("result" in sent ? (sent.result as { runId: string }).runId : "") as string;
    await client.wait(
      (m) =>
        m["type"] === "notification" &&
        ((m["params"] as { event: Event }).event.payload.kind === "model.stream_finished"),
    );
    const notes = client.messages
      .filter((m) => (m as Record<string, unknown>)["type"] === "notification")
      .map((m) => RuntimeNotifications["event.appended"].parse((m as { params: unknown }).params).event);
    expect(notes.map((e) => e.seq)).toEqual(notes.map((_, i) => i + 1));
    expect(notes.map((e) => e.payload.kind)).toEqual(
      expect.arrayContaining(["session.created", "chat.user_message", "model.stream_started", "model.text_delta", "model.stream_finished"]),
    );
    expect(notes.every((e) => e.payload.kind === "session.created" || ("runId" in e.payload && e.payload.runId === runId))).toBe(true);
    // replay returns exactly the committed events (no duplicates)
    client.send({ type: "request", id: 3, method: "events.replay", params: { sessionId: session.id, afterSeq: 0, limit: 1000 } });
    const replay = Response.parse(await client.response(3));
    expect("result" in replay ? replay.result : null).toEqual(notes);
    for (const id of [1, 2, 3]) {
      expect(client.messages.filter((m) => (m as Record<string, unknown>)["type"] === "response" && (m as Record<string, unknown>)["id"] === id)).toHaveLength(1);
    }
    worker.close(0);
  });

  it("peer closing the transport after handshake exits 0", async () => {
    const toWorker = new PassThrough();
    const fromWorker = new PassThrough();
    const worker = createWorker({ input: toWorker, output: fromWorker, service });
    const client = new FrameClient(toWorker, fromWorker);
    client.hello();
    await client.wait((m) => m["type"] === "hello_ack");
    toWorker.end();
    expect(await worker.exited).toBe(ExitCode.OK);
  });
});
