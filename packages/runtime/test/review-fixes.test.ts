// Regression tests for the Stage 01 independent review (docs/reviews/STAGE-01-CLAUDE-FEEDBACK.md).
// R-01 single DB owner, R-02 replay forward progress, R-03 request-id reuse, R-04 newest session first.
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeFrame, MAX_FRAME_BYTES, Response, type Event, type Session } from "@agent-studio/contracts";
import { FakeModel } from "../src/adapters/fake-model.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { DomainError } from "../src/domain/errors.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { ExitCode, createWorker } from "../src/worker/protocol-server.js";
import type { Clock } from "../src/ports/index.js";
import { FrameClient, fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
const cleanups: Array<() => Promise<void> | void> = [];

beforeEach(() => (tmp = tempDir()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  tmp.cleanup();
});

function make(opts: { clock?: Clock } = {}) {
  const ids = seqIds(300);
  const clock = opts.clock ?? fixedClock();
  const uow = SqliteUnitOfWork.open(tmp.db, { clock, ids });
  const service = new RuntimeService({allowTestModels:true, uow, clock, ids, model: new FakeModel({ chunkSize: 4096 }) });
  cleanups.push(() => uow.close());
  cleanups.push(() => service.dispose());
  return { uow, service };
}

async function errCode(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    return e instanceof DomainError ? e.code : `non-domain: ${String(e)}`;
  }
  return "no error";
}

const responseBytes = (result: unknown) =>
  new TextEncoder().encode(JSON.stringify({ type: "response", id: Number.MAX_SAFE_INTEGER, result })).byteLength;

/** Highest committed seq, read without the response budget (seq is gap-free, so this is the count). */
function lastSeq(uow: SqliteUnitOfWork, sessionId: string): number {
  return uow.read((tx) => tx.events.replay(sessionId, 0, 100_000)).length;
}

/** Page through events.replay exactly as the client does; an empty page while data remains is a failure. */
async function replayAll(service: RuntimeService, uow: SqliteUnitOfWork, sessionId: string): Promise<Event[]> {
  const total = lastSeq(uow, sessionId);
  const out: Event[] = [];
  let after = 0;
  while (out.length < total) {
    const page = (await service.handle("events.replay", { sessionId, afterSeq: after, limit: 1000 })) as Event[];
    expect(page.length, `empty replay page after seq ${after} while ${total - out.length} events remain`).toBeGreaterThan(0);
    expect(responseBytes(page)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    out.push(...page);
    after = page.at(-1)!.seq;
  }
  return out;
}

const terminal = (e: Event) => ["model.stream_finished", "model.stream_failed", "model.stream_cancelled"].includes(e.payload.kind);
const deltaText = (all: Event[]) => all.flatMap((e) => (e.payload.kind === "model.text_delta" ? [e.payload.text] : [])).join("");

describe("R-01: exactly one runtime owns a workspace database", () => {
  it("a second connection to the same DB is refused with CONFLICT while the first is open; reopen after close works", async () => {
    const first = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids: seqIds(1) });
    expect(await errCode(() => SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids: seqIds(2) }))).toBe("CONFLICT");
    first.close();
    SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids: seqIds(3) }).close();
  });

  it("a refused opener cannot recover (fail) the owner's active run", async () => {
    const { service } = make();
    const s = (await service.handle("session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL" })) as Session;
    await service.handle("chat.send", { sessionId: s.id, text: "x".repeat(50) });
    expect(await errCode(() => SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids: seqIds(9) }))).toBe("CONFLICT");
    expect(((await service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("running");
  });
});

describe("R-02: replay always makes forward progress", () => {
  it("the reviewer's 9,600-NUL message replays through the terminal event with contiguous seq and identical text", async () => {
    const { uow, service } = make();
    const s = (await service.handle("session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL" })) as Session;
    const text = "\u0000".repeat(9600);
    expect(encodeFrame({ type: "request", id: 1, method: "chat.send", params: { sessionId: s.id, text } }).byteLength).toBeGreaterThan(57_000);
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text })) as { runId: string };
    await service.settled(runId);
    const all = await replayAll(service, uow, s.id);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    expect(terminal(all.at(-1)!)).toBe(true);
    expect(all.find((e) => e.payload.kind === "chat.user_message")?.payload).toMatchObject({ text });
    expect(deltaText(all)).toBe(`[fake PLAN] ${text}`);
  });

  it("rejects, before committing anything, a message whose event would not fit one frame", async () => {
    const { uow, service } = make();
    const s = (await service.handle("session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL" })) as Session;
    // NUL escapes to 6 bytes in JSON: the request still fits a frame but the stored event wrapper does not.
    const text = "\u0000".repeat(10_880);
    expect(encodeFrame({ type: "request", id: 1, method: "chat.send", params: { sessionId: s.id, text } }).byteLength).toBeLessThanOrEqual(MAX_FRAME_BYTES + 4);
    const before = lastSeq(uow, s.id);
    expect(await errCode(service.handle("chat.send", { sessionId: s.id, text }))).toBe("INVALID_MESSAGE");
    expect(lastSeq(uow, s.id)).toBe(before);
    expect(((await service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("active");
  });

  it.each([
    ["escaped quotes and backslashes", '"\\'.repeat(5000)],
    ["3-byte UTF-8", "€".repeat(16_000)],
    ["4-byte UTF-8 (surrogate pairs)", "😀".repeat(8000)],
    ["mixed escapes + multibyte", '\u0001é😀"'.repeat(3000)],
  ])("%s at byte limits: accepted messages replay fully; rejected ones commit nothing", async (_n, text) => {
    const { uow, service } = make();
    const s = (await service.handle("session.create", { workspaceId: "w", mode: "CODE", policy: "MANUAL" })) as Session;
    const before = lastSeq(uow, s.id);
    let runId: string;
    try {
      ({ runId } = (await service.handle("chat.send", { sessionId: s.id, text })) as { runId: string });
    } catch (e) {
      expect((e as DomainError).code).toBe("INVALID_MESSAGE");
      expect(lastSeq(uow, s.id)).toBe(before);
      return;
    }
    await service.settled(runId);
    const all = await replayAll(service, uow, s.id);
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    expect(terminal(all.at(-1)!)).toBe(true);
    expect(deltaText(all)).toBe(`[fake CODE] ${text}`);
  });
});

describe("R-03: a request id is never executed twice on a connection", () => {
  async function connect(service: RuntimeService) {
    const toWorker = new PassThrough();
    const fromWorker = new PassThrough();
    const worker = createWorker({ input: toWorker, output: fromWorker, service });
    const client = new FrameClient(toWorker, fromWorker);
    client.hello([1]);
    await client.wait((m) => m["type"] === "hello_ack");
    return { client, worker };
  }
  const list = async (service: RuntimeService, ws: string) => ((await service.handle("session.list", { workspaceId: ws })) as Session[]).length;

  it.each([
    ["identical replay after completion", { workspaceId: "dup", mode: "PLAN", policy: "MANUAL" }],
    ["same id with different params", { workspaceId: "other", mode: "CODE", policy: "AUTO" }],
  ])("%s closes the connection without a second mutation", async (_n, second) => {
    const { service, uow } = make();
    const { client, worker } = await connect(service);
    client.send({ type: "request", id: 77, method: "session.create", params: { workspaceId: "dup", mode: "PLAN", policy: "MANUAL" } });
    const response = Response.parse(await client.response(77));
    expect(response).toHaveProperty("result");
    // Let the first request fully settle (in-memory streams deliver synchronously) so this exercises
    // reuse AFTER completion, not the in-flight duplicate path.
    await new Promise((r) => setImmediate(r));
    client.send({ type: "request", id: 77, method: "session.create", params: second });
    expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
    expect(client.messages.filter((m) => (m as { id?: number }).id === 77)).toHaveLength(1);
    expect(await list(service, "dup")).toBe(1);
    expect(await list(service, "other")).toBe(0);
    const session = (response as { result: Session }).result;
    expect(uow.read((tx) => tx.events.replay(session.id, 0, 10)).map((event) => event.payload.kind)).toEqual(["session.created"]);
  });

  it("accepts distinct out-of-order IDs and rejects reuse after closing the gap", async () => {
    const { service } = make();
    const { client, worker } = await connect(service);
    for (const id of [3, 1, 2, 4]) {
      client.send({ type: "request", id, method: "session.list", params: { workspaceId: "w" } });
      await client.response(id);
    }
    client.send({ type: "request", id: 3, method: "session.create", params: { workspaceId: "w", mode: "PLAN", policy: "MANUAL" } });
    expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
    expect(await list(service, "w")).toBe(0);
  });

  it("closes before dispatch when the sparse request ID limit is exhausted", async () => {
    const { service } = make();
    const { client, worker } = await connect(service);
    for (let id = 2; id <= 4097; id++) {
      client.send({ type: "request", id, method: "session.list", params: { workspaceId: "w" } });
    }
    expect(Response.parse(await client.response(4097))).toHaveProperty("result");
    // Allow the dispatched slots to settle so this checks seen IDs, not concurrency.
    await new Promise((resolve) => setImmediate(resolve));
    client.send({ type: "request", id: 4098, method: "session.create", params: { workspaceId: "w", mode: "PLAN", policy: "MANUAL" } });
    await new Promise((resolve) => setImmediate(resolve));
    worker.close(ExitCode.OK);
    expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
    expect(await list(service, "w")).toBe(0);
  });

  it("a duplicate id while the first is still in flight is rejected and executes at most once", async () => {
    const { service } = make();
    const { client, worker } = await connect(service);
    const req = { type: "request", id: 9, method: "session.create", params: { workspaceId: "inflight", mode: "PLAN", policy: "MANUAL" } };
    client.send(req);
    client.send(req);
    expect(await worker.exited).toBe(ExitCode.INVALID_MESSAGE);
    expect(await list(service, "inflight")).toBeLessThanOrEqual(1);
  });
});

describe("R-04: session.list puts the newest resumable session first", () => {
  it("over both the byte budget and 1,000 rows, with closed sessions and timestamp ties", async () => {
    const tie = "2026-12-08T12:00:00.000Z";
    let n = 0;
    const clock: Clock = { nowIso: () => (n++ < 600 ? new Date(Date.UTC(2026, 11, 1) + n).toISOString() : tie) };
    const { uow, service } = make({ clock });
    const created: Session[] = [];
    for (let i = 0; i < 1100; i++) created.push((await service.handle("session.create", { workspaceId: "many", mode: "PLAN", policy: "MANUAL" })) as Session);
    // The three newest sessions are closed; the newest OPEN one shares its timestamp with ~500 others.
    uow.write((tx) => {
      for (const c of created.slice(-3)) tx.sessions.update({ ...c, status: "closed" });
    });
    const listed = (await service.handle("session.list", { workspaceId: "many" })) as Session[];
    expect(listed[0]?.id).toBe(created.at(-4)!.id);
    expect(responseBytes(listed)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    const firstClosed = listed.findIndex((s) => s.status === "closed");
    if (firstClosed >= 0) expect(listed.slice(firstClosed).every((s) => s.status === "closed")).toBe(true);
    const order = listed.filter((s) => s.status !== "closed").map((s) => created.findIndex((c) => c.id === s.id));
    expect(order).toEqual([...order].sort((a, b) => b - a));
  });
});
