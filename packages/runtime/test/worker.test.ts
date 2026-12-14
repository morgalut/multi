import { HarnessService } from "../src/models/harnesses/service.js";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutonomyRuntimeMethods, CONTEXT_PROTOCOL_VERSION, Event, EventPayload, HARNESS_PROTOCOL_VERSION, HelloAck, MAX_FRAME_BYTES, PROJECT_CONTEXT_PROTOCOL_VERSION, Response, RuntimeNotifications, type Session } from "@agent-studio/contracts";
import { FakeModel } from "../src/adapters/fake-model.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { ExitCode, WIRE_EVENT_MIN_VERSION, WORKER_PROTOCOL_VERSIONS, createWorker, type WorkerHandle } from "../src/worker/protocol-server.js";
import { FrameClient, fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let uow: SqliteUnitOfWork;
let service: RuntimeService;

it('gates human model-asset operations behind v11 before parameter validation',async()=>{
 for(const version of [10,11]){
  const input=new PassThrough(),output=new PassThrough(),worker=createWorker({input,output,service}),client=new FrameClient(input,output);
  client.hello([version]);await client.wait(m=>m['type']==='hello_ack');client.send({type:'request',id:1,method:'modelAssets.prepare',params:{}});
  expect(await client.response(1)).toMatchObject({error:{code:version===10?'VERSION_MISMATCH':'INVALID_MESSAGE'}});worker.close(0);await worker.exited;
 }
});

it('refuses every v16 automation method on every older negotiated protocol without invoking owners',async()=>{
 for(const version of WORKER_PROTOCOL_VERSIONS.filter(v=>v<16)){
  const input=new PassThrough(),output=new PassThrough(),worker=createWorker({input,output,service}),client=new FrameClient(input,output);
  client.hello([version]);await client.wait(m=>m['type']==='hello_ack');let id=0;
  for(const method of Object.keys(AutonomyRuntimeMethods)){client.send({type:'request',id:++id,method,params:{}});expect(await client.response(id)).toMatchObject({error:{code:'VERSION_MISMATCH'}});}
  worker.close(0);await worker.exited;
 }
});

beforeEach(() => {
  tmp = tempDir();
  const ids = seqIds(7);
  uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  service = new RuntimeService({allowTestModels:true, uow, clock: fixedClock(), ids, model: new FakeModel({ chunkSize: 5 }) });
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
  it("gates harness inspection and projects new events for v1-v9 without dropping sequence", async () => {
    for (let version = 1; version <= 10; version++) {
      const session = await service.handle("session.create", { workspaceId: `harness-${version}`, mode: "PLAN", policy: "MANUAL" }) as Session;
      const input = new PassThrough(), output = new PassThrough(), harness = new HarnessService(service), worker = createWorker({ input, output, service, harness }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "harness.list", params: { sessionId: session.id } });
      expect(await client.response(1)).toMatchObject(version < 10 ? { error: { code: "VERSION_MISMATCH" } } : { result: { items: [expect.objectContaining({ productionEnabled: false }), expect.anything(), expect.anything()] } });
      await harness.handle("harness.inspect", { sessionId: session.id, kind: "codex_app_server" });
      const notification = await client.wait(m => m["type"] === "notification"), event = Event.parse((notification["params"] as { event: unknown }).event);
      expect(event.payload.kind).toBe(version < 10 ? "log" : "harness.compatibility_checked");
      client.send({ type: "request", id: 2, method: "events.replay", params: { sessionId: session.id, afterSeq: 0, limit: 100 } });
      const replay = (await client.response(2))["result"] as Event[]; expect(replay.at(-1)).toEqual(event); expect(replay.map(e => e.seq)).toEqual([1, 2]);
      expect(uow.read(tx => [...tx.events.backward(session.id)])[0]!.payload.kind).toBe("harness.compatibility_checked"); worker.close(0); await worker.exited;
    }
  });
  it("preserves context event sequence and durable identity while projecting summaries for pre-v9 peers", async () => {
    for (let version = 1; version <= 9; version++) {
      const session = await service.handle("session.create", { workspaceId: `compat-${version}`, mode: "PLAN", policy: "MANUAL" }) as Session;
      const input = new PassThrough(), output = new PassThrough(), worker = createWorker({ input, output, service }), client = new FrameClient(input, output);
      client.hello([version]); await client.wait(m => m["type"] === "hello_ack");
      service.recordEvent(session.id, { kind: "context.refused", operation: "context.pack", code: "BUDGET_EXCEEDED" });
      const notice = await client.wait(m => m["type"] === "notification");
      const projected = Event.parse((notice["params"] as { event: unknown }).event);
      expect(projected.payload.kind).toBe(version < 9 ? "log" : "context.refused");
      if (version < 9) expect(projected.payload).toMatchObject({ message: expect.stringContaining("context.refused") });
      client.send({ type: "request", id: 1, method: "events.replay", params: { sessionId: session.id, afterSeq: 0, limit: 100 } });
      const replay = (await client.response(1))["result"] as Event[];
      expect(replay.at(-1)).toEqual(projected); expect(replay.map(e => e.seq)).toEqual([1, 2]);
      expect(uow.read(tx => [...tx.events.backward(session.id)])[0]).toMatchObject({ id: projected.id, seq: projected.seq, payload: { kind: "context.refused" } });
      worker.close(0); await worker.exited;
    }
  });
  it("projects v13 project-context chat events for v9-v12 peers, live and replayed, without touching durable evidence", async () => {
    const hash = "a".repeat(64);
    const prepared: EventPayload = { kind: "context.chat_prepared", inferenceId: "00000000-0000-4000-8000-0000000000c2", purpose: "chat", referenceId: "chat-ref", model: { connectionId: "00000000-0000-4000-8000-0000000000c1", modelId: "fake-model", providerKind: "fake", capabilityVersion: hash, billing: "local", dataPolicy: "local_only", fallback: null }, modelDigest: hash, packetDigest: hash, messagesDigest: hash, inputBytes: 10, maxInputBytes: 100, outputTokens: 5, modelContextTokens: null, status: "ready", components: ["files"], files: [] };
    const refused: EventPayload = { kind: "context.chat_refused", code: "BUDGET_EXCEEDED" };
    const v9: EventPayload = { kind: "context.refused", operation: "context.pack", code: "BUDGET_EXCEEDED" };
    for (let version = 9; version <= 13; version++) {
      const session = await service.handle("session.create", { workspaceId: `chat-compat-${version}`, mode: "PLAN", policy: "MANUAL" }) as Session;
      const context = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => {}) };
      const input = new PassThrough(), output = new PassThrough(), worker = createWorker({ input, output, service, context }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      // context.chat is refused below v13 before reaching the context handler.
      client.send({ type: "request", id: 1, method: "context.chat", params: {} });
      if (version < 13) { expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH", message: expect.stringContaining("v13") } }); expect(context.handle).not.toHaveBeenCalled(); }
      else { expect(await client.response(1)).toMatchObject({ result: {} }); expect(context.handle).toHaveBeenCalledWith("context.chat", {}); }
      service.recordEvent(session.id, prepared); service.recordEvent(session.id, refused); service.recordEvent(session.id, v9);
      await client.wait(m => m["type"] === "notification" && (m["params"] as { event: Event }).event.seq === 4);
      const live = client.messages.filter(m => (m as Record<string, unknown>)["type"] === "notification")
        .map(m => RuntimeNotifications["event.appended"].parse((m as { params: unknown }).params).event).filter(e => e.sessionId === session.id);
      const durable = uow.read(tx => tx.events.replay(session.id, 1, 10));
      expect(durable.map(e => e.payload)).toEqual([prepared, refused, v9]);
      // The projection keeps durable identity: same ID, sequence, trace and timestamp.
      expect(live.map(e => [e.id, e.seq, e.traceId, e.timestamp])).toEqual(durable.map(e => [e.id, e.seq, e.traceId, e.timestamp]));
      expect(live.every(e => typeof e.timestamp === "string" && e.timestamp.length > 0)).toBe(true);
      if (version < 13) {
        for (const [i, kind] of [[0, "context.chat_prepared"], [1, "context.chat_refused"]] as const) {
          expect(live[i]!.payload).toEqual({ kind: "log", level: "info", message: expect.stringMatching(new RegExp(`${kind.replace(".", "\\.")}.*protocol v13`)) });
          expect(JSON.stringify(live[i]!.payload)).not.toContain(hash);
        }
      } else expect(live.slice(0, 2).map(e => e.payload)).toEqual([prepared, refused]);
      // The original v9 context event keeps its v9 behavior.
      expect(live[2]!.payload).toEqual(v9);
      client.send({ type: "request", id: 2, method: "events.replay", params: { sessionId: session.id, afterSeq: 1, limit: 100 } });
      expect((await client.response(2))["result"]).toEqual(live);
      expect(uow.read(tx => tx.events.replay(session.id, 1, 10))).toEqual(durable);
      worker.close(0); await worker.exited;
    }
  });
  it("assigns every event kind an explicit wire version (fail closed for new kinds)", () => {
    const v1 = ["session.created", "session.mode_changed", "session.policy_changed", "chat.user_message", "model.stream_started", "model.text_delta", "model.stream_finished", "model.stream_cancelled", "model.stream_failed", "log"];
    const family: Record<string, number> = { session: 3, model: 3, mcp: 4, patch: 5, workflow: 6, reviewer: 7, orchestrator: 8, context: CONTEXT_PROTOCOL_VERSION, harness: HARNESS_PROTOCOL_VERSION };
    const expected = (kind: string): number => v1.includes(kind) ? 1 : kind === "context.chat_prepared" || kind === "context.chat_refused" ? PROJECT_CONTEXT_PROTOCOL_VERSION : family[kind.split(".")[0]!]!;
    const kinds = EventPayload.options.map(o => o.shape.kind.value as string);
    expect(Object.keys(WIRE_EVENT_MIN_VERSION).sort()).toEqual([...kinds].sort());
    expect(kinds.map(kind => [kind, WIRE_EVENT_MIN_VERSION[kind as keyof typeof WIRE_EVENT_MIN_VERSION]])).toEqual(kinds.map(kind => [kind, expected(kind)]));
    expect(Math.max(...Object.values(WIRE_EVENT_MIN_VERSION))).toBeLessThanOrEqual(Math.max(...WORKER_PROTOCOL_VERSIONS));
  });
  it("projects later-version mcp/reviewer/orchestrator events for older peers, live and replayed", async () => {
    const id = "00000000-0000-4000-8000-0000000000d1";
    const payloads: EventPayload[] = [
      { kind: "log", level: "info", message: "v1 log" },
      { kind: "mcp.server_request_denied", serverId: id, method: "sampling/createMessage" },
      { kind: "reviewer.changed", reviewId: id, findingId: null, change: "running" },
      { kind: "orchestrator.changed", runId: id, taskId: null, change: "started" },
    ];
    const min = [1, 4, 7, 8];
    for (let version = 1; version <= 13; version++) {
      const session = await service.handle("session.create", { workspaceId: `family-${version}`, mode: "PLAN", policy: "MANUAL" }) as Session;
      const input = new PassThrough(), output = new PassThrough(), worker = createWorker({ input, output, service }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      for (const p of payloads) service.recordEvent(session.id, p);
      await client.wait(m => m["type"] === "notification" && (m["params"] as { event: Event }).event.seq === 5);
      const live = client.messages.filter(m => (m as Record<string, unknown>)["type"] === "notification")
        .map(m => RuntimeNotifications["event.appended"].parse((m as { params: unknown }).params).event).filter(e => e.sessionId === session.id && e.seq > 1);
      const durable = uow.read(tx => tx.events.replay(session.id, 1, 10));
      expect(durable.map(e => e.payload)).toEqual(payloads);
      expect(live.map(e => [e.id, e.seq, e.traceId, e.timestamp])).toEqual(durable.map(e => [e.id, e.seq, e.traceId, e.timestamp]));
      payloads.forEach((p, i) => {
        if (version >= min[i]!) expect(live[i]!.payload).toEqual(p);
        else expect(live[i]!.payload).toEqual({ kind: "log", level: "info", message: expect.stringMatching(new RegExp(`${p.kind.replace(".", "\\.")};.*protocol v${min[i]}`)) });
      });
      client.send({ type: "request", id: 1, method: "events.replay", params: { sessionId: session.id, afterSeq: 1, limit: 100 } });
      expect((await client.response(1))["result"]).toEqual(live);
      worker.close(0); await worker.exited;
    }
  });
  it("gates all v14 direct-edit methods before the workflow handler and keeps v6-v13 workflow methods", async () => {
    for (const version of [6, 13, 14]) {
      const input = new PassThrough(), output = new PassThrough();
      const workflow = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => {}) };
      const worker = createWorker({ input, output, service, workflow }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      for (const [i, method] of ["workflow.edit.prepare", "workflow.edit.request", "workflow.edit.get"].entries()) {
        client.send({ type: "request", id: 10 + i, method, params: {} });
        if (version < 14) expect(await client.response(10 + i)).toMatchObject({ error: { code: "VERSION_MISMATCH", message: expect.stringContaining("v14") } });
        else { expect(await client.response(10 + i)).toMatchObject({ result: {} }); expect(workflow.handle).toHaveBeenCalledWith(method, {}); }
      }
      if (version < 14) expect(workflow.handle).not.toHaveBeenCalled();
      // Existing v6 workflow methods still reach the same single workflow owner.
      client.send({ type: "request", id: 2, method: "workflow.model", params: {} });
      expect(await client.response(2)).toMatchObject({ result: {} });
      expect(workflow.handle).toHaveBeenCalledWith("workflow.model", {});
      worker.close(0); await worker.exited;
    }
    const { client, worker } = start();
    client.hello([14, 13, 1]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version: 14 });
    worker.close(0); await worker.exited;
  });
  it("gates context behind v9 and settles context before native shutdown", async () => {
    for (let version = 1; version <= 9; version++) {
      const input = new PassThrough(), output = new PassThrough(), order: string[] = [];
      const context = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => { order.push("context"); }) };
      const review = { handle: vi.fn(), close: () => { order.push("review"); } };
      const worker = createWorker({ input, output, service, context, review }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "context.model", params: {} });
      if (version < 9) { expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } }); expect(context.handle).not.toHaveBeenCalled(); }
      else { expect(await client.response(1)).toMatchObject({ result: {} }); expect(context.handle).toHaveBeenCalledWith("context.model", {}); }
      worker.close(0); await worker.exited; expect(order).toEqual(["context", "review"]);
    }
  });
  it("gates orchestration behind v8 and awaits child shutdown before reviewer/native release", async () => {
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const input = new PassThrough(), output = new PassThrough(), order: string[] = [];
      const orchestrator = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => { order.push("orchestrator"); }) };
      const reviewer = { handle: vi.fn(), close: vi.fn(async () => { order.push("reviewer"); }) };
      const review = { handle: vi.fn(), close: () => { order.push("review"); } };
      const worker = createWorker({ input, output, service, orchestrator, reviewer, review }), client = new FrameClient(input, output);
      client.hello([version]);
      expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "orchestrator.models", params: {} });
      if (version < 8) { expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } }); expect(orchestrator.handle).not.toHaveBeenCalled(); }
      else { expect(await client.response(1)).toMatchObject({ result: {} }); expect(orchestrator.handle).toHaveBeenCalledWith("orchestrator.models", {}); }
      worker.close(0); await worker.exited; expect(order).toEqual(["orchestrator", "reviewer", "review"]);
    }
  });
  it("gates all reviewer methods behind v7 and closes reviewer before workflow/native state", async () => {
    for (const version of [1, 2, 3, 4, 5, 6, 7]) {
      const input = new PassThrough(), output = new PassThrough(), order: string[] = [];
      const reviewer = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => { order.push("reviewer"); }) };
      const workflow = { handle: vi.fn(), close: vi.fn(async () => { order.push("workflow"); }) };
      const review = { handle: vi.fn(), close: () => { order.push("review"); } };
      const worker = createWorker({ input, output, service, reviewer, workflow, review }), client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "reviewer.model", params: {} });
      if (version < 7) { expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } }); expect(reviewer.handle).not.toHaveBeenCalled(); }
      else { expect(await client.response(1)).toMatchObject({ result: {} }); expect(reviewer.handle).toHaveBeenCalledWith("reviewer.model", {}); }
      worker.close(0); await worker.exited; expect(order).toEqual(["reviewer", "workflow", "review"]);
    }
  });
  it("gates every workflow method behind v6 and awaits workflow shutdown before native release", async () => {
    for (const version of [1, 2, 3, 4, 5, 6]) {
      const input = new PassThrough(); const output = new PassThrough(); const order: string[] = [];
      const workflow = { handle: vi.fn().mockResolvedValue({}), close: vi.fn(async () => { order.push("workflow"); }) };
      const review = { handle: vi.fn(), close: () => { order.push("review"); } };
      const worker = createWorker({ input, output, service, workflow, review }); const client = new FrameClient(input, output);
      client.hello([version]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "workflow.model", params: {} });
      if (version < 6) { expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } }); expect(workflow.handle).not.toHaveBeenCalled(); }
      else { expect(await client.response(1)).toMatchObject({ result: {} }); expect(workflow.handle).toHaveBeenCalledWith("workflow.model", {}); }
      worker.close(0); await worker.exited; expect(order).toEqual(["workflow", "review"]);
    }
  });
  it("requires v5 for all patch methods and retains older protocol compatibility", async () => {
    for (const version of [1, 2, 3, 4, 5]) {
      const input = new PassThrough(); const output = new PassThrough();
      const review = { handle: vi.fn().mockResolvedValue([]), close: vi.fn() };
      const worker = createWorker({ input, output, service, review });
      const client = new FrameClient(input, output);
      client.hello([version]);
      expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version });
      client.send({ type: "request", id: 1, method: "patch.list", params: {} });
      if (version < 5) {
        expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
        expect(review.handle).not.toHaveBeenCalled();
      } else {
        expect(await client.response(1)).toMatchObject({ result: [] });
        expect(review.handle).toHaveBeenCalledWith("patch.list", {});
      }
      worker.close(0); await worker.exited;
      expect(review.close).toHaveBeenCalledOnce();
    }
  });

  it("gates every MCP method behind v4, including unknown private broker method names", async () => {
    for (const version of [1, 2, 3]) {
      const input = new PassThrough(); const output = new PassThrough();
      const mcp = { handle: vi.fn().mockResolvedValue([]), close: vi.fn().mockResolvedValue(undefined) };
      const worker = createWorker({ input, output, service, mcp });
      const client = new FrameClient(input, output);
      client.hello([version]); await client.wait(m => m["type"] === "hello_ack");
      client.send({ type: "request", id: 1, method: "mcp.servers.list", params: {} });
      expect(await client.response(1)).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
      client.send({ type: "request", id: 2, method: "mcp.assess", params: {} });
      expect(await client.response(2)).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
      expect(mcp.handle).not.toHaveBeenCalled();
      worker.close(0); await worker.exited;
    }
    const input = new PassThrough(); const output = new PassThrough();
    const mcp = { handle: vi.fn().mockResolvedValue([]), close: vi.fn().mockResolvedValue(undefined) };
    const worker = createWorker({ input, output, service, mcp });
    const client = new FrameClient(input, output);
    client.hello([4, 3]); expect(await client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version: 4 });
    client.send({ type: "request", id: 1, method: "mcp.servers.list", params: {} });
    expect(await client.response(1)).toMatchObject({ result: [] });
    expect(mcp.handle).toHaveBeenCalledWith("mcp.servers.list", {});
    worker.close(0); await worker.exited;
  });

  it("closes MCP and records pending outcomes before disposing native authority", async () => {
    const input = new PassThrough(); const output = new PassThrough();
    let finish!: () => void;
    const mcp = { handle: vi.fn(), close: vi.fn(() => new Promise<void>(r => { finish = r; })) };
    const safety = { handle: vi.fn(), dispose: vi.fn() };
    const worker = createWorker({ input, output, service, mcp, safety });
    worker.close(0);
    expect(mcp.close).toHaveBeenCalledTimes(1);
    expect(safety.dispose).not.toHaveBeenCalled();
    finish(); await worker.exited;
    expect(safety.dispose).toHaveBeenCalledTimes(1);
  });

  it("acks the highest common version", async () => {
    const { client, worker } = start();
    // Current reviewer v7 coexists with earlier explicitly negotiated protocol versions.
    client.hello([7, 1, 3]);
    const ack = HelloAck.parse(await client.wait((m) => m["type"] === "hello_ack"));
    expect(ack).toMatchObject({ protocol: "agentstudio.rpc", version: 7 });
    worker.close(0);
  });

  it("rejects an incompatible version with hello_reject and exit 3", async () => {
    const { client, worker } = start();
    client.hello([98, 99]);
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
    service = new RuntimeService({allowTestModels:true, uow, clock: fixedClock(), ids, model: new FakeModel({ chunkSize: 5 }) });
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

it("gates paged catalogs behind v12 before validating parameters",async()=>{
 for(const version of [11,12]){
  const {client,worker}=start();client.hello([version]);await client.wait(m=>m["type"]==="hello_ack");
  client.send({type:"request",id:1,method:"models.catalogPage",params:{}});
  expect(await client.response(1)).toMatchObject({error:{code:version===11?"VERSION_MISMATCH":"INVALID_MESSAGE"}});
  worker.close(0);await worker.exited;
 }
});
