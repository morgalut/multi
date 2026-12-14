import { afterEach, describe, expect, it } from "vitest";
import { PROTOCOL_NAME } from "@agent-studio/contracts";
import { PassThrough } from "node:stream";
import { FakeModel, RuntimeService, SqliteUnitOfWork, createWorker, randomIds, systemClock } from "@agent-studio/runtime";
import { DEFAULT_OFFERED_VERSIONS, HandshakeError, offeredVersions, performHandshake } from "../../src/handshake.js";
import { FrameTransport } from "../../src/transport.js";
import { RpcClient } from "../../src/rpc-client.js";
import { describeWorkerExit, WORKER_EXIT_MESSAGES } from "../../src/worker-launcher.js";
import { FakeTransport, inProcessRuntime, tempDir, type InProcessRuntime, type TempDir } from "./helpers.js";

const peer = { name: "test-ext", build: "0" };
const ack = (version: number) => ({ type: "hello_ack", protocol: PROTOCOL_NAME, version, peer: { name: "rt", build: "1" } });

describe("initiator handshake", () => {
  it("offers v16 first and accepts v1 when the worker only supports v1", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer });
    expect(t.sent).toEqual([{ type: "hello", protocol: PROTOCOL_NAME, versions: [16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], peer }]);
    t.deliver(ack(1));
    await expect(p).resolves.toMatchObject({ type: "hello_ack", version: 1 });
    expect(t.closed).toBe(false);
  });

  it("offers v16 first while preserving older native and non-native version choices", () => {
    expect(DEFAULT_OFFERED_VERSIONS).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(offeredVersions(true)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(offeredVersions(false)).toEqual([16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 1]);
  });

  it.each([
    [[3, 2], 3],
    [[3, 2], 2],
    [[3, 1], 3],
    [[3, 1], 1],
  ])("Stage 03: offering %j accepts an ack of v%i", async (versions, acked) => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer, versions });
    t.deliver(ack(acked));
    await expect(p).resolves.toMatchObject({ version: acked });
  });

  it("Stage 03: a worker acking v2 when only [3, 1] was offered (no native safety) is refused and closed", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer, versions: offeredVersions(false) });
    t.deliver(ack(2));
    await expect(p).rejects.toMatchObject({ failure: { kind: "unoffered_version", version: 2 } });
    expect(t.closed).toBe(true);
  });

  it("rejects an acked version that was not offered and closes", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer, versions: [1] });
    t.deliver(ack(2));
    await expect(p).rejects.toMatchObject({ failure: { kind: "unoffered_version", version: 2 } });
    expect(t.closed).toBe(true);
  });

  it("reports hello_reject", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer });
    t.deliver({ type: "hello_reject", protocol: PROTOCOL_NAME, reason: "no common protocol version" });
    const e = await p.catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HandshakeError);
    expect((e as HandshakeError).failure).toEqual({ kind: "rejected", reason: "no common protocol version" });
  });

  it.each([
    ["a response", { type: "response", id: 1, result: null }],
    ["ack with unknown field", { ...ack(1), extra: true }],
    ["wrong protocol name", { ...ack(1), protocol: "other" }],
  ])("treats %s as an invalid reply", async (_n, msg) => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer });
    t.deliver(msg);
    await expect(p).rejects.toMatchObject({ failure: { kind: "invalid_reply" } });
    expect(t.closed).toBe(true);
  });

  it("times out", async () => {
    const t = new FakeTransport();
    await expect(performHandshake(t, { peer, timeoutMs: 20 })).rejects.toMatchObject({ failure: { kind: "timeout" } });
    expect(t.closed).toBe(true);
  });

  it("fails when the transport closes first", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer });
    t.close({ kind: "remote", message: "gone" });
    await expect(p).rejects.toMatchObject({ failure: { kind: "closed" } });
  });

  it("buffers messages arriving right after the ack until the RPC client attaches", async () => {
    const t = new FakeTransport();
    const p = performHandshake(t, { peer });
    t.deliver(ack(1));
    await p;
    t.deliver({ type: "notification", method: "event.appended", params: { event: "bad" } });
    expect(t.closed).toBe(false); // buffered, not yet validated
    new RpcClient(t);
    expect(t.closeReason?.kind).toBe("protocol"); // validated on attach
  });
});

describe("worker exit codes", () => {
  it("maps every documented worker exit code to a user-facing message", () => {
    for (const code of [0, 2, 3, 4, 5, 6, 64, 69, 70]) expect(WORKER_EXIT_MESSAGES[code], String(code)).toBeTruthy();
    expect(describeWorkerExit({ code: 69, signal: null })).toMatch(/PERSISTENCE_UNAVAILABLE/);
    expect(describeWorkerExit({ code: 3, signal: null })).toMatch(/version mismatch/);
    expect(describeWorkerExit({ code: 99, signal: null })).toMatch(/unexpected code 99/);
    expect(describeWorkerExit({ code: null, signal: "SIGKILL" })).toMatch(/SIGKILL/);
  });
});

describe("against the real runtime protocol server (in-process)", () => {
  let tmp: TempDir;
  let rt: InProcessRuntime;
  afterEach(async () => {
    await rt?.shutdown();
    tmp?.cleanup();
  });

  it("handshakes, then typed requests round-trip and remote errors keep their code", async () => {
    tmp = tempDir();
    rt = inProcessRuntime(tmp.db);
    const a = await performHandshake(rt.transport, { peer });
    // The newest version both sides support: 2 before the Stage 03 runtime merges, 3 after.
    expect(a.version).toBe(16);
    const rpc = new RpcClient(rt.transport, { protocolVersion: a.version });
    const s = await rpc.request("session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    expect(s.policyVersion).toBe(0);
    const list = await rpc.request("session.list", { workspaceId: "ws" });
    expect(list.map((x) => x.id)).toEqual([s.id]);
    await expect(rpc.request("session.get", { sessionId: "00000000-0000-4000-8000-00000000dead" })).rejects.toMatchObject({ kind: "remote", code: "NOT_FOUND" });
    await expect(rpc.request("session.setMode", { sessionId: s.id, mode: "CODE", expectedPolicyVersion: 5 })).rejects.toMatchObject({ kind: "remote", code: "CONFLICT" });
    expect(rt.transport.closed).toBe(false);
  });

  it("Stage 03: an older (v1/v2-only) real worker negotiates v2; model methods are refused locally, nothing is sent", async () => {
    tmp = tempDir();
    const uow = SqliteUnitOfWork.open(tmp.db, { clock: systemClock, ids: randomIds });
    const service = new RuntimeService({allowTestModels:true, uow, clock: systemClock, ids: randomIds, model: new FakeModel({ delayMs: 1 }) });
    const toWorker = new PassThrough();
    const toClient = new PassThrough();
    const worker = createWorker({ input: toWorker, output: toClient, service, supportedVersions: [2, 1] });
    const transport = new FrameTransport(toClient, toWorker);
    const written: unknown[] = [];
    toWorker.on("data", (c: Buffer) => written.push(c.length));
    try {
      const a = await performHandshake(transport, { peer, versions: offeredVersions(true) });
      expect(a.version).toBe(2);
      const rpc = new RpcClient(transport, { protocolVersion: a.version });
      const before = written.length;
      await expect(rpc.request("models.connections.list", {})).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
      await expect(rpc.request("session.getModel", { sessionId: "00000000-0000-4000-8000-000000000001" })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
      expect(written.length).toBe(before);
      // v1/v2 behaviour is unchanged.
      const s = await rpc.request("session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
      expect(s.mode).toBe("PLAN");
    } finally {
      worker.close(0);
      await worker.exited;
      await service.dispose();
      uow.close();
    }
  });

  it("a hello offering only unsupported versions is rejected by the runtime (version mismatch)", async () => {
    tmp = tempDir();
    rt = inProcessRuntime(tmp.db);
    await expect(performHandshake(rt.transport, { peer, versions: [999] })).rejects.toMatchObject({ failure: { kind: "rejected" } });
    expect(await rt.worker.exited).toBe(3);
  });
});
