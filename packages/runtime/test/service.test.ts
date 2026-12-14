import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Event, type Session } from "@agent-studio/contracts";
import { FakeModel, fakeResponse } from "../src/adapters/fake-model.js";
import { FakeBroker } from "../src/adapters/fake-broker.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { DomainError } from "../src/domain/errors.js";
import type { ModelProvider, ModelRequest } from "../src/ports/index.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
let prefix = 100;
const opened: Array<{ uow: SqliteUnitOfWork; service: RuntimeService }> = [];

function make(model: ModelProvider = new FakeModel()) {
  const ids = seqIds(++prefix);
  const uow = SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids });
  const service = new RuntimeService({allowTestModels:true, uow, clock: fixedClock(), ids, model });
  opened.push({ uow, service });
  return { uow, service };
}

beforeEach(() => (tmp = tempDir()));
afterEach(async () => {
  for (const o of opened.splice(0)) {
    await o.service.dispose();
    o.uow.close();
  }
  tmp.cleanup();
});

async function errCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `non-domain: ${String(e)}`;
  }
  return "no error";
}

const create = (s: RuntimeService, mode = "PLAN", ws = "ws") =>
  s.handle("session.create", { workspaceId: ws, mode, policy: "MANUAL" }) as Promise<Session>;

describe("RuntimeService session methods", () => {
  it("create/get/list round-trip with contract validation", async () => {
    const { service } = make();
    const a = await create(service);
    const b = await create(service, "CODE");
    await create(service, "PLAN", "other");
    expect(await service.handle("session.get", { sessionId: a.id })).toEqual(a);
    // Newest first (review R-04).
    expect(((await service.handle("session.list", { workspaceId: "ws" })) as Session[]).map((s) => s.id)).toEqual([b.id, a.id]);
  });

  it("keeps the latest open session ahead of more than 1,000 newer closed sessions", async () => {
    const { uow, service } = make();
    const open = await create(service);
    const ids = seqIds(900);
    uow.write(({ sessions }) => {
      for (let i = 0; i < 1_100; i++) {
        sessions.insert({ ...open, id: ids.uuid(), status: "closed", createdAt: "2026-12-09T00:00:00.000Z" });
      }
    });

    const listed = (await service.handle("session.list", { workspaceId: open.workspaceId })) as Session[];
    expect(listed[0]).toEqual(open);
    expect(listed[1]?.status).toBe("closed");
    expect(listed.length).toBeLessThan(1_000);
  });

  it("setMode/setPolicy bump policyVersion; stale expected version -> CONFLICT; unknown -> NOT_FOUND", async () => {
    const { service } = make();
    const s = await create(service);
    const m = (await service.handle("session.setMode", { sessionId: s.id, mode: "REVIEWER", expectedPolicyVersion: 0 })) as Session;
    expect(m).toMatchObject({ mode: "REVIEWER", policyVersion: 1 });
    const p = (await service.handle("session.setPolicy", { sessionId: s.id, policy: "AUTO", expectedPolicyVersion: 1 })) as Session;
    expect(p).toMatchObject({ mode: "REVIEWER", policy: "AUTO", policyVersion: 2 });
    expect(await errCode(service.handle("session.setMode", { sessionId: s.id, mode: "CODE", expectedPolicyVersion: 1 }))).toBe("CONFLICT");
    expect(await errCode(service.handle("session.get", { sessionId: "00000000-0000-4000-8000-00000000dead" }))).toBe("NOT_FOUND");
    const kinds = ((await service.handle("events.replay", { sessionId: s.id, afterSeq: 0, limit: 100 })) as Event[]).map((e) => e.payload.kind);
    expect(kinds).toEqual(["session.created", "session.mode_changed", "session.policy_changed"]);
  });

  it("rejects unknown methods and invalid params with INVALID_MESSAGE", async () => {
    const { service } = make();
    expect(await errCode(service.handle("session.delete", {}))).toBe("INVALID_MESSAGE");
    expect(await errCode(service.handle("__proto__", {}))).toBe("INVALID_MESSAGE");
    expect(await errCode(service.handle("session.create", { workspaceId: "", mode: "PLAN", policy: "MANUAL" }))).toBe("INVALID_MESSAGE");
    expect(await errCode(service.handle("session.create", { workspaceId: "w", mode: "GOD", policy: "MANUAL" }))).toBe("INVALID_MESSAGE");
    expect(await errCode(service.handle("session.create", { workspaceId: "w", mode: "PLAN", policy: "MANUAL", extra: 1 }))).toBe(
      "INVALID_MESSAGE",
    );
  });

  it("notifies only after commit, in seq order, and never for rolled-back changes", async () => {
    const { uow, service } = make();
    const seen: Array<{ seq: number; visible: boolean }> = [];
    service.subscribe((e) => {
      // The owner's fresh read starts its own transaction, which requires the write to have finished.
      const visible = uow.read((tx) => tx.events.replay(e.sessionId, e.seq - 1, 1)).some((x) => x.id === e.id);
      seen.push({ seq: e.seq, visible });
    });
    const s = await create(service);
    await service.handle("session.setMode", { sessionId: s.id, mode: "CODE", expectedPolicyVersion: 0 });
    const before = seen.length;
    expect(await errCode(service.handle("session.setMode", { sessionId: s.id, mode: "PLAN", expectedPolicyVersion: 0 }))).toBe("CONFLICT");
    expect(seen.length).toBe(before);
    expect(seen).toEqual([
      { seq: 1, visible: true },
      { seq: 2, visible: true },
    ]);
  });
});

describe("chat streaming", () => {
  it("persists user_message, stream_started, ordered deltas and finished; each delta committed then notified", async () => {
    const { service } = make(new FakeModel({ chunkSize: 4 }));
    const s = await create(service, "CODE");
    const notified: Event[] = [];
    service.subscribe((e) => notified.push(e));
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "hello world" })) as { runId: string };
    await service.settled(runId);

    const events = (await service.handle("events.replay", { sessionId: s.id, afterSeq: 1, limit: 1000 })) as Event[];
    events.forEach((e) => Event.parse(e));
    expect(notified).toEqual(events);
    const kinds = events.map((e) => e.payload.kind);
    expect(kinds[0]).toBe("chat.user_message");
    expect(kinds[1]).toBe("model.stream_started");
    expect(kinds.at(-1)).toBe("model.stream_finished");
    const deltas = events.filter((e) => e.payload.kind === "model.text_delta");
    const expected = fakeResponse({ text: "hello world", mode: "CODE" });
    expect(deltas.map((e) => (e.payload.kind === "model.text_delta" ? e.payload.text : "")).join("")).toBe(expected);
    expect(deltas.map((e) => (e.payload.kind === "model.text_delta" ? e.payload.index : -1))).toEqual(deltas.map((_, i) => i));
    expect(events.at(-1)?.payload).toEqual({ kind: "model.stream_finished", runId, outputChars: expected.length });
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 2));
    expect(((await service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("active");
  });

  it("chat.cancel aborts the stream and records model.stream_cancelled", async () => {
    const { service } = make(new FakeModel({ chunkSize: 1, delayMs: 20 }));
    const s = await create(service);
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "a long enough message" })) as { runId: string };
    expect(await errCode(service.handle("chat.send", { sessionId: s.id, text: "again" }))).toBe("CONFLICT");
    await new Promise((r) => setTimeout(r, 70));
    expect(await service.handle("chat.cancel", { sessionId: s.id, runId })).toEqual({ cancelled: true });
    await service.settled(runId);
    expect(await service.handle("chat.cancel", { sessionId: s.id, runId })).toEqual({ cancelled: false });
    const events = (await service.handle("events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 })) as Event[];
    expect(events.at(-1)?.payload).toEqual({ kind: "model.stream_cancelled", runId });
    expect(events.filter((e) => e.payload.kind === "model.stream_finished")).toEqual([]);
    expect(((await service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("active");
  });

  it("pins the run to mode+policyVersion at start even if the mode changes mid-run", async () => {
    const requests: ModelRequest[] = [];
    const inner = new FakeModel({ chunkSize: 2, delayMs: 10 });
    const spy: ModelProvider = {
      providerId: inner.providerId,
      modelId: inner.modelId,
      stream: (req, signal) => {
        requests.push(req);
        return inner.stream(req, signal);
      },
    };
    const { service } = make(spy);
    const s = await create(service, "PLAN");
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "pin me" })) as { runId: string };
    const changed = (await service.handle("session.setMode", { sessionId: s.id, mode: "CODE", expectedPolicyVersion: 0 })) as Session;
    expect(changed).toMatchObject({ mode: "CODE", policyVersion: 1, status: "running" });
    await service.settled(runId);
    expect(requests).toEqual([{ text: "pin me", mode: "PLAN", policyVersion: 0 }]);
    const events = (await service.handle("events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 })) as Event[];
    const started = events.find((e) => e.payload.kind === "model.stream_started");
    expect(started?.payload).toMatchObject({ mode: "PLAN", policyVersion: 0 });
    const text = events.flatMap((e) => (e.payload.kind === "model.text_delta" ? [e.payload.text] : [])).join("");
    expect(text).toBe(fakeResponse({ text: "pin me", mode: "PLAN" }));
  });

  it("records model.stream_failed when the provider fails", async () => {
    const { service } = make(new FakeModel({ chunkSize: 3, failAfterChunks: 2 }));
    const s = await create(service);
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "boom" })) as { runId: string };
    await service.settled(runId);
    const events = (await service.handle("events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 })) as Event[];
    expect(events.filter((e) => e.payload.kind === "model.text_delta")).toHaveLength(2);
    expect(events.at(-1)?.payload).toMatchObject({ kind: "model.stream_failed", runId, code: "PROVIDER_UNAVAILABLE" });
  });

  it("keeps six sessions gap-free across bounded concurrent waves and refuses overflow without mutation", async () => {
    const { service, uow } = make(new FakeModel({ chunkSize: 1, delayMs: 1 }));
    const sessions = await Promise.all(Array.from({ length: 6 }, () => create(service)));
    const first = sessions.slice(0, 4), second = sessions.slice(4);
    const runs = await Promise.all(first.map((session, i) => service.handle("chat.send", {sessionId:session.id,text:`msg ${i}`}))) as Array<{runId:string}>;
    expect(service.activeRunCount).toBe(4);
    for (const session of second) {
      const before = uow.read(tx => tx.events.replay(session.id, 0, 1000));
      expect(await errCode(service.handle("chat.send", {sessionId:session.id,text:"overflow"}))).toBe("BUDGET_EXCEEDED");
      expect(uow.read(tx => tx.events.replay(session.id, 0, 1000))).toEqual(before);
    }
    await Promise.all(first.map(session => service.handle("session.setPolicy", {sessionId:session.id,policy:"AUTO",expectedPolicyVersion:0})));
    await Promise.all(runs.map(run => service.settled(run.runId)));
    expect(service.activeRunCount).toBe(0);
    const remaining = await Promise.all(second.map((session, i) => service.handle("chat.send", {sessionId:session.id,text:`msg ${i+4}`}))) as Array<{runId:string}>;
    await Promise.all(second.map(session => service.handle("session.setPolicy", {sessionId:session.id,policy:"AUTO",expectedPolicyVersion:0})));
    await Promise.all(remaining.map(run => service.settled(run.runId)));
    for (const session of sessions) {
      const events = await service.handle("events.replay", {sessionId:session.id,afterSeq:0,limit:1000}) as Event[];
      expect(events.map(event => event.seq)).toEqual(events.map((_, i) => i+1));
      expect(events.at(-1)?.payload.kind).toBe("model.stream_finished");
    }
  });

  it("dispose cancels active runs and records the terminal event", async () => {
    const { service, uow } = make(new FakeModel({ chunkSize: 1, delayMs: 50 }));
    const s = await create(service);
    const { runId } = (await service.handle("chat.send", { sessionId: s.id, text: "long running" })) as { runId: string };
    await service.dispose();
    expect(service.activeRunCount).toBe(0);
    const last = uow.read((tx) => tx.events.replay(s.id, 0, 1000)).at(-1);
    expect(last?.payload).toEqual({ kind: "model.stream_cancelled", runId });
    expect(await errCode(service.handle("chat.send", { sessionId: s.id, text: "after" }))).toBe("INVALID_TRANSITION");
  });
});

describe("restart reconstruction", () => {
  it("reconstructs sessions and events after reopen and closes interrupted runs without resuming them", async () => {
    const first = make(new FakeModel({ chunkSize: 1, delayMs: 30 }));
    const s = await create(first.service);
    const { runId } = (await first.service.handle("chat.send", { sessionId: s.id, text: "crash during this" })) as { runId: string };
    await new Promise((r) => setTimeout(r, 80));
    // Simulated crash: the connection disappears mid-run; the run cannot record a terminal event.
    first.uow.close();
    await first.service.settled(runId);
    opened.splice(opened.indexOf(first), 1);

    const second = make();
    const before = (await second.service.handle("events.replay", { sessionId: s.id, afterSeq: 0, limit: 1000 })) as Event[];
    expect(before.at(-1)?.payload.kind).toBe("model.text_delta");
    expect(((await second.service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("running");

    expect(second.service.recover()).toBe(1);
    expect(second.service.recover()).toBe(0);
    const after = (await second.service.handle("events.replay", { sessionId: s.id, afterSeq: before.length, limit: 1000 })) as Event[];
    expect(after.map((e) => e.payload)).toEqual([
      { kind: "model.stream_failed", runId, code: "INTERNAL", message: "run interrupted by runtime restart; not resumed" },
    ]);
    expect(after[0]?.seq).toBe(before.length + 1);
    expect(((await second.service.handle("session.get", { sessionId: s.id })) as Session).status).toBe("active");
  });
});

describe("fake adapters", () => {
  it("fake model is deterministic and aborts with CANCELLED", async () => {
    const m = new FakeModel({ chunkSize: 3 });
    const collect = async (signal: AbortSignal) => {
      const out: string[] = [];
      for await (const d of m.stream({ text: "abc", mode: "PLAN", policyVersion: 0 }, signal)) out.push(d);
      return out;
    };
    const a = await collect(new AbortController().signal);
    expect(a).toEqual(await collect(new AbortController().signal));
    expect(a.join("")).toBe("[fake PLAN] abc");
    const ac = new AbortController();
    ac.abort();
    expect(await errCode(collect(ac.signal))).toBe("CANCELLED");
  });

  it("fake broker reports no strict execution and exposes no privileged operations", async () => {
    const b = new FakeBroker();
    expect(await b.capabilities()).toMatchObject({ fake: true, strictExecution: false });
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(b)).filter((n) => n !== "constructor");
    expect(methods).toEqual(["capabilities"]);
  });
});
