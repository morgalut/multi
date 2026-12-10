import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameDecoder, encodeFrame, type Event, type Session } from "@agent-studio/contracts";
import { RpcClient, RpcRequestError } from "../../src/rpc-client.js";
import { FrameTransport } from "../../src/transport.js";
import { FakeTransport } from "./helpers.js";

const SID = "00000000-0000-4000-8000-000000000001";
const session: Session = {
  id: SID,
  workspaceId: "ws",
  mode: "PLAN",
  policy: "MANUAL",
  policyVersion: 0,
  status: "active",
  createdAt: "2026-12-08T12:00:00.000Z",
};
const event: Event = {
  id: "00000000-0000-4000-8000-000000000002",
  sessionId: SID,
  seq: 1,
  traceId: "00000000-0000-4000-8000-000000000003",
  timestamp: "2026-12-08T12:00:00.000Z",
  payload: { kind: "session.created", session },
};

function setup(timeoutMs?: number) {
  const t = new FakeTransport();
  const rpc = new RpcClient(t, timeoutMs !== undefined ? { timeoutMs } : {});
  return { t, rpc };
}

afterEach(() => vi.useRealTimers());

describe("RpcClient requests", () => {
  it("allocates increasing ids, sends validated requests and resolves validated results", async () => {
    const { t, rpc } = setup();
    const a = rpc.request("session.get", { sessionId: SID });
    const b = rpc.request("session.list", { workspaceId: "ws" });
    expect(t.sent).toEqual([
      { type: "request", id: 1, method: "session.get", params: { sessionId: SID } },
      { type: "request", id: 2, method: "session.list", params: { workspaceId: "ws" } },
    ]);
    t.deliver({ type: "response", id: 2, result: [session] });
    t.deliver({ type: "response", id: 1, result: session });
    await expect(a).resolves.toEqual(session);
    await expect(b).resolves.toEqual([session]);
    expect(t.closed).toBe(false);
  });

  it("rejects invalid params locally without sending anything", async () => {
    const { t, rpc } = setup();
    await expect(rpc.request("session.get", { sessionId: "not-a-uuid" })).rejects.toMatchObject({ kind: "invalid_params", code: "INVALID_MESSAGE" });
    expect(t.sent).toEqual([]);
  });

  it("rejects oversized requests without writing or consuming request IDs", async () => {
    const toClient = new PassThrough();
    const toWorker = new PassThrough();
    const rpc = new RpcClient(new FrameTransport(toClient, toWorker));
    const decoder = new FrameDecoder();
    const sent: unknown[] = [];
    toWorker.on("data", (chunk: Buffer) => sent.push(...decoder.push(chunk)));

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(rpc.request("chat.send", { sessionId: SID, text: "\u0000".repeat(11_000) })).rejects.toMatchObject({
        kind: "invalid_params",
        code: "INVALID_MESSAGE",
        message: expect.stringContaining("frame size limit"),
      });
    }
    expect(sent).toEqual([]);

    const read = rpc.request("session.list", { workspaceId: "ws" });
    expect(sent).toEqual([{ type: "request", id: 1, method: "session.list", params: { workspaceId: "ws" } }]);
    toClient.write(encodeFrame({ type: "response", id: 1, result: [session] }));
    await expect(read).resolves.toEqual([session]);
    rpc.close();
  });

  it("reports an ambiguous mutation send failure and closes before sending another request", async () => {
    const { t, rpc } = setup();
    t.onSend = () => { throw new Error("transport failed after accepting the request"); };
    await expect(rpc.request("session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" })).rejects.toMatchObject({
      kind: "closed",
      code: "UNKNOWN_OUTCOME",
    });
    expect(rpc.closed).toBe(true);
    await expect(rpc.request("session.list", { workspaceId: "ws" })).rejects.toMatchObject({ kind: "closed", code: "INTERNAL" });
    expect(t.sent).toHaveLength(1);
  });

  it("maps a remote error response to RpcRequestError(kind=remote, code)", async () => {
    const { t, rpc } = setup();
    const p = rpc.request("session.get", { sessionId: SID });
    t.deliver({ type: "response", id: 1, error: { code: "NOT_FOUND", message: "nope" } });
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcRequestError);
    expect(err).toMatchObject({ kind: "remote", code: "NOT_FOUND", message: "nope", method: "session.get" });
    expect(t.closed).toBe(false);
  });

  it("a result that violates the method's result schema rejects and closes the transport (fail closed)", async () => {
    const { t, rpc } = setup();
    const p = rpc.request("session.get", { sessionId: SID });
    const other = rpc.request("session.list", { workspaceId: "ws" });
    t.deliver({ type: "response", id: 1, result: { ...session, mode: "ROOT" } });
    await expect(p).rejects.toMatchObject({ kind: "invalid_result" });
    await expect(other).rejects.toMatchObject({ kind: "closed" });
    expect(t.closeReason?.kind).toBe("protocol");
  });

  it("times out, and a late response for the abandoned id is dropped without closing", async () => {
    vi.useFakeTimers();
    const { t, rpc } = setup(100);
    const p = rpc.request("session.get", { sessionId: SID });
    const caught = p.catch((e: unknown) => e);
    vi.advanceTimersByTime(101);
    expect(await caught).toMatchObject({ kind: "timeout" });
    t.deliver({ type: "response", id: 1, result: session });
    expect(t.closed).toBe(false);
  });

  it("a response for an id never issued is a protocol violation", async () => {
    const { t, rpc } = setup();
    const p = rpc.request("session.get", { sessionId: SID });
    t.deliver({ type: "response", id: 99, result: session });
    await expect(p).rejects.toMatchObject({ kind: "closed" });
    expect(t.closeReason?.kind).toBe("protocol");
  });

  it("transport close rejects every pending request and later requests fail fast", async () => {
    const { t, rpc } = setup();
    const p1 = rpc.request("session.get", { sessionId: SID });
    const p2 = rpc.request("session.list", { workspaceId: "ws" });
    t.close({ kind: "remote", message: "worker died" });
    await expect(p1).rejects.toMatchObject({ kind: "closed" });
    await expect(p2).rejects.toMatchObject({ kind: "closed" });
    await expect(rpc.request("session.list", { workspaceId: "ws" })).rejects.toMatchObject({ kind: "closed" });
    expect(rpc.closed).toBe(true);
  });

  it("R-03: a sent mutation whose connection drops is UNKNOWN_OUTCOME and is never re-sent", async () => {
    const { t, rpc } = setup();
    const create = rpc.request("session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    const read = rpc.request("session.get", { sessionId: SID }).catch((error: unknown) => error);
    t.close({ kind: "remote", message: "worker died" });
    await expect(create).rejects.toMatchObject({
      kind: "closed",
      code: "UNKNOWN_OUTCOME",
      message: expect.stringMatching(/may have completed.*check.*session history/i),
    });
    expect(await read).toMatchObject({ kind: "closed", code: "INTERNAL" });
    expect(t.sent.filter((m) => (m as { method?: string }).method === "session.create")).toHaveLength(1);
  });

  it("R-03: a timed-out mutation is UNKNOWN_OUTCOME (the caller must reconcile by reading, not retry)", async () => {
    vi.useFakeTimers();
    const { t, rpc } = setup(100);
    const caught = rpc.request("session.setMode", { sessionId: SID, mode: "CODE", expectedPolicyVersion: 0 }).catch((e: unknown) => e);
    vi.advanceTimersByTime(101);
    expect(await caught).toMatchObject({
      kind: "timeout",
      code: "UNKNOWN_OUTCOME",
      message: expect.stringMatching(/may have completed.*check.*session history/i),
    });
    expect(t.sent).toHaveLength(1);
  });

  it("R-03: an invalid result for a sent mutation is UNKNOWN_OUTCOME and closes the transport", async () => {
    const { t, rpc } = setup();
    const create = rpc.request("session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    t.deliver({ type: "response", id: 1, result: { ...session, mode: "ROOT" } });
    await expect(create).rejects.toMatchObject({
      kind: "invalid_result",
      code: "UNKNOWN_OUTCOME",
      message: expect.stringMatching(/may have completed.*check.*session history/i),
    });
    expect(t.closeReason?.kind).toBe("protocol");
    expect(t.sent).toHaveLength(1);
  });

  it("R-03: the client sends increasing unique request ids", async () => {
    const { t, rpc } = setup();
    for (let i = 0; i < 5; i++) void rpc.request("session.list", { workspaceId: "ws" }).catch(() => {});
    const ids = t.sent.map((m) => (m as { id: number }).id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
    rpc.close();
  });
});

describe("RpcClient inbound validation", () => {
  it("dispatches validated event.appended notifications", () => {
    const { t, rpc } = setup();
    const got: Event[] = [];
    rpc.onNotification((n) => got.push(n.event));
    t.deliver({ type: "notification", method: "event.appended", params: { event } });
    expect(got).toEqual([event]);
  });

  it.each([
    ["invalid envelope", { type: "bogus" }],
    ["hello after handshake", { type: "hello", protocol: "agentstudio.rpc", versions: [1], peer: { name: "x", build: "y" } }],
    ["notification with id", { type: "notification", id: 1, method: "event.appended", params: { event } }],
    ["unknown notification", { type: "notification", method: "event.deleted", params: {} }],
    ["invalid event payload", { type: "notification", method: "event.appended", params: { event: { ...event, seq: 0 } } }],
    ["extra field", { type: "notification", method: "event.appended", params: { event, extra: 1 } }],
    ["request from runtime", { type: "request", id: 1, method: "session.list", params: {} }],
  ])("closes the transport on %s", (_name, msg) => {
    const { t, rpc } = setup();
    const got: unknown[] = [];
    rpc.onNotification((n) => got.push(n));
    t.deliver(msg);
    expect(t.closeReason?.kind).toBe("protocol");
    expect(got).toEqual([]);
  });

  it("over a FrameTransport, an oversize frame header closes the connection and rejects pending requests", async () => {
    const toClient = new PassThrough();
    const toWorker = new PassThrough();
    const transport = new FrameTransport(toClient, toWorker);
    const rpc = new RpcClient(transport);
    const p = rpc.request("session.list", { workspaceId: "ws" });
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, 64 * 1024 + 1, false);
    toClient.write(header);
    await expect(p).rejects.toMatchObject({ kind: "closed" });
    expect(transport.closed).toBe(true);
  });

  it("over a FrameTransport, valid frames split across chunks are reassembled", async () => {
    const toClient = new PassThrough();
    const toWorker = new PassThrough();
    const rpc = new RpcClient(new FrameTransport(toClient, toWorker));
    const p = rpc.request("session.get", { sessionId: SID });
    const frame = encodeFrame({ type: "response", id: 1, result: session });
    toClient.write(frame.subarray(0, 3));
    toClient.write(frame.subarray(3));
    await expect(p).resolves.toEqual(session);
  });
});
