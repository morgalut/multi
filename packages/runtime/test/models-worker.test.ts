import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelloAck, ModelConnection, Response, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { BUILTIN_FAKE_CONNECTION_ID } from "../src/models/adapters/fake.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { createWorker, WORKER_PROTOCOL_VERSIONS, type WorkerHandle } from "../src/worker/protocol-server.js";
import { FrameClient, fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let uow: SqliteUnitOfWork;
let service: RuntimeService;
let logs: string[];
const handles: WorkerHandle[] = [];
const SENTINEL = "sk-SENTINEL-worker-log-0a1b2c3d4e5f";

beforeEach(() => {
  tmp = tempDir();
  logs = [];
  const ids = seqIds(42);
  uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  service = new RuntimeService({allowTestModels:true, uow, clock: fixedClock(), ids, log: (l, m) => logs.push(`${l} ${m}`) });
});
afterEach(async () => {
  for (const h of handles.splice(0)) h.close(0);
  await service.dispose();
  uow.close();
  tmp.cleanup();
});

const safetyCalls: string[] = [];
const safetyStub = {
  handle: async (method: string) => {
    safetyCalls.push(method);
    return { stub: true };
  },
  dispose: () => {},
};

async function connect(versions: number[]) {
  const toWorker = new PassThrough();
  const fromWorker = new PassThrough();
  const worker = createWorker({ input: toWorker, output: fromWorker, service, safety: safetyStub, log: (l, m) => logs.push(`${l} ${m}`) });
  handles.push(worker);
  const client = new FrameClient(toWorker, fromWorker);
  client.hello(versions);
  const ack = HelloAck.parse(await client.wait((m) => m["type"] === "hello_ack"));
  let id = 0;
  const call = async (method: string, params: unknown) => {
    client.send({ type: "request", id: ++id, method, params });
    return Response.parse(await client.response(id));
  };
  return { version: ack.version, call, client };
}

describe("protocol v3 compatibility", () => {
  it("prefers v3 when offered and preserves v2/v1 compatibility", async () => {
    expect(WORKER_PROTOCOL_VERSIONS.filter(v => v <= 3)).toEqual([3, 2, 1]);
    expect((await connect([1, 2, 3])).version).toBe(3);
    expect((await connect([2, 1])).version).toBe(2);
    expect((await connect([1])).version).toBe(1);
  });

  it("v3 exposes model methods, including the built-in fake connection", async () => {
    const { call } = await connect([3]);
    const res = await call("models.connections.list", {});
    expect("result" in res && (res.result as ModelConnection[]).map((c) => c.id)).toEqual([BUILTIN_FAKE_CONNECTION_ID]);
    const models = await call("models.list", {});
    expect("result" in models && (models.result as Array<{ modelId: string }>).map((m) => m.modelId)).toContain("fake-echo-1");
  });

  it.each([[1], [2]])("a v%s client never reaches model methods", async (v) => {
    const { call, version } = await connect([v]);
    expect(version).toBe(v);
    for (const m of ["models.list", "models.connections.list", "models.credentials.provide", "session.setModel"]) {
      const res = await call(m, m === "models.credentials.provide" ? { connectionId: BUILTIN_FAKE_CONNECTION_ID, secret: SENTINEL } : {});
      expect(res).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
    }
    expect(logs.join("\n")).not.toContain(SENTINEL);
  });

  it("safety methods are accepted for v2 and v3, refused for v1", async () => {
    safetyCalls.length = 0;
    const sid = "00000000-0000-4000-8000-000000000001";
    expect(await (await connect([3])).call("safety.poll", { sessionId: sid })).toMatchObject({ result: { stub: true } });
    expect(await (await connect([2])).call("safety.poll", { sessionId: sid })).toMatchObject({ result: { stub: true } });
    expect(await (await connect([1])).call("safety.poll", { sessionId: sid })).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
    expect(safetyCalls).toEqual(["safety.poll", "safety.poll"]);
  });

  it("models.credentials.provide is never logged or echoed, valid or not", async () => {
    const { call } = await connect([3]);
    const ok = await call("models.credentials.provide", { connectionId: BUILTIN_FAKE_CONNECTION_ID, secret: SENTINEL });
    expect(ok).toMatchObject({ result: { accepted: true } });
    const bad = [
      { connectionId: BUILTIN_FAKE_CONNECTION_ID, secret: SENTINEL.repeat(300) },
      { connectionId: BUILTIN_FAKE_CONNECTION_ID, secret: `${SENTINEL}\n` },
      { connectionId: "not-a-uuid", secret: SENTINEL },
      { connectionId: BUILTIN_FAKE_CONNECTION_ID, secret: SENTINEL, extra: SENTINEL },
    ];
    for (const params of bad) {
      const res = await call("models.credentials.provide", params);
      expect(res).toMatchObject({ error: { code: "INVALID_MESSAGE" } });
      expect(JSON.stringify(res)).not.toContain(SENTINEL);
    }
    expect(logs.join("\n")).not.toContain(SENTINEL);
  });

  it("setModel + chat over v3 emits the Stage 03 events", async () => {
    const { call, client } = await connect([3]);
    const created = await call("session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL" });
    const session = ("result" in created ? created.result : null) as Session;
    expect(await call("session.setModel", { sessionId: session.id, model: { connectionId: BUILTIN_FAKE_CONNECTION_ID, modelId: "fake-echo-1" }, fallback: null })).toHaveProperty("result");
    await call("chat.send", { sessionId: session.id, text: "hi" });
    await client.wait((m) => m["type"] === "notification" && JSON.stringify(m).includes("model.stream_finished"));
    const kinds = client.messages.filter((m) => (m as Record<string, unknown>)["type"] === "notification").map((m) => (m as { params: { event: { payload: { kind: string } } } }).params.event.payload.kind);
    expect(kinds).toEqual(expect.arrayContaining(["session.model_changed", "model.run_bound", "model.finish_reason", "model.usage", "model.stream_finished"]));
  });
});
