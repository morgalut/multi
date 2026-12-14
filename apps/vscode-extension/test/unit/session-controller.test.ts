import { afterEach, describe, expect, it } from "vitest";
import type { Event, EventPayload, RuntimeMethod, RuntimeParams, RuntimeResult, Session } from "@agent-studio/contracts";
import { performHandshake } from "../../src/handshake.js";
import { RpcClient, RpcRequestError, type RuntimeNotification, type RuntimeRequester } from "../../src/rpc-client.js";
import { SessionController, buildTranscript, findActiveRun, pickLatestSession, type RuntimeRpc } from "../../src/session-controller.js";
import { inProcessRuntime, tempDir, waitFor, type InProcessRuntime, type TempDir } from "./helpers.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const SID = uuid(1);

function mkSession(over: Partial<Session> = {}): Session {
  return { id: SID, workspaceId: "ws", mode: "PLAN", policy: "MANUAL", policyVersion: 0, status: "active", createdAt: "2026-12-08T12:00:00.000Z", ...over };
}

function mkEvent(seq: number, payload: EventPayload, sessionId = SID): Event {
  return { id: uuid(1000 + seq), sessionId, seq, traceId: uuid(9), timestamp: "2026-12-08T12:00:00.000Z", payload };
}

/** Scriptable fake runtime: answers requests from a handler and lets the test push notifications. */
class FakeRpc implements RuntimeRpc {
  readonly calls: Array<{ method: RuntimeMethod; params: unknown }> = [];
  private listener: ((n: RuntimeNotification) => void) | undefined;
  constructor(private readonly handler: (method: RuntimeMethod, params: unknown) => unknown) {}
  request<M extends RuntimeMethod>(method: M, params: RuntimeParams<M>): Promise<RuntimeResult<M>> {
    this.calls.push({ method, params });
    try {
      return Promise.resolve(this.handler(method, params) as RuntimeResult<M>);
    } catch (e) {
      return Promise.reject(e);
    }
  }
  onNotification(l: (n: RuntimeNotification) => void): () => void {
    this.listener = l;
    return () => (this.listener = undefined);
  }
  push(event: Event): void {
    this.listener?.({ method: "event.appended", event });
  }
}

/** Store of events that serves events.replay with a deliberately tiny page size (simulates size caps). */
function eventStore(events: Event[], pageSize = 2) {
  return (afterSeq: number) => events.filter((e) => e.seq > afterSeq).slice(0, pageSize);
}

describe("pure helpers", () => {
  it("retains redacted failures through token floods and clears only the view cache on a fresh session",async()=>{
    const rpc=new FakeRpc(method=>method==="session.list"?[mkSession()]:method==="session.create"?mkSession({id:uuid(2)}):[]);
    const c=new SessionController(rpc,"ws",{redact:text=>text.replaceAll("private-fixture-value","[REDACTED]")});
    await c.start();const runId=uuid(50);
    rpc.push(mkEvent(1,{kind:"model.stream_failed",runId,code:"PROVIDER_UNAVAILABLE",message:"private-fixture-value"}));
    for(let seq=2;seq<=1300;seq++)rpc.push(mkEvent(seq,{kind:"model.text_delta",runId,index:seq,text:"x"}));
    const base={runtime:{status:"ready" as const},modelLabel:"real fixture",model:null};
    const rows=c.viewState(base).activity;expect(rows).toHaveLength(1);expect(rows[0]?.status).toBe("error");expect(JSON.stringify(rows)).not.toContain("private-fixture-value");
    await c.replay();expect(c.viewState(base).activity).toEqual(rows);
    await c.newSession();expect(c.viewState(base).activity).toEqual([]);c.dispose();
  });
  it("pickLatestSession takes the first non-closed session in runtime order (resumable first, newest first)", () => {
    const a = mkSession({ id: uuid(1), createdAt: "2026-12-08T10:00:00.000Z" });
    const b = mkSession({ id: uuid(2), createdAt: "2026-12-08T11:00:00.000Z" });
    const c = mkSession({ id: uuid(3), createdAt: "2026-12-08T12:00:00.000Z", status: "closed" });
    expect(pickLatestSession([b, a, c])?.id).toBe(uuid(2));
    // Timestamp ties: the runtime breaks them by insertion order; the client must not re-sort by random UUIDs.
    const t1 = mkSession({ id: uuid(9), createdAt: "2026-12-08T12:00:00.000Z" });
    const t2 = mkSession({ id: uuid(5), createdAt: "2026-12-08T12:00:00.000Z" });
    expect(pickLatestSession([t2, t1])?.id).toBe(uuid(5));
    expect(pickLatestSession([c])).toBeUndefined();
    expect(pickLatestSession([])).toBeUndefined();
  });

  it("buildTranscript joins deltas per run and tracks terminal state", () => {
    const r = uuid(50);
    const events = [
      mkEvent(1, { kind: "session.created", session: mkSession() }),
      mkEvent(2, { kind: "chat.user_message", runId: r, text: "<b>hi</b>" }),
      mkEvent(3, { kind: "model.stream_started", runId: r, providerId: "fake", modelId: "m", mode: "PLAN", policyVersion: 0 }),
      mkEvent(4, { kind: "model.text_delta", runId: r, index: 0, text: "[fake PLAN] " }),
      mkEvent(5, { kind: "session.mode_changed", from: "PLAN", to: "CODE", policyVersion: 1 }),
      mkEvent(6, { kind: "model.text_delta", runId: r, index: 1, text: "<b>hi</b>" }),
    ];
    expect(findActiveRun(events)).toEqual({ runId: r, mode: "PLAN", policyVersion: 0 });
    const t = buildTranscript([...events, mkEvent(7, { kind: "model.stream_finished", runId: r, outputChars: 21 })]);
    expect(t).toEqual([
      { kind: "user", key: `u-${r}`, text: "<b>hi</b>" },
      { kind: "assistant", key: `a-${r}`, mode: "PLAN", policyVersion: 0, text: "[fake PLAN] <b>hi</b>", state: "finished" },
      { kind: "notice", key: "n-5", text: "Mode PLAN → CODE (policy v1)" },
    ]);
    expect(findActiveRun([...events, mkEvent(7, { kind: "model.stream_cancelled", runId: r })])).toBeNull();
  });
});

describe("SessionController with a scripted runtime", () => {
  it("bounds a growing replay, keeps its cursor untrusted, then resumes every persisted event",async()=>{
    const stored:Event[]=[],observed:number[]=[];let growing=true,reads=0;
    const rpc=new FakeRpc((method,raw)=>{
      if(method==="session.list")return [mkSession()];
      if(method==="events.replay") {if(++reads>8)throw Error("fixture fail-safe");if(growing)stored.push(mkEvent(stored.length+1,{kind:"chat.user_message",runId:uuid(70),text:"retained"}));return eventStore(stored,1)((raw as {afterSeq:number}).afterSeq);}
      throw Error(`unexpected ${method}`);
    });
    const c=new SessionController(rpc,"ws",{onEvent:event=>observed.push(event.seq),replayBudget:{maxPages:3,batchPages:1,maxBytes:4096,timeoutMs:1000}} as ConstructorParameters<typeof SessionController>[2]);
    await expect(c.start()).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});expect(reads).toBe(3);expect(c.session).toBeNull();expect(c.activeRun).toBeNull();
    await expect(c.send("must not dispatch")).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});expect(rpc.calls.some(call=>call.method==="chat.send")).toBe(false);
    const original=structuredClone(stored);growing=false;stored.push(mkEvent(4,{kind:"chat.user_message",runId:uuid(71),text:"remaining4"}),mkEvent(5,{kind:"chat.user_message",runId:uuid(71),text:"remaining5"}));
    await c.replay();expect(c.session?.id).toBe(SID);expect(observed).toEqual([1,2,3,4,5]);expect(stored.slice(0,3)).toEqual(original);expect(c.events.map(event=>event.seq)).toEqual([1,2,3,4,5]);c.dispose();
  });
  it("yields between replay batches rather than monopolizing a growing microtask stream",async()=>{
    const markers:string[]=[],events=[mkEvent(1,{kind:"session.created",session:mkSession()}),mkEvent(2,{kind:"session.mode_changed",from:"PLAN",to:"CODE",policyVersion:1})];
    const rpc=new FakeRpc((method,raw)=>{if(method==="session.list")return [mkSession()];markers.push("page");return eventStore(events,1)((raw as {afterSeq:number}).afterSeq);});
    const c=new SessionController(rpc,"ws",{replayBudget:{maxPages:4,batchPages:1,maxBytes:4096,timeoutMs:1000}} as ConstructorParameters<typeof SessionController>[2]);
    const timer=setTimeout(()=>markers.push("yield"),0);await c.start();clearTimeout(timer);expect(markers.indexOf("yield")).toBeGreaterThan(0);expect(markers.indexOf("yield")).toBeLessThan(markers.lastIndexOf("page"));c.dispose();
  });
  it("creates a PLAN/MANUAL session when the workspace has none", async () => {
    const created = mkSession();
    const events = [mkEvent(1, { kind: "session.created", session: created })];
    const rpc = new FakeRpc((m, p) => {
      if (m === "session.list") return [];
      if (m === "session.create") return created;
      if (m === "events.replay") return eventStore(events)((p as { afterSeq: number }).afterSeq);
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    expect(rpc.calls[1]).toEqual({ method: "session.create", params: { workspaceId: "ws", mode: "PLAN", policy: "MANUAL" } });
    expect(c.session).toEqual(created);
    expect(c.events.map((e) => e.seq)).toEqual([1]);
  });

  it("resumes the latest session and restores all events across size-capped pages", async () => {
    const s = mkSession({ mode: "CODE", policyVersion: 1 });
    const events: Event[] = [mkEvent(1, { kind: "session.created", session: mkSession() }), mkEvent(2, { kind: "session.mode_changed", from: "PLAN", to: "CODE", policyVersion: 1 })];
    for (let i = 3; i <= 9; i++) events.push(mkEvent(i, { kind: "log", level: "info", message: `m${i}` }));
    const rpc = new FakeRpc((m, p) => {
      // Runtime contract: resumable first, newest first.
      if (m === "session.list") return [s, mkSession({ id: uuid(77), createdAt: "2026-01-01T00:00:00.000Z" })];
      if (m === "events.replay") return eventStore(events, 2)((p as { afterSeq: number }).afterSeq);
      throw new Error(m);
    });
    const seen: number[] = [];
    const c = new SessionController(rpc, "ws", { onEvent: (e) => seen.push(e.seq) });
    await c.start();
    expect(c.session?.id).toBe(SID);
    expect(c.session?.mode).toBe("CODE");
    expect(c.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const afterSeqs = rpc.calls.filter((x) => x.method === "events.replay").map((x) => (x.params as { afterSeq: number }).afterSeq);
    expect(afterSeqs).toEqual([0, 2, 4, 6, 8, 9]);
  });

  it("dedupes live notifications by seq, ignores other sessions and repairs gaps by replay", async () => {
    const events: Event[] = [mkEvent(1, { kind: "session.created", session: mkSession() })];
    const rpc = new FakeRpc((m, p) => {
      if (m === "session.list") return [mkSession()];
      if (m === "events.replay") return eventStore(events, 1000)((p as { afterSeq: number }).afterSeq);
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    const e2 = mkEvent(2, { kind: "log", level: "info", message: "two" });
    events.push(e2);
    rpc.push(e2);
    rpc.push(e2); // duplicate
    rpc.push(mkEvent(3, { kind: "log", level: "info", message: "x" }, uuid(2))); // other session
    expect(c.events.map((e) => e.seq)).toEqual([1, 2]);
    // seq 3 and 4 committed, only 4 delivered -> gap -> replay fetches 3 and 4.
    const e3 = mkEvent(3, { kind: "log", level: "info", message: "three" });
    const e4 = mkEvent(4, { kind: "log", level: "info", message: "four" });
    events.push(e3, e4);
    rpc.push(e4);
    await waitFor(() => c.events.length === 4);
    rpc.push(e3); // late duplicate after repair
    expect(c.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
  });

  it("bounds retained event memory and marks the view when older durable history is omitted", async () => {
    const rpc = new FakeRpc((m) => {
      if (m === "session.list") return [mkSession()];
      if (m === "events.replay") return [];
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    rpc.push(mkEvent(1, { kind: "session.created", session: mkSession() }));
    for (let seq = 2; seq <= 600; seq++) rpc.push(mkEvent(seq, { kind: "log", level: "info", message: `event-${seq}` }));
    expect(c.events).toHaveLength(512);
    expect(c.events[0]?.seq).toBe(89);
    expect(c.viewState({ runtime: { status: "ready" }, modelLabel: "fake", model: null }).historyWindowed).toBe(true);
  });

  it("keeps active-run state after the start event leaves the transcript window", async () => {
    const rpc = new FakeRpc((m) => {
      if (m === "session.list") return [mkSession()];
      if (m === "events.replay") return [];
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    const runId = uuid(88);
    rpc.push(mkEvent(1, { kind: "model.stream_started", runId, providerId: "fake", modelId: "m", mode: "PLAN", policyVersion: 0 }));
    for (let seq = 2; seq <= 600; seq++) rpc.push(mkEvent(seq, { kind: "log", level: "info", message: "x" }));
    expect(c.events[0]?.seq).toBe(89);
    expect(c.activeRun).toEqual({ runId, mode: "PLAN", policyVersion: 0 });
  });

  it("keeps the complete active answer when raw streamed events leave the memory window", async () => {
    const rpc = new FakeRpc(m => m === "session.list" ? [mkSession()] : []);
    const c = new SessionController(rpc, "ws"); await c.start();
    const runId = uuid(81);
    rpc.push(mkEvent(1, { kind: "chat.user_message", runId, text: "question" }));
    rpc.push(mkEvent(2, { kind: "model.stream_started", runId, providerId: "fake", modelId: "fixture", mode: "PLAN", policyVersion: 0 }));
    for (let index = 0; index < 1500; index++) rpc.push(mkEvent(index + 3, { kind: "model.text_delta", runId, index, text: "a" }));
    const base = { runtime: { status: "ready" as const }, modelLabel: "fake", model: null };
    expect(c.events.length).toBeLessThanOrEqual(512);
    expect(c.activeRun?.runId).toBe(runId);
    expect(c.viewState(base).transcript.find(e => e.kind === "assistant")).toMatchObject({ text: "a".repeat(1500), state: "streaming" });
    rpc.push(mkEvent(1503, { kind: "model.stream_finished", runId, outputChars: 1500 }));
    expect(c.activeRun).toBeNull();
    expect(c.viewState(base).transcript.find(e => e.kind === "assistant")).toMatchObject({ text: "a".repeat(1500), state: "finished" });
    c.dispose();
  });

  it("caps retained event bytes as well as event count", async () => {
    const rpc = new FakeRpc(m => m === "session.list" ? [mkSession()] : []);
    const c = new SessionController(rpc, "ws"); await c.start();
    for (let seq = 1; seq <= 150; seq++) rpc.push(mkEvent(seq, { kind: "log", level: "info", message: "x".repeat(16000) }));
    expect(JSON.stringify(c.events).length).toBeLessThan(1100000);
    expect(c.viewState({ runtime: { status: "ready" }, modelLabel: "fake", model: null }).historyWindowed).toBe(true);
    c.dispose();
  });

  it("bounds completed display turns independently of raw event retention and releases them on disposal", async () => {
    const rpc = new FakeRpc(m => m === "session.list" ? [mkSession()] : []);
    const c = new SessionController(rpc, "ws"); await c.start(); let seq = 0;
    for (let n = 0; n < 200; n++) {
      const runId = uuid(100 + n);
      rpc.push(mkEvent(++seq, { kind: "chat.user_message", runId, text: `q${n}` + "u".repeat(1000) }));
      rpc.push(mkEvent(++seq, { kind: "model.stream_started", runId, providerId: "fake", modelId: "fixture", mode: "PLAN", policyVersion: 0 }));
      rpc.push(mkEvent(++seq, { kind: "model.text_delta", runId, index: 0, text: "a".repeat(1000) }));
      rpc.push(mkEvent(++seq, { kind: "model.stream_finished", runId, outputChars: 1000 }));
    }
    const base = { runtime: { status: "ready" as const }, modelLabel: "fake", model: null }, view = c.viewState(base);
    expect(view.historyWindowed).toBe(true); expect(view.transcript.length).toBeLessThan(400);
    expect(JSON.stringify(view.transcript).length).toBeLessThan(280000);
    expect(view.transcript.at(-1)).toMatchObject({ kind: "assistant", text: "a".repeat(1000), state: "finished" });
    c.dispose(); expect(c.events).toEqual([]); expect(c.viewState(base).transcript).toEqual([]);
  });

  it("does not refill disposed session memory when a pending replay response arrives", async () => {
    let release!: (events: Event[]) => void;
    const page = new Promise<Event[]>(resolve => { release = resolve; });
    const rpc = new FakeRpc(m => m === "session.list" ? [mkSession()] : page);
    const c = new SessionController(rpc, "ws");
    const starting = c.start(); await new Promise(resolve => setTimeout(resolve, 0));
    c.dispose(); release([mkEvent(1, { kind: "chat.user_message", runId: uuid(87), text: "late replay" })]);
    await starting;
    expect(c.events).toEqual([]);
    expect(c.viewState({ runtime: { status: "stopped" }, modelLabel: "fake", model: null }).transcript).toEqual([]);
  });

  it("setMode sends expectedPolicyVersion and retries once after CONFLICT", async () => {
    let version = 3;
    let failNext = true;
    const rpc = new FakeRpc((m, p) => {
      if (m === "session.list") return [mkSession()];
      if (m === "events.replay") return [];
      if (m === "session.get") return mkSession({ policyVersion: version });
      if (m === "session.setMode") {
        const q = p as RuntimeParams<"session.setMode">;
        if (failNext) {
          failNext = false;
          throw new RpcRequestError("remote", "CONFLICT", "stale", m);
        }
        expect(q.expectedPolicyVersion).toBe(version);
        version++;
        return mkSession({ mode: q.mode, policyVersion: version });
      }
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    const s = await c.setMode("REVIEWER");
    expect(s).toMatchObject({ mode: "REVIEWER", policyVersion: 4 });
    expect(rpc.calls.filter((x) => x.method === "session.setMode").map((x) => (x.params as { expectedPolicyVersion: number }).expectedPolicyVersion)).toEqual([0, 3]);
    // No-op when already in that mode: no request.
    const before = rpc.calls.length;
    await c.setMode("REVIEWER");
    expect(rpc.calls.length).toBe(before);
  });
  it.each(["mode-PLAN","policy-AUTO","toggle-policy"] as const)("pins %s intent to its original session across conflict/success responses",async operation=>{
    for(const response of ["conflict","success"] as const){
      const original=mkSession({mode:"CODE"}),replacement=mkSession({id:uuid(2),mode:"CODE"});let resolve!:(value:Session)=>void,reject!:(error:Error)=>void,dispatches=0;
      const pending=new Promise<Session>((yes,no)=>{resolve=yes;reject=no;});
      const rpc=new FakeRpc((method,raw)=>{if(method==="session.list")return [original];if(method==="events.replay")return [];if(method==="session.create")return replacement;if(method==="session.get")return {...original,policyVersion:1};if(method==="session.setMode"||method==="session.setPolicy"){if(++dispatches===1)return pending;const p=raw as {mode?:Session["mode"];policy?:Session["policy"]};return {...replacement,mode:p.mode??replacement.mode,policy:p.policy??replacement.policy,policyVersion:2};}throw Error(method);});
      const c=new SessionController(rpc,"ws");await c.start();
      const work=operation==="mode-PLAN"?c.setMode("PLAN"):operation==="policy-AUTO"?c.setPolicy("AUTO"):c.togglePolicy();const refusal=expect(work).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});
      await c.newSession();if(response==="conflict")reject(new RpcRequestError("remote","CONFLICT","old scope conflict",operation));else resolve({...original,mode:operation==="mode-PLAN"?"PLAN":"CODE",policy:operation==="mode-PLAN"?"MANUAL":"AUTO",policyVersion:1});
      await refusal;expect(dispatches).toBe(1);expect(rpc.calls.some(call=>call.method==="session.get")).toBe(false);expect(c.session).toEqual(replacement);c.dispose();
    }
  });
  it.each(["replay-epoch","disposed"] as const)("does not report mode applied after %s invalidates its scope",async invalidation=>{
    const original=mkSession({mode:"CODE"});let resolve!:(value:Session)=>void;const pending=new Promise<Session>(yes=>{resolve=yes;});
    const rpc=new FakeRpc(method=>method==="session.list"?[original]:method==="events.replay"?[]:pending);const c=new SessionController(rpc,"ws");await c.start();const work=c.setMode("PLAN"),refusal=expect(work).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});
    if(invalidation==="disposed")c.dispose();else await c.start();resolve({...original,mode:"PLAN",policyVersion:1});await refusal;expect(rpc.calls.filter(call=>call.method==="session.setMode")).toHaveLength(1);c.dispose();
  });

  it("does not report an old-session model response as an applied binding",async()=>{
    const original=mkSession(),replacement=mkSession({id:uuid(2)});let resolve!:(value:unknown)=>void;const pending=new Promise(yes=>{resolve=yes;});
    const rpc=new FakeRpc(method=>method==="session.list"?[original]:method==="events.replay"?[]:method==="session.create"?replacement:null);
    let modelDispatches=0;const models={request:async(method:string)=>{if(method==="session.setModel"){modelDispatches++;return pending;}return null;}} as RuntimeRequester;
    const c=new SessionController(rpc,"ws",{models});await c.start();const work=c.setModel({connectionId:uuid(3),modelId:"local"},null),refusal=expect(work).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});
    await c.newSession();resolve({connectionId:uuid(3),modelId:"local",providerKind:"ollama",capabilityVersion:"a".repeat(64),billing:"local",dataPolicy:"local_only",fallback:null});await refusal;expect(c.session).toEqual(replacement);expect(c.binding).toBeNull();expect(modelDispatches).toBe(1);c.dispose();
  });

  it("refuses a new session while a run is active", async () => {
    const r = uuid(60);
    const events = [
      mkEvent(1, { kind: "session.created", session: mkSession() }),
      mkEvent(2, { kind: "chat.user_message", runId: r, text: "x" }),
      mkEvent(3, { kind: "model.stream_started", runId: r, providerId: "fake", modelId: "m", mode: "PLAN", policyVersion: 0 }),
    ];
    const rpc = new FakeRpc((m, p) => {
      if (m === "session.list") return [mkSession({ status: "running" })];
      if (m === "events.replay") return eventStore(events, 1000)((p as { afterSeq: number }).afterSeq);
      throw new Error(m);
    });
    const c = new SessionController(rpc, "ws");
    await c.start();
    expect(c.activeRun?.runId).toBe(r);
    await expect(c.newSession()).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
  });
});

describe("SessionController against the real runtime (in-process, real SQLite file)", () => {
  let tmp: TempDir;
  const runtimes: InProcessRuntime[] = [];
  afterEach(async () => {
    for (const r of runtimes.splice(0)) await r.shutdown();
    tmp?.cleanup();
  });

  async function connect(): Promise<{ rpc: RpcClient; c: SessionController }> {
    const rt = inProcessRuntime(tmp.db);
    runtimes.push(rt);
    await performHandshake(rt.transport, { peer: { name: "t", build: "0" } });
    const rpc = new RpcClient(rt.transport);
    const c = new SessionController(rpc, "ws-key");
    await c.start();
    return { rpc, c };
  }

  it("mode/policy changes bump policyVersion, chat streams to finished, a run is pinned to its starting mode, and a reconnect restores the same events", async () => {
    tmp = tempDir();
    const { c } = await connect();
    const sid = c.session?.id;
    expect(c.session).toMatchObject({ mode: "PLAN", policy: "MANUAL", policyVersion: 0 });
    await c.setMode("CODE");
    await c.togglePolicy();
    expect(c.session).toMatchObject({ mode: "CODE", policy: "AUTO", policyVersion: 2 });

    const { runId } = await c.send("hello");
    await waitFor(() => c.activeRun !== null || c.events.some((e) => e.payload.kind === "model.stream_finished"));
    await c.setMode("REVIEWER"); // during (or right after) the run
    await waitFor(() => c.events.some((e) => e.payload.kind === "model.stream_finished"));
    const transcript = buildTranscript(c.events);
    const answer = transcript.find((t) => t.kind === "assistant");
    expect(answer).toMatchObject({ kind: "assistant", key: `a-${runId}`, mode: "CODE", policyVersion: 2, state: "finished", text: "[fake CODE] hello" });
    const seqs = c.events.map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));

    // Reconnect (new runtime process equivalent on the same DB): same session, same events, no duplicates.
    const ids = c.events.map((e) => e.id);
    await runtimes.splice(0)[0]?.shutdown();
    const second = await connect();
    expect(second.c.session?.id).toBe(sid);
    expect(second.c.events.map((e) => e.id)).toEqual(ids);
    expect(second.c.session).toMatchObject({ mode: "REVIEWER", policy: "AUTO", policyVersion: 3, status: "active" });
  });

  it("R-04: after a restart it resumes the newest open session beyond the 1,000-row and byte limits, with closed sessions and timestamp ties", async () => {
    tmp = tempDir();
    const rt = inProcessRuntime(tmp.db);
    runtimes.push(rt);
    await performHandshake(rt.transport, { peer: { name: "t", build: "0" } });
    const rpc = new RpcClient(rt.transport);
    const created: Session[] = [];
    // Real clock: most of these share a millisecond timestamp with neighbours (ties).
    for (let i = 0; i < 1100; i++) created.push(await rpc.request("session.create", { workspaceId: "ws-key", mode: "PLAN", policy: "MANUAL" }));
    rt.uow.write((tx) => {
      for (const s of created.slice(-3)) tx.sessions.update({ ...s, status: "closed" });
    });
    const tied = created.filter((s) => s.createdAt === created.at(-4)!.createdAt).length;
    await runtimes.splice(0)[0]?.shutdown();

    const { c } = await connect();
    expect(c.session?.id, `newest open session (shares its timestamp with ${tied - 1} others)`).toBe(created.at(-4)!.id);
  }, 60_000);
});
it("projects context activity into live and replayed transcripts instead of dropping it", async () => {
  const s = mkSession(), events = [mkEvent(1, { kind: "session.created", session: s }), mkEvent(2, { kind: "context.refused", operation: "context.pack", code: "BUDGET_EXCEEDED" })];
  const rpc = new FakeRpc((m, p) => { if (m === "session.list") return [s]; if (m === "events.replay") return eventStore(events)((p as { afterSeq: number }).afterSeq); throw Error(m); });
  const c = new SessionController(rpc, "ws");
  try {
    await c.start();
    expect(c.viewState({ runtime: { status: "ready" }, modelLabel: "fake", model: null }).transcript).toEqual([expect.objectContaining({ kind: "notice", text: expect.stringContaining("cannot be silently truncated") })]);
    const next = mkEvent(3, { kind: "context.cache_cleared", invalidatedReads: 2 }); events.push(next); rpc.push(next);
    expect(c.viewState({ runtime: { status: "ready" }, modelLabel: "fake", model: null }).transcript.at(-1)).toMatchObject({ kind: "notice", text: expect.stringContaining("2 entries") });
  } finally { c.dispose(); }
});

it.each(["ollama","fake"] as const)("new session preserves only a real selected model: %s",async(providerKind)=>{
 const binding={connectionId:uuid(3),modelId:"fixture",providerKind,capabilityVersion:"a".repeat(64),billing:"local",dataPolicy:"local_only",fallback:null};
 const replacement=mkSession({id:uuid(2)}),rpc=new FakeRpc(method=>method==="session.list"?[mkSession()]:method==="session.create"?replacement:[]);
 const selected:string[]=[];const models={request:async(method:string,p:{sessionId:string})=>{if(method==="session.setModel"){selected.push(p.sessionId);return binding;}return p.sessionId===SID?binding:null;}} as RuntimeRequester;
 const c=new SessionController(rpc,"ws",{models});await c.start();await c.newSession();expect(selected).toEqual(providerKind==="fake"?[]:[replacement.id]);expect(c.binding).toEqual(providerKind==="fake"?null:binding);c.dispose();
});

describe("saved conversation selection", () => {
  it("reopens an existing session through the same runtime event replay", async () => {
    const first=mkSession(), older=mkSession({id:uuid(82),mode:"REVIEWER"});
    const rpc=new FakeRpc(method=>method==="session.list"?[first,older]:method==="session.get"?older:[]);
    const controller=new SessionController(rpc,"ws");await controller.start();
    expect(await controller.savedSessions()).toEqual([first,older]);
    await controller.openSavedSession(older.id);
    expect(controller.session).toEqual(older);
    expect(rpc.calls.filter(call=>call.method==="session.create")).toHaveLength(0);
    controller.dispose();
  });
  it.each([mkSession({workspaceId:"foreign"}),mkSession({status:"closed"})])("refuses unavailable sessions without replacing the current one",async target=>{
    const first=mkSession();const rpc=new FakeRpc(method=>method==="session.list"?[first]:method==="session.get"?target:[]);
    const controller=new SessionController(rpc,"ws");await controller.start();
    await expect(controller.openSavedSession(target.id)).rejects.toMatchObject({code:"POLICY_DENIED"});
    expect(controller.session).toEqual(first);controller.dispose();
  });
  it("rejects a selection returned after the conversation changed",async()=>{
    const first=mkSession(), replacement=mkSession({id:uuid(83)});
    let resolve!: (value:Session)=>void;
    const delayed=new Promise<Session>(done=>{resolve=done;});
    const rpc=new FakeRpc(method=>method==="session.list"?[first]:method==="session.get"?delayed:method==="session.create"?replacement:[]);
    const controller=new SessionController(rpc,"ws");await controller.start();
    const selected=controller.openSavedSession(uuid(84));const refused=expect(selected).rejects.toMatchObject({code:"UNKNOWN_OUTCOME"});
    await controller.newSession();resolve(mkSession({id:uuid(84)}));await refused;
    expect(controller.session).toEqual(replacement);controller.dispose();
  });
});
