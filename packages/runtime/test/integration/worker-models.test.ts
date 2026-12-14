// Integration: the BUILT worker process with the built-in fake provider over protocol v3 (Stage 03).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Event, ModelBinding, Response, RuntimeNotifications, type ModelConnection, type ModelInfo, type Session } from "@agent-studio/contracts";
import { FrameClient, tempDir, type TempDir } from "../helpers.js";

const WORKER = fileURLToPath(new URL("../../dist/worker/main.js", import.meta.url));
const FAKE_CONNECTION = "fa4e0000-0000-4000-8000-000000000001";
const SENTINEL = "sk-SENTINEL-integration-77aa88bb99cc";

interface Proc {
  child: ChildProcess;
  client: FrameClient;
  exit: Promise<number | null>;
  stderr: () => string;
  nextId: number;
}

const procs: Proc[] = [];
let tmp: TempDir;

function spawnWorker(): Proc {
  const child = spawn(process.execPath, [WORKER, "--test-models", "--db", tmp.db], { stdio: ["ignore", "pipe", "pipe", "pipe"], env: { PATH: process.env["PATH"] ?? "" } });
  let err = "";
  child.stderr?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  child.stdout?.on("data", (d: Buffer) => (err += d.toString("utf8")));
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const pipe = child.stdio[3] as Readable & Writable;
  const p: Proc = { child, client: new FrameClient(pipe, pipe), exit, stderr: () => err, nextId: 1 };
  procs.push(p);
  return p;
}

async function handshake(p: Proc, versions: number[]): Promise<number> {
  p.client.hello(versions);
  const m = await p.client.wait((x) => x["type"] === "hello_ack" || x["type"] === "hello_reject");
  expect(m["type"], p.stderr()).toBe("hello_ack");
  return m["version"] as number;
}

async function raw(p: Proc, method: string, params: unknown): Promise<Response> {
  const id = p.nextId++;
  p.client.send({ type: "request", id, method, params });
  return Response.parse(await p.client.response(id));
}

async function call<T>(p: Proc, method: string, params: unknown): Promise<T> {
  const res = await raw(p, method, params);
  if ("error" in res) throw new Error(`${method} -> ${res.error.code}: ${res.error.message}`);
  return res.result as T;
}

const eventsOf = (p: Proc): Event[] =>
  p.client.messages
    .filter((m) => (m as Record<string, unknown>)["type"] === "notification")
    .map((m) => RuntimeNotifications["event.appended"].parse((m as { params: unknown }).params).event);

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

describe("worker process: model gateway over protocol v3", () => {
  it("lists the built-in fake, binds it, streams offline with Stage 03 events, and keeps the binding across restart", async () => {
    const a = spawnWorker();
    expect(await handshake(a, [3, 2, 1])).toBe(3);
    const conns = await call<ModelConnection[]>(a, "models.connections.list", {});
    expect(conns.map((c) => [c.id, c.kind, c.billing, c.dataPolicy])).toEqual([[FAKE_CONNECTION, "fake", "local", "local_only"]]);
    const models = await call<ModelInfo[]>(a, "models.list", {});
    expect(models.find((m) => m.modelId === "fake-echo-1")?.capabilities.streaming).toBe("supported");

    const s = await call<Session>(a, "session.create", { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" });
    const binding = ModelBinding.parse(await call(a, "session.setModel", { sessionId: s.id, model: { connectionId: FAKE_CONNECTION, modelId: "fake-echo-1" }, fallback: null }));
    // Credentials are accepted for an existing connection and never logged.
    expect(await call(a, "models.credentials.provide", { connectionId: FAKE_CONNECTION, secret: SENTINEL })).toEqual({ accepted: true });

    const { runId } = await call<{ runId: string }>(a, "chat.send", { sessionId: s.id, text: "offline please" });
    await a.client.wait((m) => m["type"] === "notification" && JSON.stringify(m).includes('"model.stream_finished"'), 15_000);
    const run = eventsOf(a).filter((e) => "runId" in e.payload && e.payload.runId === runId);
    const kinds = run.map((e) => e.payload.kind);
    expect(kinds.slice(0, 3)).toEqual(["chat.user_message", "model.stream_started", "model.run_bound"]);
    expect(kinds.slice(-3)).toEqual(["model.finish_reason", "model.usage", "model.stream_finished"]);
    expect(run.flatMap((e) => (e.payload.kind === "model.text_delta" ? [e.payload.text] : [])).join("")).toBe("[fake PLAN] offline please");
    expect(run.find((e) => e.payload.kind === "model.usage")?.payload).toMatchObject({ usage: { costMicroUsd: null, billing: "local" } });

    a.child.kill("SIGTERM");
    expect(await a.exit).toBe(0);
    expect(a.stderr()).not.toContain(SENTINEL);

    const b = spawnWorker();
    expect(await handshake(b, [3])).toBe(3);
    expect(await call(b, "session.getModel", { sessionId: s.id })).toEqual(binding);
    b.child.kill("SIGTERM");
    expect(await b.exit).toBe(0);
  });

  it("a v1 client cannot call model methods", async () => {
    const a = spawnWorker();
    expect(await handshake(a, [1])).toBe(1);
    expect(await raw(a, "models.list", {})).toMatchObject({ error: { code: "VERSION_MISMATCH" } });
    a.child.kill("SIGTERM");
    expect(await a.exit).toBe(0);
  });
});
