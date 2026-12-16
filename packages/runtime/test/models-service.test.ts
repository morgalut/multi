import type {RuntimeToolGateway} from '../src/mcp/ports.js';
import { DatabaseSync } from "node:sqlite";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Event, ModelBinding, ModelConnection, type ModelInfo, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { CONTEXT_MAX_TURNS, sessionHistory } from "../src/application/model-context.js";
import { DomainError } from "../src/domain/errors.js";
import { BUILTIN_FAKE_CONNECTION, BUILTIN_FAKE_CONNECTION_ID, BUILTIN_FAKE_MODEL_ID, createFakeAdapter } from "../src/models/adapters/fake.js";
import { CredentialVault } from "../src/models/credentials.js";
import { ModelGateway } from "../src/models/gateway.js";
import { AdapterRegistry } from "../src/models/registry.js";
import type { ProviderAdapter, ProviderEvent } from "../src/models/types.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { CLOUD2_ID, CLOUD_ID, conn, err, fakeScripts, ok, scriptedAdapter } from "./model-helpers.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let prefix = 500;
const cleanups: Array<() => Promise<void> | void> = [];
beforeEach(() => (tmp = tempDir()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  tmp.cleanup();
});

interface Made {
  service: RuntimeService;
  uow: SqliteUnitOfWork;
  vault: CredentialVault;
  logs: string[];
}

function make(extra: ProviderAdapter[] = [], sleeps: number[] = [],tools?:RuntimeToolGateway): Made {
  const ids = seqIds(++prefix);
  const uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  const vault = new CredentialVault();
  const logs: string[] = [];
  const log = (level: string, message: string) => logs.push(`${level}: ${message}`);
  const gateway = new ModelGateway({
    registry: new AdapterRegistry([createFakeAdapter({ scripts: fakeScripts() }), ...extra]),
    vault,
    random: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    onInternalError: (m) => log("error", m),
  });
  const service = new RuntimeService({allowTestModels:true, uow, clock: fixedClock(), ids, gateway, log,...(tools?{tools}:{}) });
  cleanups.push(() => uow.close());
  cleanups.push(() => service.dispose());
  return { service, uow, vault, logs };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `non-domain: ${String(e)}`;
  }
  return "no error";
}

const create = async (s: RuntimeService, mode = "CODE") => (await s.handle("session.create", { workspaceId: "ws", mode, policy: "MANUAL" })) as Session;
const events = async (s: RuntimeService, sessionId: string) => (await s.handle("events.replay", { sessionId, afterSeq: 0, limit: 1000 })) as Event[];
const kinds = (es: Event[]) => es.map((e) => e.payload.kind);
const textOf = (es: Event[]) => es.flatMap((e) => (e.payload.kind === "model.text_delta" ? [e.payload.text] : [])).join("");
const fakeRef = (modelId: string) => ({ connectionId: BUILTIN_FAKE_CONNECTION_ID, modelId });

async function send(s: RuntimeService, sessionId: string, text = "hello") {
  const { runId } = (await s.handle("chat.send", { sessionId, text })) as { runId: string };
  await s.settled(runId);
  return runId;
}

async function upsert(s: RuntimeService, c: ModelConnection) {
  const { createdAt: _c, ...input } = c;
  void _c;
  return ModelConnection.parse(await s.handle("models.connections.upsert", { connection: input }));
}

describe("connections", () => {
  it("lists the built-in fake connection and its model; the built-in cannot be modified or removed", async () => {
    const { service } = make();
    expect(await service.handle("models.connections.list", {})).toEqual([BUILTIN_FAKE_CONNECTION]);
    const models = (await service.handle("models.list", {})) as ModelInfo[];
    const ids = models.filter((m) => m.connectionId === BUILTIN_FAKE_CONNECTION_ID).map((m) => m.modelId);
    expect(ids).toContain(BUILTIN_FAKE_MODEL_ID);
    expect(ids).toContain("fake-script-fragmented");
    const { createdAt: _c, ...input } = BUILTIN_FAKE_CONNECTION;
    void _c;
    expect(await code(service.handle("models.connections.upsert", { connection: { ...input, label: "x" } }))).toBe("POLICY_DENIED");
    expect(await code(service.handle("models.connections.remove", { connectionId: BUILTIN_FAKE_CONNECTION_ID }))).toBe("POLICY_DENIED");
  });

  it("validates egress at upsert: https for remote hosts, baseUrl host allowlisted, local_only loopback-only", async () => {
    const { service } = make();
    expect(await code(upsert(service, conn(CLOUD_ID, { baseUrl: "http://api.example.com/v1" })))).toBe("EGRESS_DENIED");
    expect(await code(upsert(service, conn(CLOUD_ID, { baseUrl: "https://other.example.com/v1" })))).toBe("EGRESS_DENIED");
    expect(await code(upsert(service, conn(CLOUD_ID, { baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1", "api.example.com"], dataPolicy: "local_only" })))).toBe("EGRESS_DENIED");
    expect(await code(upsert(service, conn(CLOUD_ID, { baseUrl: "https://api.example.com/v1?key=x" })))).toBe("EGRESS_DENIED");
    const saved = await upsert(service, conn(CLOUD_ID));
    expect(saved).toMatchObject({ id: CLOUD_ID, baseUrl: "https://api.example.com/v1" });
    const local = await upsert(service, conn(CLOUD2_ID, { kind: "ollama", baseUrl: "http://localhost:11434", allowedHosts: ["localhost"], dataPolicy: "local_only", billing: "local" }));
    expect(local.kind).toBe("ollama");
    expect(((await service.handle("models.connections.list", {})) as ModelConnection[]).map((c) => c.id)).toEqual([BUILTIN_FAKE_CONNECTION_ID, CLOUD_ID, CLOUD2_ID]);
    expect(await service.handle("models.connections.remove", { connectionId: CLOUD2_ID })).toEqual({ removed: true });
    expect(await service.handle("models.connections.remove", { connectionId: CLOUD2_ID })).toEqual({ removed: false });
  });

  it("stores no secret anywhere in the database", async () => {
    const { service, uow } = make();
    await upsert(service, conn(CLOUD_ID, { credentialRef: `agentStudio.credential.${CLOUD_ID}` }));
    const secret = "sk-sentinel-db-0123456789";
    expect(await service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret })).toEqual({ accepted: true });
    expect(await code(service.handle("models.credentials.provide", { connectionId: "99999999-9999-4999-8999-999999999999", secret }))).toBe("NOT_FOUND");
    uow.close();
    const db = new DatabaseSync(tmp.db);
    for (const t of ["model_connections", "model_info", "session_models", "model_usage", "events"]) {
      const cols = db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map((r) => String(r["name"]));
      expect(cols.some((c) => /secret|api_?key|token$|password/i.test(c)), `${t}: ${cols.join(",")}`).toBe(false);
      expect(JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).not.toContain(secret);
    }
    db.close();
  });
});

describe("session model binding", () => {
  it("setModel validates against the probe cache and capabilities, emits session.model_changed, and getModel returns it", async () => {
    const unsupported = scriptedAdapter("openai_compatible", {}, [
      { modelId: "no-stream", displayName: "x", capabilities: { streaming: "unsupported" } },
      { modelId: "ok-model", displayName: "y", capabilities: {} },
    ]);
    const { service } = make([unsupported.adapter]);
    const s = await create(service);
    expect(await service.handle("session.getModel", { sessionId: s.id })).toBeNull();
    expect(await code(service.handle("session.setModel", { sessionId: s.id, model: fakeRef("nope"), fallback: null }))).toBe("NOT_FOUND");
    await upsert(service, conn(CLOUD_ID));
    expect(await code(service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "ok-model" }, fallback: null }))).toBe("NOT_FOUND");
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    expect(await code(service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "no-stream" }, fallback: null }))).toBe("CAPABILITY_UNSUPPORTED");

    const binding = ModelBinding.parse(await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-usage"), fallback: null }));
    expect(binding).toMatchObject({ connectionId: BUILTIN_FAKE_CONNECTION_ID, modelId: "fake-script-usage", providerKind: "fake", billing: "local", dataPolicy: "local_only", fallback: null });
    expect(await service.handle("session.getModel", { sessionId: s.id })).toEqual(binding);
    // Idempotent: same binding again => no new event.
    await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-usage"), fallback: null });
    const changed = (await events(service, s.id)).filter((e) => e.payload.kind === "session.model_changed");
    expect(changed.map((e) => e.payload)).toEqual([{ kind: "session.model_changed", from: null, to: binding }]);
  });

  it("refuses a local_only -> cloud_allowed fallback at selection time", async () => {
    const cloud = scriptedAdapter("openai_compatible", {}, [{ modelId: "c", displayName: "c", capabilities: {} }]);
    const { service } = make([cloud.adapter]);
    const s = await create(service);
    await upsert(service, conn(CLOUD_ID));
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    expect(await code(service.handle("session.setModel", { sessionId: s.id, model: fakeRef(BUILTIN_FAKE_MODEL_ID), fallback: { connectionId: CLOUD_ID, modelId: "c" } }))).toBe("POLICY_DENIED");
  });

  it("the binding survives a runtime restart", async () => {
    const first = make();
    const s = await create(first.service);
    const binding = await first.service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-usage"), fallback: null });
    await first.service.dispose();
    first.uow.close();
    const second = make();
    expect(await second.service.handle("session.getModel", { sessionId: s.id })).toEqual(binding);
    const runId = await send(second.service, s.id);
    expect((await events(second.service, s.id)).find((e) => e.payload.kind === "model.run_bound")?.payload).toMatchObject({ runId, binding });
  });
});

describe("runs through the gateway", () => {
  it("a bound run emits run_bound, deltas, finish_reason and usage before stream_finished, and records usage", async () => {
    const { service, uow } = make();
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-fragmented"), fallback: null });
    const runId = await send(service, s.id);
    const es = await events(service, s.id);
    es.forEach((e) => Event.parse(e));
    const run = es.filter((e) => "runId" in e.payload && e.payload.runId === runId);
    const k = kinds(run);
    expect(k.slice(0, 3)).toEqual(["chat.user_message", "model.stream_started", "model.run_bound"]);
    expect(k.slice(-3)).toEqual(["model.finish_reason", "model.usage", "model.stream_finished"]);
    expect(textOf(run)).toBe("Hello, world 😀!");
    expect(run.find((e) => e.payload.kind === "model.stream_started")?.payload).toMatchObject({ providerId: "fake", modelId: "fake-script-fragmented" });
    expect(run.find((e) => e.payload.kind === "model.usage")?.payload).toEqual({ kind: "model.usage", runId, usage: { inputTokens: 12, outputTokens: 5, costMicroUsd: null, billing: "local" } });
    expect(uow.read((tx) => tx.models.getUsage(runId))).toMatchObject({ connectionId: BUILTIN_FAKE_CONNECTION_ID, inputTokens: 12, outputTokens: 5, costMicroUsd: null, billing: "local", finishReason: "stop", usedFallback: false });
  });

  it("an unbound session keeps the Stage 01 event sequence and records unknown usage (cost null)", async () => {
    const { service, uow } = make();
    const s = await create(service, "PLAN");
    const runId = await send(service, s.id, "abc");
    const es = await events(service, s.id);
    expect(kinds(es)).toEqual(["session.created", "chat.user_message", "model.stream_started", ...es.slice(3, -1).map(() => "model.text_delta"), "model.stream_finished"]);
    expect(textOf(es)).toBe("[fake PLAN] abc");
    expect(uow.read((tx) => tx.models.getUsage(runId))).toMatchObject({ billing: "local", costMicroUsd: null, inputTokens: null });
  });

  it("records malformed tool calls without executing them", async () => {
    const { service } = make();
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-tool-calls"), fallback: null });
    const runId = await send(service, s.id);
    const tools = (await events(service, s.id)).filter((e) => e.payload.kind === "model.tool_request").map((e) => e.payload);
    expect(tools.map((t) => (t.kind === "model.tool_request" ? [t.toolCallId, t.valid] : []))).toEqual([
      ["call_1", false],
      ["call_2", false],
      ["call_3", true],
    ]);
    expect((await events(service, s.id)).find((e) => e.payload.kind === "model.finish_reason")?.payload).toEqual({ kind: "model.finish_reason", runId, reason: "tool_calls" });
  });

  it("cancellation mid-stream records model.stream_cancelled", async () => {
    const { service } = make();
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-slow"), fallback: null });
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "x" })) as { runId: string };
    await new Promise((r) => setTimeout(r, 50));
    expect(await service.handle("chat.cancel", { sessionId: s.id, runId })).toEqual({ cancelled: true });
    await service.settled(runId);
    const es = await events(service, s.id);
    expect(es.at(-1)?.payload).toEqual({ kind: "model.stream_cancelled", runId });
    expect(es.find((e) => e.payload.kind === "model.finish_reason")?.payload).toMatchObject({ reason: "cancelled" });
    expect(textOf(es)).not.toContain("never");
  });

  it("429 then success persists a model.retry event", async () => {
    const flaky = scriptedAdapter("openai_compatible", { m: (n) => (n === 1 ? err("RATE_LIMITED", true, 700) : ok("after retry")) }, [{ modelId: "m", displayName: "m", capabilities: { streaming: "supported" } }]);
    const sleeps: number[] = [];
    const { service } = make([flaky.adapter], sleeps);
    await upsert(service, conn(CLOUD_ID));
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "m" }, fallback: null });
    const runId = await send(service, s.id);
    const es = await events(service, s.id);
    expect(es.filter((e) => e.payload.kind === "model.retry").map((e) => e.payload)).toEqual([{ kind: "model.retry", runId, attempt: 1, delayMs: 700, code: "RATE_LIMITED" }]);
    expect(textOf(es)).toBe("after retry");
    expect(es.at(-1)?.payload.kind).toBe("model.stream_finished");
    expect(sleeps).toEqual([700]);
  });

  it("an error after partial output is not retried and ends in stream_failed", async () => {
    const { service } = make();
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: fakeRef("fake-script-error-after-output"), fallback: null });
    const runId = await send(service, s.id);
    const es = await events(service, s.id);
    expect(es.some((e) => e.payload.kind === "model.retry")).toBe(false);
    expect(es.at(-1)?.payload).toEqual({ kind: "model.stream_failed", runId, code: "PROVIDER_UNAVAILABLE", message: "upstream connection reset (HTTP 502)" });
  });

  it("uses an explicit cloud fallback, recorded in run_bound with usedFallback and reason", async () => {
    const models = [
      { modelId: "down", displayName: "down", capabilities: { streaming: "supported" as const } },
      { modelId: "up", displayName: "up", capabilities: { streaming: "supported" as const } },
    ];
    const a = scriptedAdapter("openai_compatible", { down: () => err("PROVIDER_UNAVAILABLE", false), up: () => ok("fallback answer") }, models);
    const { service, uow } = make([a.adapter]);
    await upsert(service, conn(CLOUD_ID));
    await upsert(service, conn(CLOUD2_ID, { billing: "free_quota" }));
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    await service.handle("models.probe", { connectionId: CLOUD2_ID });
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "down" }, fallback: { connectionId: CLOUD2_ID, modelId: "up" } });
    const runId = await send(service, s.id);
    const bound = (await events(service, s.id)).filter((e) => e.payload.kind === "model.run_bound").map((e) => e.payload);
    expect(bound).toMatchObject([
      { usedFallback: false, fallbackReason: null, binding: { connectionId: CLOUD_ID, modelId: "down" } },
      { usedFallback: true, fallbackReason: "PROVIDER_UNAVAILABLE", binding: { connectionId: CLOUD2_ID, modelId: "up", billing: "free_quota" } },
    ]);
    expect(uow.read((tx) => tx.models.getUsage(runId))).toMatchObject({ connectionId: CLOUD2_ID, usedFallback: true, billing: "free_quota" });
  });

  it("fails chat.send without committing anything when the credential is missing or the connection changed", async () => {
    const a = scriptedAdapter("openai_compatible", { m: () => ok("ok") }, [{ modelId: "m", displayName: "m", capabilities: {} }]);
    const { service } = make([a.adapter]);
    await upsert(service, conn(CLOUD_ID, { credentialRef: `agentStudio.credential.${CLOUD_ID}` }));
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    const s = await create(service);
    await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "m" }, fallback: null });
    const before = (await events(service, s.id)).length;
    expect(await code(service.handle("chat.send", { sessionId: s.id, text: "x" }))).toBe("CREDENTIAL_MISSING");
    expect((await events(service, s.id)).length).toBe(before);
    await service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret: "sk-provided-0123456789" });
    await send(service, s.id);
    expect(await service.handle("models.credentials.clear", { connectionId: CLOUD_ID })).toEqual({ cleared: true });
    expect(await code(service.handle("chat.send", { sessionId: s.id, text: "x" }))).toBe("CREDENTIAL_MISSING");
    await service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret: "sk-provided-0123456789" });
    await upsert(service, conn(CLOUD_ID, { credentialRef: `agentStudio.credential.${CLOUD_ID}`, billing: "subscription" }));
    expect(await code(service.handle("chat.send", { sessionId: s.id, text: "x" }))).toBe("CONFLICT");
    expect(await code(service.handle("models.connections.remove", { connectionId: CLOUD_ID }))).toBe("CONFLICT");
  });

  it("sends this session's prior finished turns as context (bounded) and pins the run's binding", async () => {
    const seen: Array<{ modelId: string; messages: unknown }> = [];
    const spy: ProviderAdapter = {
      kind: "openai_compatible",
      listModels: async () => [
        { modelId: "a", displayName: "a", capabilities: {} },
        { modelId: "b", displayName: "b", capabilities: {} },
      ],
      async *stream(_ctx, request, signal): AsyncIterable<ProviderEvent> {
        seen.push({ modelId: request.modelId, messages: request.messages });
        await new Promise((r) => setTimeout(r, 30));
        if (signal.aborted) return;
        yield { type: "text_delta", text: `answer ${seen.length}` };
        yield { type: "finish", reason: "stop" };
      },
    };
    const { service } = make([spy]);
    await upsert(service, conn(CLOUD_ID));
    await service.handle("models.probe", { connectionId: CLOUD_ID });
    const s = await create(service, "PLAN");
    const other = await create(service, "PLAN");
    await send(service, other.id, "other session secret plan");
    await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "a" }, fallback: null });
    await send(service, s.id, "first");
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "second" })) as { runId: string };
    // Switching mid-run affects only future runs.
    await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "b" }, fallback: null });
    await service.settled(runId);
    await send(service, s.id, "third");
    expect(seen.map((x) => x.modelId)).toEqual(["a", "a", "b"]);
    expect(seen[1]?.messages).toEqual([
      { role: "system", content: expect.stringContaining("Session mode: PLAN. Policy version: 0.") },
      { role: "user", content: "first" },
      { role: "assistant", content: "answer 1" },
      {role:"system",content:expect.stringContaining("saved PLAN.md")},
      {role:"user",content:expect.stringContaining('"markdown":"answer 1"')},
      { role: "user", content: "second" },
    ]);
    expect(JSON.stringify(seen)).not.toContain("other session");
    expect((seen[2]?.messages as Array<{content:string}>).some(m=>m.content.includes('"markdown":"answer 1"'))).toBe(true);
    expect((seen[2]?.messages as Array<{content:string}>).some(m=>m.content.includes('"markdown":"answer 2"'))).toBe(false);
    const bound = (await events(service, s.id)).filter((e) => e.payload.kind === "model.run_bound" && e.payload.runId === runId);
    expect(bound.map((e) => (e.payload.kind === "model.run_bound" ? e.payload.binding.modelId : ""))).toEqual(["a"]);
    expect(CONTEXT_MAX_TURNS).toBe(20);
  });

  it("reads model history through lazy reverse iteration", () => {
    const runId = "10000000-0000-4000-8000-000000000099";
    const sessionId = "20000000-0000-4000-8000-000000000000";
    let requested = false;
    const history = sessionHistory({
      append: () => { throw new Error("unused"); },
      replay: () => { throw new Error("must not scan the session from its start"); },
      backward: () => {
        requested = true;
        return [
          { id: `${runId}-1`, sessionId, seq: 1, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "chat.user_message", runId, text: "recent question" } },
          { id: `${runId}-2`, sessionId, seq: 2, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "model.text_delta", runId, text: "recent answer" } },
          { id: `${runId}-3`, sessionId, seq: 3, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "model.stream_finished", runId, reason: "stop" } },
        ].reverse() as never[];
      },
    }, sessionId);
    expect(requested).toBe(true);
    expect(history).toEqual([{ role: "user", content: "recent question" }, { role: "assistant", content: "recent answer" }]);
  });

  it("retains a complete short answer split across more than one event window", () => {
    const runId = "10000000-0000-4000-8000-000000000098";
    const sessionId = "20000000-0000-4000-8000-000000000000";
    const rows = [
      { id: `${runId}-u`, sessionId, seq: 1, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "chat.user_message", runId, text: "q" } },
      ...Array.from({ length: 300 }, (_, i) => ({ id: `${runId}-${i}`, sessionId, seq: i + 2, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "model.text_delta", runId, index: i, text: "a" } })),
      { id: `${runId}-f`, sessionId, seq: 302, traceId: runId, timestamp: "2026-01-01T00:00:00.000Z", payload: { kind: "model.stream_finished", runId, outputChars: 300 } },
    ] as never[];
    const history = sessionHistory({
      append: () => { throw new Error("unused"); },
      replay: () => { throw new Error("must use bounded history access"); },
      backward: () => [...rows].reverse(),
    }, sessionId);
    expect(history).toEqual([{ role: "user", content: "q" }, { role: "assistant", content: "a".repeat(300) }]);
  });

  it("reads a many-delta completed turn from the real SQLite event store", async () => {
    const made = make();
    const session = await create(made.service);
    const runId = seqIds(++prefix).uuid();
    made.uow.write((tx) => {
      tx.events.append(session.id, { kind: "chat.user_message", runId, text: "q" }, { traceId: runId });
      for (let i = 0; i < 1500; i++) tx.events.append(session.id, { kind: "model.text_delta", runId, index: i, text: "a" }, { traceId: runId });
      tx.events.append(session.id, { kind: "model.stream_finished", runId, outputChars: 1500 }, { traceId: runId });
    });
    const history = made.uow.read((tx) => sessionHistory(tx.events, session.id));
    expect(history).toEqual([{ role: "user", content: "q" }, { role: "assistant", content: "a".repeat(1500) }]);
  });
});

describe("secret leak", () => {
  const SENTINEL = "sk-SENTINEL-leak-check-9f8e7d6c5b4a";
  let server: Server;
  let port = 0;
  beforeEach(async () => {
    // A hostile/buggy provider that echoes the credential back in error bodies.
    server = createServer((q, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `invalid key: ${String(q.headers["authorization"])}`, api_key: SENTINEL }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("the secret appears in no persisted row, event, error message, result or log line", async () => {
    const leaky: ProviderAdapter = {
      kind: "openai_compatible",
      listModels: async (ctx, signal) => {
        const r = await ctx.http.request({ method: "GET", url: `${ctx.connection.baseUrl}/models`, headers: {}, credential: { kind: "bearer" }, timeoutMs: 2000 }, signal);
        if (r.status !== 200) throw new DomainError("PROVIDER_UNAVAILABLE", `probe failed: ${await r.text(4096)}`);
        return [];
      },
      async *stream(ctx, request, signal): AsyncIterable<ProviderEvent> {
        if (request.modelId === "echo") {
          yield { type: "text_delta", text: `model says ${SENTINEL}` };
          yield { type: "tool_request", id: "t", name: "x", argumentsJson: JSON.stringify({ k: SENTINEL }), valid: true, error: null };
          throw new Error(`boom ${SENTINEL}`);
        }
        const r = await ctx.http.request({ method: "POST", url: `${ctx.connection.baseUrl}/chat/completions`, headers: { "content-type": "application/json" }, body: "{}", credential: { kind: "bearer" }, timeoutMs: 2000 }, signal);
        yield { type: "error", code: "PROVIDER_UNAVAILABLE", message: `HTTP ${r.status}: ${await r.text(4096)}`, retryable: false, retryAfterMs: null };
      },
    };
    const { service, uow, logs } = make([leaky]);
    const c = conn(CLOUD_ID, { baseUrl: `http://127.0.0.1:${port}/v1`, allowedHosts: ["127.0.0.1"], credentialRef: `agentStudio.credential.${CLOUD_ID}` });
    await upsert(service, c);
    await service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret: SENTINEL });
    const messages: string[] = [];
    const capture = async (p: Promise<unknown>) => {
      try {
        messages.push(JSON.stringify(await p));
      } catch (e) {
        messages.push(e instanceof Error ? e.message : String(e));
      }
    };
    await capture(service.handle("models.probe", { connectionId: CLOUD_ID }));
    expect(messages[0]).toContain("[REDACTED]");
    // Seed the probe cache directly (the hostile probe never succeeds) to exercise runs.
    const info = (modelId: string): ModelInfo => ({ connectionId: CLOUD_ID, modelId, displayName: modelId, capabilities: { streaming: "supported", toolCalling: "unknown", structuredOutput: "unknown", cancellation: "unknown", contextTokens: null, maxOutputTokens: null }, capabilityVersion: "a".repeat(64), probedAt: "2026-12-09T00:00:00.000Z" });
    uow.write((tx) => tx.models.replaceModels(CLOUD_ID, [info("http"), info("echo")]));
    const s = await create(service);
    for (const m of ["http", "echo"]) {
      await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: m }, fallback: null });
      await send(service, s.id, "hi");
    }
    await capture(service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret: `${SENTINEL} with space` }));
    await capture(service.handle("models.credentials.provide", { connectionId: CLOUD_ID, secret: SENTINEL.repeat(400) }));
    await capture(service.handle("models.connections.list", {}));
    const es = await events(service, s.id);
    expect(es.find((e) => e.payload.kind === "model.stream_failed" && e.payload.message.includes("[REDACTED]"))).toBeDefined();
    expect(textOf(es)).toContain("model says [REDACTED]");
    uow.close();
    const db = new DatabaseSync(tmp.db);
    const dump = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => JSON.stringify(db.prepare(`SELECT * FROM ${String(r["name"])}`).all()))
      .join("\n");
    db.close();
    expect(dump).not.toContain(SENTINEL);
    expect(JSON.stringify(es)).not.toContain(SENTINEL);
    expect(messages.join("\n")).not.toContain(SENTINEL);
    expect(logs.join("\n")).not.toContain(SENTINEL);
    expect(logs.some((l) => l.includes("provider stream failed: boom [REDACTED]"))).toBe(true);
  });
});


it("records unresponsive cancellation as one unknown outcome and discards all late state and usage", async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const blocked = scriptedAdapter("openai_compatible", { hung: async function* () {
    entered(); await pending;
    yield { type: "text_delta", text: "LATE_RESPONSE_MUST_NOT_APPEAR" };
    yield { type: "usage", inputTokens: 500, outputTokens: 500 };
    yield { type: "finish", reason: "stop" };
  } }, [{ modelId: "hung", displayName: "Unresponsive fixture", capabilities: { streaming: "supported" } }]);
  const { service, uow } = make([blocked.adapter]);
  const s = await create(service); await upsert(service, conn(CLOUD_ID));
  await service.handle("models.probe", { connectionId: CLOUD_ID });
  await service.handle("session.setModel", { sessionId: s.id, model: { connectionId: CLOUD_ID, modelId: "hung" }, fallback: null });
  const { runId } = await service.handle("chat.send", { sessionId: s.id, text: "Bounded response fixture" }) as { runId: string };
  try {
    await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(Error("fixture did not enter inference")), 500))]);
    expect(await service.handle("chat.cancel", { sessionId: s.id, runId })).toEqual({ cancelled: true });
    let settled = false;
    await Promise.race([service.settled(runId).then(() => { settled = true; }), new Promise(resolve => setTimeout(resolve, 400))]);
    expect(settled, "unresponsive provider must not retain a running session indefinitely").toBe(true);
    const before = await events(service, s.id);
    expect(before.filter(event => event.payload.kind === "model.stream_failed")).toHaveLength(1);
    expect(before.at(-1)?.payload).toMatchObject({ kind: "model.stream_failed", code: "UNKNOWN_OUTCOME", runId });
    expect(before.filter(event => event.payload.kind === "model.usage")).toHaveLength(1);
    expect(before.some(event => event.payload.kind === "model.stream_finished")).toBe(false);
    expect(textOf(before)).not.toContain("LATE_RESPONSE_MUST_NOT_APPEAR");
    const usage = uow.read(tx => tx.models.getUsage(runId));
    expect(usage).toMatchObject({ inputTokens: null, outputTokens: null, costMicroUsd: null, finishReason: "error", usedFallback: false });
    expect(service.getSession(s.id).status).toBe("active");
    release(); await new Promise(resolve => setTimeout(resolve, 20));
    expect(await events(service, s.id)).toEqual(before);
    expect(uow.read(tx => tx.models.getUsage(runId))).toEqual(usage);
    expect(blocked.calls).toHaveLength(1);
  } finally { release(); await service.settled(runId); }
});

it("redacts unknown authorization-style Gemini key shapes from diagnostics",()=>{
 const value="AQ."+"fixture_value_".repeat(4),vault=new CredentialVault();expect(vault.redact("Provider diagnostic: "+value)).not.toContain(value);
});

 it("uses a portable sampling schema for file selection and pins the saved plan in workflow context", async()=>{
 const seen: unknown[]=[];
 const adapter:ProviderAdapter={kind:"openai_compatible",listModels:async()=>[{modelId:"a",displayName:"a",capabilities:{}}],async *stream(_ctx,request){seen.push(request);yield {type:"text_delta",text:seen.length===1?"# Python Pong plan\nUse tkinter and verify scoring.":'{"paths":["pong.py"]}'};yield {type:"finish",reason:"stop"};}};
 const {service}=make([adapter]);await upsert(service,conn(CLOUD_ID));await service.handle("models.probe",{connectionId:CLOUD_ID});const session=await create(service,"PLAN");
 await service.handle("session.setModel",{sessionId:session.id,model:{connectionId:CLOUD_ID,modelId:"a"},fallback:null});await send(service,session.id,"Plan Pong");
 await service.handle("session.setMode",{sessionId:session.id,mode:"CODE",expectedPolicyVersion:0});const pin=service.workflowModel(session.id);
 const result=await service.workflowInfer({sessionId:session.id,modelDigest:pin.modelDigest,planRevisionId:null,taskId:null,phase:"plan",projectScope:true,packet:{instruction:"create pong game in python",candidates:["README.md"],activePath:null,files:[]},maxOutputTokens:2048,maxContextBytes:32768},new AbortController().signal);
 expect(JSON.parse(result.text)).toEqual({paths:["pong.py"]});
 expect(seen[1]).toMatchObject({responseFormat:{type:"object",properties:{paths:{type:"array",items:{type:"string"},maxItems:8}},additionalProperties:false},maxOutputTokens:2048});
 expect(JSON.stringify(seen[1])).toContain("Use tkinter and verify scoring.");
 });

it('keeps saved plan context after history eviction and an actual SQLite/runtime reopen',async()=>{
 const seen:Array<readonly {role:string;content:string}[]>=[];
 const adapter:ProviderAdapter={kind:'openai_compatible',listModels:async()=>[{modelId:'a',displayName:'a',capabilities:{}}],async *stream(_ctx,request){seen.push(request.messages);yield{type:'text_delta',text:seen.length===1?'# Original plan\nCreate pong.py and verify controls.':'Short answer'};yield{type:'finish',reason:'stop'};}};
 let fixture=make([adapter]);await upsert(fixture.service,conn(CLOUD_ID));await fixture.service.handle('models.probe',{connectionId:CLOUD_ID});const session=await create(fixture.service,'PLAN');await fixture.service.handle('session.setModel',{sessionId:session.id,model:{connectionId:CLOUD_ID,modelId:'a'},fallback:null});
 await send(fixture.service,session.id,'Plan Pong');for(let i=0;i<CONTEXT_MAX_TURNS+1;i++)await send(fixture.service,session.id,'Follow-up '+i);
 expect(seen.at(-1)!.some(m=>m.role==='assistant'&&m.content.startsWith('# Original plan'))).toBe(false);
 expect(seen.at(-1)!.some(m=>m.content.includes('"markdown":"# Original plan'))).toBe(true);
 await fixture.service.dispose();fixture.uow.close();cleanups.splice(-2);
 fixture=make([adapter]);await send(fixture.service,session.id,'What file is in my saved plan?');
 expect(seen.at(-1)!.some(m=>m.content.includes('"markdown":"# Original plan'))).toBe(true);
 const other=await create(fixture.service,'PLAN');await fixture.service.handle('session.setModel',{sessionId:other.id,model:{connectionId:CLOUD_ID,modelId:'a'},fallback:null});await send(fixture.service,other.id,'Different task');expect(JSON.stringify(seen.at(-1))).not.toContain('Original plan');
});

it('refuses registered credentials in chat and workflow prompts before provider dispatch or user-message persistence',async()=>{const seen:unknown[]=[];const adapter:ProviderAdapter={kind:'openai_compatible',listModels:async()=>[{modelId:'a',displayName:'a',capabilities:{}}],async *stream(_ctx,request){seen.push(request);yield{type:'finish',reason:'stop'};}};const {service,vault}=make([adapter]);await upsert(service,conn(CLOUD_ID));await service.handle('models.probe',{connectionId:CLOUD_ID});const session=await create(service,'CODE');await service.handle('session.setModel',{sessionId:session.id,model:{connectionId:CLOUD_ID,modelId:'a'},fallback:null});const credential='fixture-private-credential-not-a-provider-key';vault.provide(CLOUD_ID,credential);await expect(service.handle('chat.send',{sessionId:session.id,text:credential})).rejects.toMatchObject({code:'POLICY_DENIED'});const pin=service.workflowModel(session.id);await expect(service.workflowInfer({sessionId:session.id,modelDigest:pin.modelDigest,planRevisionId:null,taskId:null,phase:'plan',packet:{files:[],instruction:credential},maxOutputTokens:256,maxContextBytes:32768},new AbortController().signal)).rejects.toMatchObject({code:'POLICY_DENIED'});expect(seen).toEqual([]);expect((await events(service,session.id)).some(e=>e.payload.kind==='chat.user_message')).toBe(false);});

it.each([false,true])('tool chat advertises actual tool availability (%s) without claiming unmediated execution',async available=>{
 const seen:string[]=[];const provider=scriptedAdapter('openai_compatible',{m:(_attempt,request)=>{seen.push(String(request.messages[0]!.content));return ok('complete');}},[{modelId:'m',displayName:'m',capabilities:{streaming:'supported',toolCalling:'supported'}}]);
 const tools:RuntimeToolGateway={definitions:()=>available?[{name:'mcp__example__read',description:'read',inputSchema:{type:'object'}}]:[],call:async()=>{throw Error('No execution was authorized in this prompt test');}};
 const {service}=make([provider.adapter],[],tools);await upsert(service,conn(CLOUD_ID));await service.handle('models.probe',{connectionId:CLOUD_ID});const session=await create(service);await service.handle('session.setModel',{sessionId:session.id,model:{connectionId:CLOUD_ID,modelId:'m'},fallback:null});await send(service,session.id);
 expect(seen[0]).toContain(available?'Request provided MCP tools':'No tool execution');if(available)expect(seen[0]).toContain('broker');
});
