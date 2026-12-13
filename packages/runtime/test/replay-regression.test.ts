import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Event,
  FRAME_HEADER_BYTES,
  MAX_FRAME_BYTES,
  Response,
  RuntimeNotifications,
  encodeFrame,
  type Session,
} from "@agent-studio/contracts";
import { FakeModel } from "../src/adapters/fake-model.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { DomainError } from "../src/domain/errors.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import type { ModelProvider } from "../src/ports/index.js";
import { ExitCode, createWorker } from "../src/worker/protocol-server.js";
import { FrameClient, fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let shutdown: (() => Promise<void>) | undefined;

beforeEach(() => (tmp = tempDir()));
afterEach(async () => {
  await shutdown?.();
  shutdown = undefined;
  tmp.cleanup();
});

async function start(model: ModelProvider = new FakeModel({ chunkSize: 4096 })) {
  const ids = seqIds();
  const clock = fixedClock();
  const uow = SqliteUnitOfWork.open(tmp.db, { ids, clock });
  const service = new RuntimeService({allowTestModels:true, uow, ids, clock, model });
  const input = new PassThrough();
  const output = new PassThrough();
  const worker = createWorker({ input, output, service });
  const client = new FrameClient(input, output);
  shutdown = async () => {
    worker.close(ExitCode.OK);
    await service.dispose();
    uow.close();
  };
  client.hello();
  await client.wait((m) => m["type"] === "hello_ack");
  return { client, service };
}

async function call(client: FrameClient, id: number, method: string, params: unknown): Promise<Response> {
  client.send({ type: "request", id, method, params });
  return Response.parse(await client.response(id));
}

async function result(client: FrameClient, id: number, method: string, params: unknown): Promise<unknown> {
  const response = await call(client, id, method, params);
  if ("error" in response) throw new Error(`${method}: ${response.error.code} ${response.error.message}`);
  return response.result;
}

async function create(client: FrameClient): Promise<Session> {
  return (await result(client, 1, "session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL" })) as Session;
}

function eventNotifications(client: FrameClient): Event[] {
  return client.messages.flatMap((message) => {
    const m = message as Record<string, unknown>;
    return m["type"] === "notification" ? [RuntimeNotifications["event.appended"].parse(m["params"]).event] : [];
  });
}

function bodyBytes(message: unknown): number {
  return encodeFrame(message, Number.MAX_SAFE_INTEGER).byteLength - FRAME_HEADER_BYTES;
}

function notification(event: Event) {
  return { type: "notification", method: "event.appended", params: { event } };
}

function boundaryText(extraBytes = 0): string {
  const uuid = "00000000-0000-4000-8000-000000000001";
  const text = "\0".repeat(10_000) + '"\\é界😀';
  const sample: Event = {
    id: uuid,
    sessionId: uuid,
    seq: 2,
    traceId: uuid,
    timestamp: "2026-12-08T12:00:00.000Z",
    payload: { kind: "chat.user_message", text, runId: uuid },
  };
  return text + "x".repeat(MAX_FRAME_BYTES + extraBytes - bodyBytes(notification(sample)));
}

describe("framed event replay", () => {
  it("replays escaping and multibyte text at the exact notification limit after restart", async () => {
    const text = boundaryText();
    const first = await start();
    const session = await create(first.client);
    const { runId } = (await result(first.client, 2, "chat.send", { sessionId: session.id, text })) as { runId: string };
    await first.service.settled(runId);
    const streamed = eventNotifications(first.client);
    expect(streamed.at(-1)?.payload.kind).toBe("model.stream_finished");
    expect(streamed[1]?.payload).toEqual({ kind: "chat.user_message", runId, text });
    expect(streamed.map((e) => e.seq)).toEqual(streamed.map((_, i) => i + 1));
    expect(bodyBytes(notification(streamed[1]!))).toBe(MAX_FRAME_BYTES);

    await shutdown?.();
    const second = await start();
    const replayed: Event[] = [];
    let afterSeq = 1;
    for (let pageIndex = 0; pageIndex < streamed.length; pageIndex++) {
      const id = Number.MAX_SAFE_INTEGER - streamed.length + pageIndex;
      const page = Event.array().parse(await result(second.client, id, "events.replay", { sessionId: session.id, afterSeq, limit: 1000 }));
      if (replayed.length === 0) expect(page).toEqual([streamed[1]]);
      if (page.length === 0) break;
      replayed.push(...page);
      afterSeq = replayed.at(-1)!.seq;
      expect(bodyBytes({ type: "response", id, result: page })).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    }
    expect(replayed).toEqual(streamed.slice(1));
    expect(await result(second.client, Number.MAX_SAFE_INTEGER, "events.replay", { sessionId: session.id, afterSeq, limit: 1000 })).toEqual([]);
  });

  it("rejects a framed request whose notification would exceed the cap by one byte", async () => {
    const { client, service } = await start();
    const session = await create(client);
    const text = boundaryText(1);
    expect(bodyBytes({ type: "request", id: 2, method: "chat.send", params: { sessionId: session.id, text } })).toBeLessThan(MAX_FRAME_BYTES);
    expect(await call(client, 2, "chat.send", { sessionId: session.id, text })).toMatchObject({ error: { code: "INVALID_MESSAGE" } });
    expect(service.activeRunCount).toBe(0);
    expect(await result(client, 3, "session.get", { sessionId: session.id })).toEqual(session);
    expect(await result(client, 4, "events.replay", { sessionId: session.id, afterSeq: 1, limit: 1000 })).toEqual([]);
    expect(eventNotifications(client).map((e) => e.seq)).toEqual([1]);
    await result(client, 5, "session.setMode", { sessionId: session.id, mode: "CODE", expectedPolicyVersion: 0 });
    expect(eventNotifications(client).map((e) => e.seq)).toEqual([1, 2]);
  });

  it("records a terminal event when a provider diagnostic exceeds the frame cap", async () => {
    const { client, service } = await start({
      providerId: "fake",
      modelId: "fake",
      stream() {
        throw new DomainError("PROVIDER_UNAVAILABLE", "\0".repeat(11_000));
      },
    });
    const session = await create(client);
    const { runId } = (await result(client, 2, "chat.send", { sessionId: session.id, text: "hello" })) as { runId: string };
    await service.settled(runId);
    expect(await result(client, 3, "session.get", { sessionId: session.id })).toMatchObject({ status: "active" });
    const streamed = eventNotifications(client);
    expect(streamed.at(-1)?.payload).toMatchObject({ kind: "model.stream_failed", runId, code: "PROVIDER_UNAVAILABLE" });
    expect(await result(client, 4, "events.replay", { sessionId: session.id, afterSeq: 0, limit: 1000 })).toEqual(streamed);
    expect(streamed.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });
});
