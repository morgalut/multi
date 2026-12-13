// Integration: spawns the BUILT worker (dist/worker/main.js) exactly as the extension does:
//   node worker.js --db <absolute path>, protocol on fd 3 (socketpair via stdio[3] = "pipe").
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Event, Response, RuntimeNotifications, type Session } from "@agent-studio/contracts";
import { FrameClient, tempDir, type TempDir } from "../helpers.js";

const WORKER = fileURLToPath(new URL("../../dist/worker/main.js", import.meta.url));

interface Proc {
  child: ChildProcess;
  client: FrameClient;
  exit: Promise<number | null>;
  stderr: () => string;
}

const procs: Proc[] = [];
let tmp: TempDir;
let nextId = 1;

function spawnWorker(args: string[], withFd3 = true): Proc {
  const child = spawn(process.execPath, [WORKER, "--test-models", ...args], {
    stdio: withFd3 ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
    env: { PATH: process.env["PATH"] ?? "" },
  });
  let err = "";
  child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  child.stdout?.on("data", () => {});
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const pipe = child.stdio[3] as (Readable & Writable) | undefined | null;
  const client = pipe ? new FrameClient(pipe, pipe) : (undefined as unknown as FrameClient);
  const p: Proc = { child, client, exit, stderr: () => err };
  procs.push(p);
  return p;
}

async function handshake(p: Proc): Promise<void> {
  p.client.hello([1]);
  const m = await p.client.wait((x) => x["type"] === "hello_ack" || x["type"] === "hello_reject");
  expect(m["type"], p.stderr()).toBe("hello_ack");
}

async function call<T>(p: Proc, method: string, params: unknown): Promise<T> {
  const id = nextId++;
  p.client.send({ type: "request", id, method, params });
  const res = Response.parse(await p.client.response(id));
  if ("error" in res) throw new Error(`${method} -> ${res.error.code}: ${res.error.message}`);
  return res.result as T;
}

function eventsOf(p: Proc): Event[] {
  return p.client.messages
    .filter((m) => (m as Record<string, unknown>)["type"] === "notification")
    .map((m) => RuntimeNotifications["event.appended"].parse((m as { params: unknown }).params).event);
}

const isKind = (kind: string, runId?: string) => (m: Record<string, unknown>) => {
  if (m["type"] !== "notification") return false;
  const e = (m["params"] as { event: Event }).event;
  return e.payload.kind === kind && (runId === undefined || ("runId" in e.payload && e.payload.runId === runId));
};

beforeAll(() => {
  if (!existsSync(WORKER)) throw new Error(`built worker missing at ${WORKER}; run the package build first`);
});
beforeEach(() => (tmp = tempDir()));
afterEach(async () => {
  for (const p of procs.splice(0)) {
    if (p.child.exitCode === null && p.child.signalCode === null) p.child.kill("SIGKILL");
    await p.exit;
  }
  tmp.cleanup();
});

describe("worker process over fd 3", () => {
  it("handshake, session.create, chat.send deltas; kill -9 and restart on the same DB keeps session and events", async () => {
    const a = spawnWorker(["--db", tmp.db]);
    await handshake(a);
    const s = await call<Session>(a, "session.create", { workspaceId: "ws-int", mode: "CODE", policy: "MANUAL" });
    const { runId } = await call<{ runId: string }>(a, "chat.send", { sessionId: s.id, text: "integration run" });
    await a.client.wait(isKind("model.stream_finished", runId), 15_000);
    const streamed = eventsOf(a);
    expect(streamed.filter((e) => e.payload.kind === "model.text_delta").length).toBeGreaterThan(1);
    expect(streamed.map((e) => e.seq)).toEqual(streamed.map((_, i) => i + 1));

    a.child.kill("SIGKILL");
    expect(await a.exit).toBeNull();

    const b = spawnWorker(["--db", tmp.db]);
    await handshake(b);
    expect(await call<Session>(b, "session.get", { sessionId: s.id })).toEqual(s);
    expect((await call<Session[]>(b, "session.list", { workspaceId: "ws-int" })).map((x) => x.id)).toEqual([s.id]);
    const replayed = await call<Event[]>(b, "events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 });
    expect(replayed).toEqual(streamed);
    // resume without duplicates
    expect(await call<Event[]>(b, "events.replay", { sessionId: s.id, afterSeq: streamed.length, limit: 10 })).toEqual([]);

    b.child.kill("SIGTERM");
    expect(await b.exit).toBe(0);
  });

  it("a run interrupted by SIGKILL is closed as failed on restart (never resumed)", async () => {
    const a = spawnWorker(["--db", tmp.db]);
    await handshake(a);
    const s = await call<Session>(a, "session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    const { runId } = await call<{ runId: string }>(a, "chat.send", { sessionId: s.id, text: "x".repeat(400) });
    await a.client.wait(isKind("model.text_delta", runId));
    a.child.kill("SIGKILL");
    await a.exit;

    const b = spawnWorker(["--db", tmp.db]);
    await handshake(b);
    const events = await call<Event[]>(b, "events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 });
    expect(events.at(-1)?.payload).toMatchObject({ kind: "model.stream_failed", runId, code: "INTERNAL" });
    expect(events.filter((e) => e.payload.kind === "model.stream_finished")).toEqual([]);
    expect((await call<Session>(b, "session.get", { sessionId: s.id })).status).toBe("active");
  });

  it("R-01: a second worker on the same DB exits 75 without touching it; after the owner is killed a new worker takes over", async () => {
    const a = spawnWorker(["--db", tmp.db]);
    await handshake(a);
    const s = await call<Session>(a, "session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    const { runId } = await call<{ runId: string }>(a, "chat.send", { sessionId: s.id, text: "z".repeat(4000) });
    await a.client.wait(isKind("model.text_delta", runId));

    const b = spawnWorker(["--db", tmp.db]);
    expect(await b.exit, b.stderr()).toBe(75);
    expect(b.stderr()).toMatch(/in use by another Agent Studio runtime/);
    // The owner's active run was NOT recovered (failed) by the refused worker.
    expect((await call<Session>(a, "session.get", { sessionId: s.id })).status).toBe("running");

    a.child.kill("SIGKILL");
    await a.exit;
    const c = spawnWorker(["--db", tmp.db]); // the OS released the lock together with the dead process
    await handshake(c);
    const events = await call<Event[]>(c, "events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(events.at(-1)?.payload).toMatchObject({ kind: "model.stream_failed", runId });
  });

  it("R-02: the reviewer's 9,600-NUL message streams through the framed worker and replays after restart", async () => {
    const a = spawnWorker(["--db", tmp.db]);
    await handshake(a);
    const s = await call<Session>(a, "session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    const text = "\u0000".repeat(9600);
    const { runId } = await call<{ runId: string }>(a, "chat.send", { sessionId: s.id, text });
    // The shipped fake model streams 8 chars / 30 ms, so ~1,200 deltas take ~36 s.
    await a.client.wait(isKind("model.stream_finished", runId), 80_000);
    const streamed = eventsOf(a);
    a.child.kill("SIGTERM");
    expect(await a.exit).toBe(0);

    const b = spawnWorker(["--db", tmp.db]);
    await handshake(b);
    const replayed: Event[] = [];
    let after = 0;
    for (;;) {
      const page = await call<Event[]>(b, "events.replay", { sessionId: s.id, afterSeq: after, limit: 1000 });
      if (page.length === 0) break;
      replayed.push(...page);
      after = page.at(-1)!.seq;
    }
    expect(replayed).toEqual(streamed);
    expect(replayed.map((e) => e.seq)).toEqual(replayed.map((_, i) => i + 1));
    expect(replayed.at(-1)?.payload.kind).toBe("model.stream_finished");
    expect(replayed.find((e) => e.payload.kind === "chat.user_message")?.payload).toMatchObject({ text });
    const deltas = replayed.flatMap((e) => (e.payload.kind === "model.text_delta" ? [e.payload.text] : [])).join("");
    expect(deltas).toBe(`[fake PLAN] ${text}`);
  }, 120_000);

  it("negotiates v10 disabled harness inspection without permitting launch or account access", async () => {
    const p = spawnWorker(["--db", tmp.db]); p.client.hello([10]); expect(await p.client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version: 10 });
    const session = await call<Session>(p, "session.create", { workspaceId: "harness-isolated", mode: "REVIEWER", policy: "AUTO" });
    const list = await call<{ items: { productionEnabled: boolean }[] }>(p, "harness.list", { sessionId: session.id }); expect(list.items).toHaveLength(3); expect(list.items.every(v => !v.productionEnabled)).toBe(true);
    await call(p, "harness.inspect", { sessionId: session.id, kind: "codex_app_server" });
    await expect(call(p, "harness.launch", { sessionId: session.id, kind: "codex_app_server" })).rejects.toThrow(/INVALID_MESSAGE/);
    const events = await call<Event[]>(p, "events.replay", { sessionId: session.id, afterSeq: 0, limit: 100 }); expect(events.at(-1)?.payload).toMatchObject({ kind: "harness.compatibility_checked", productionEnabled: false }); expect(events.some(e => e.payload.kind === "model.stream_started")).toBe(false);
  });
  it("negotiates v9 context and refuses source capture without native isolation", async () => {
    const p = spawnWorker(["--db", tmp.db]); p.client.hello([9]);
    expect(await p.client.wait(m => m["type"] === "hello_ack")).toMatchObject({ version: 9 });
    const session = await call<Session>(p, "session.create", { workspaceId: "context-no-native", mode: "PLAN", policy: "MANUAL" });
    const model = await call<{ modelDigest: string }>(p, "context.model", { sessionId: session.id });
    await expect(call(p, "context.prepare", { sessionId: session.id, expectedModelDigest: model.modelDigest, scope: ["src/a.ts"] })).rejects.toThrow(/UNSUPPORTED_ISOLATION/);
    const events = await call<Event[]>(p, "events.replay", { sessionId: session.id, afterSeq: 0, limit: 100 });
    expect(events.at(-1)?.payload).toMatchObject({ kind: "context.refused", operation: "context.prepare", code: "UNSUPPORTED_ISOLATION" });
  });
  it("rejects an incompatible version with hello_reject and exit 3", async () => {
    const p = spawnWorker(["--db", tmp.db]);
    p.client.hello([999]);
    await p.client.wait((m) => m["type"] === "hello_reject");
    expect(await p.exit).toBe(3);
  });

  it("closes on an oversize frame header (exit 6)", async () => {
    const p = spawnWorker(["--db", tmp.db]);
    await handshake(p);
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, 1 << 30, false);
    p.client.raw(header);
    expect(await p.exit).toBe(6);
  });

  it("exits 64 without fd 3 or with a non-absolute --db; 69 when persistence is unavailable", async () => {
    expect(await spawnWorker(["--db", tmp.db], false).exit).toBe(64);
    expect(await spawnWorker(["--db", "relative.db"]).exit).toBe(64);
    expect(await spawnWorker([]).exit).toBe(64);
    expect(await spawnWorker(["--db", tmp.db, "--shell", "x"]).exit).toBe(64);
    expect(await spawnWorker(["--db", `${tmp.dir}/no/such/dir/x.db`]).exit).toBe(69);
  });
});
