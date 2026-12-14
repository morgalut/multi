import { describe, expect, it, vi } from "vitest";
import { ModelInfo } from "@agent-studio/contracts";
import { BUILTIN_FAKE_CONNECTION, BUILTIN_FAKE_MODEL_ID, createFakeAdapter } from "../src/models/adapters/fake.js";
import { CredentialVault } from "../src/models/credentials.js";
import { ProviderError } from "../src/models/errors.js";
import {
  GATEWAY_LIMITS,
  ModelGateway,
  backoffDelayMs,
  capabilityVersion,
  computeCostMicroUsd,
  normalizeCapabilities,
  validateToolRequest,
  type GatewayEvent,
  type GatewayLimits,
  type GatewayRunInput,
} from "../src/models/gateway.js";
import { systemPrompt } from "../src/models/prompt.js";
import { AdapterRegistry } from "../src/models/registry.js";
import type { ChatMessage, HttpTransport, ProviderAdapter, ProviderEvent } from "../src/models/types.js";
import { CLOUD2_ID, CLOUD_ID, LOCAL_ID, conn, err, fakeScripts, ok, scriptedAdapter, target } from "./model-helpers.js";

const messages: ChatMessage[] = [
  { role: "system", content: systemPrompt("PLAN", 0) },
  { role: "user", content: "hi" },
];

function gateway(adapters: ProviderAdapter[], extra: { sleeps?: number[]; random?: () => number; limits?: Partial<GatewayLimits>; transport?: (c: unknown) => HttpTransport } = {}) {
  const sleeps = extra.sleeps ?? [];
  return new ModelGateway({
    registry: new AdapterRegistry(adapters),
    vault: new CredentialVault(),
    random: extra.random ?? (() => 0.5),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...(extra.limits ? { limits: extra.limits } : {}),
    ...(extra.transport ? { transport: extra.transport as (c: unknown) => HttpTransport } : {}),
  });
}

async function run(g: ModelGateway, input: Partial<GatewayRunInput> & Pick<GatewayRunInput, "primary">, signal = new AbortController().signal) {
  const events: GatewayEvent[] = [];
  const outcome = await g.run({ fallback: null, messages, ...input }, signal, (e) => events.push(e));
  const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
  return { outcome, events, text };
}

const fake = (m: string) => target(BUILTIN_FAKE_CONNECTION, m);
const fakeWithScripts = () => createFakeAdapter({ scripts: fakeScripts() });

describe("tool-capable model requests", () => {
  it("can disable gateway retries when each orchestration attempt owns a separate reservation", async () => {
    const provider = scriptedAdapter("openai_compatible", { unstable: () => err("RATE_LIMITED", true) });
    const g = gateway([provider.adapter]);
    const { outcome, events } = await run(g, { primary: target(conn(CLOUD_ID), "unstable"), maxRetries: 0 });
    expect(outcome.kind).toBe("failed");
    expect(provider.calls).toHaveLength(1);
    expect(events.some(e => e.type === "retry")).toBe(false);
  });
  it("passes approved definitions with a bounded output cap only to a verified tool-capable model", async () => {
    const provider = scriptedAdapter("openai_compatible", { tools: () => ok("done") }, [
      { modelId: "tools", displayName: "Tools", capabilities: { streaming: "supported", toolCalling: "supported" } },
    ]);
    const g = gateway([provider.adapter]);
    const connection = conn(CLOUD_ID);
    const [info] = await g.probe(connection, "2026-12-09T00:00:00.000Z");
    const primary = { ...target(connection, "tools"), info: info! };
    const tools = [{ name: "mcp__repo__read", description: "Read", inputSchema: { type: "object" } }];
    const { outcome } = await run(g, { primary, tools, maxOutputTokens: 32 });
    expect(outcome.kind).toBe("finished");
    expect(provider.calls[0]!.request).toMatchObject({ tools, maxOutputTokens: 32 });
    provider.calls.length = 0;
    const blocked = await run(g, { primary: target(connection, "tools"), tools });
    expect(blocked.outcome).toMatchObject({ kind: "failed", code: "CAPABILITY_UNSUPPORTED" });
    expect(provider.calls).toEqual([]);
  });
});

describe("fake provider replay fixtures", () => {
  it("reassembles fragmented text and merges partial usage reports", async () => {
    const { outcome, text, events } = await run(gateway([fakeWithScripts()]), { primary: fake("fake-script-fragmented") });
    expect(text).toBe("Hello, world 😀!");
    expect(events.every((e) => e.type === "text")).toBe(true);
    expect(outcome).toMatchObject({ kind: "finished", finishReason: "stop", outputChars: text.length });
    // Built-in fake has no pricing: cost is unknown (null), never 0.
    expect(outcome.usage).toEqual({ inputTokens: 12, outputTokens: 5, costMicroUsd: null, billing: "local" });
  });

  it("records malformed tool calls as invalid and never executes anything", async () => {
    const { outcome, events } = await run(gateway([fakeWithScripts()]), { primary: fake("fake-script-tool-calls") });
    const tools = events.filter((e) => e.type === "tool_request");
    expect(tools).toEqual([
      { type: "tool_request", toolCallId: "call_1", name: "read_file", argumentsJson: '{"path": "src/a.ts", ', valid: false, error: "arguments are not valid JSON" },
      { type: "tool_request", toolCallId: "call_2", name: "read_file", argumentsJson: '["src/a.ts"]', valid: false, error: "arguments are not a JSON object" },
      { type: "tool_request", toolCallId: "call_3", name: "read_file", argumentsJson: '{"path": "src/a.ts"}', valid: true, error: null },
    ]);
    expect(outcome).toMatchObject({ kind: "finished", finishReason: "tool_calls" });
  });

  it("the default fake model reproduces the Stage 01 output and never uses the network", async () => {
    let touched = 0;
    const spy: HttpTransport = {
      request: () => {
        touched++;
        return Promise.reject(new Error("no"));
      },
    };
    const adapter = createFakeAdapter({ chunkSize: 3 });
    const chunks: string[] = [];
    for await (const ev of adapter.stream({ connection: BUILTIN_FAKE_CONNECTION, http: spy }, { modelId: BUILTIN_FAKE_MODEL_ID, messages: [{ role: "system", content: systemPrompt("CODE", 4) }, { role: "user", content: "abc" }], maxOutputTokens: 10 }, new AbortController().signal)) {
      if (ev.type === "text_delta") chunks.push(ev.text);
      else expect(ev).toEqual({ type: "finish", reason: "stop" });
    }
    expect(chunks.join("")).toBe("[fake CODE] abc");
    await adapter.listModels({ connection: BUILTIN_FAKE_CONNECTION, http: spy }, new AbortController().signal);
    for await (const _ of adapter.stream({ connection: BUILTIN_FAKE_CONNECTION, http: spy }, { modelId: "fake-script-x", messages, maxOutputTokens: 1 }, new AbortController().signal)) void _;
    expect(touched).toBe(0);
  });

  it("cancellation mid-stream ends the run as cancelled", async () => {
    const ac = new AbortController();
    const g = new ModelGateway({ registry: new AdapterRegistry([fakeWithScripts()]), vault: new CredentialVault() });
    setTimeout(() => ac.abort(), 50);
    const { outcome, text } = await run(g, { primary: fake("fake-script-slow") }, ac.signal);
    expect(outcome.kind).toBe("cancelled");
    expect(outcome.finishReason).toBe("cancelled");
    expect(text.startsWith("one ")).toBe(true);
    expect(text).not.toContain("never");
  });

  it("a stream that ends without finish fails instead of looking complete", async () => {
    const { outcome } = await run(gateway([fakeWithScripts()]), { primary: fake("fake-script-no-finish") });
    // Missing terminal evidence after dispatch is ambiguous, not a safe availability retry.
    expect(outcome).toMatchObject({ kind: "failed", code: "UNKNOWN_OUTCOME", finishReason: "error" });
  });

  it("an error after partial output is never retried", async () => {
    const sleeps: number[] = [];
    const { outcome, events, text } = await run(gateway([fakeWithScripts()], { sleeps }), { primary: fake("fake-script-error-after-output") });
    expect(text).toBe("Partial ans");
    expect(events.some((e) => e.type === "retry")).toBe(false);
    expect(sleeps).toEqual([]);
    expect(outcome).toMatchObject({ kind: "failed", code: "PROVIDER_UNAVAILABLE" });
  });

  it("429 on every attempt: two retries honoring Retry-After, then RATE_LIMITED", async () => {
    const sleeps: number[] = [];
    const { outcome, events } = await run(gateway([fakeWithScripts()], { sleeps }), { primary: fake("fake-script-rate-limited") });
    expect(events.filter((e) => e.type === "retry")).toEqual([
      { type: "retry", attempt: 1, delayMs: 1000, code: "RATE_LIMITED" },
      { type: "retry", attempt: 2, delayMs: 1000, code: "RATE_LIMITED" },
    ]);
    expect(sleeps).toEqual([1000, 1000]);
    expect(outcome).toMatchObject({ kind: "failed", code: "RATE_LIMITED" });
  });
});

describe("retries", () => {
  it("429 then success emits one model.retry and finishes", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { m: (n) => (n === 1 ? err("RATE_LIMITED", true, 1500) : ok("fine")) });
    const sleeps: number[] = [];
    const { outcome, events, text } = await run(gateway([adapter], { sleeps }), { primary: target(conn(CLOUD_ID), "m") });
    expect(events[0]).toEqual({ type: "retry", attempt: 1, delayMs: 1500, code: "RATE_LIMITED" });
    expect(text).toBe("fine");
    expect(outcome.kind).toBe("finished");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1500]);
  });

  it("500 exhausted: full-jitter exponential backoff, at most 2 retries, then stream failure", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { m: () => err("PROVIDER_UNAVAILABLE", true) });
    const sleeps: number[] = [];
    const { outcome } = await run(gateway([adapter], { sleeps, random: () => 0.5 }), { primary: target(conn(CLOUD_ID), "m") });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([250, 500]); // 0.5 * 500, 0.5 * 1000
    expect(outcome).toMatchObject({ kind: "failed", code: "PROVIDER_UNAVAILABLE", message: "PROVIDER_UNAVAILABLE from provider" });
  });

  it("retries a thrown retryable transport error; never retries non-retryable 4xx-style failures", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", {
      flaky: (n) => {
        if (n === 1) throw new ProviderError("PROVIDER_UNAVAILABLE", "network error (ECONNRESET)", true);
        return ok("x");
      },
      bad: () => err("INVALID_MESSAGE", false),
    });
    const g = gateway([adapter]);
    expect((await run(g, { primary: target(conn(CLOUD_ID), "flaky") })).outcome.kind).toBe("finished");
    expect((await run(g, { primary: target(conn(CLOUD_ID), "bad") })).outcome).toMatchObject({ kind: "failed", code: "INVALID_MESSAGE" });
    expect(calls.filter((c) => c.modelId === "bad")).toHaveLength(1);
  });

  it("does not wait for a Retry-After above the cap", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { m: () => err("RATE_LIMITED", true, 10 * 60_000) });
    const { outcome, events } = await run(gateway([adapter]), { primary: target(conn(CLOUD_ID), "m") });
    expect(events).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(outcome.code).toBe("RATE_LIMITED");
  });

  it("backoff formula", () => {
    const limits = GATEWAY_LIMITS;
    expect(backoffDelayMs(1, null, () => 0.999, limits)).toBe(499);
    expect(backoffDelayMs(2, null, () => 0.999, limits)).toBe(999);
    expect(backoffDelayMs(10, null, () => 0.999, limits)).toBe(7992);
    expect(backoffDelayMs(1, 3000, () => 0, limits)).toBe(3000);
    expect(backoffDelayMs(1, 30_001, () => 0, limits)).toBeNull();
  });
});

describe("fallback", () => {
  it("uses an explicitly configured fallback after the primary fails before output; records the reason", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { down: () => err("PROVIDER_UNAVAILABLE", false), up: () => ok("from fallback") });
    const fb = target(conn(CLOUD2_ID, { billing: "free_quota" }), "up");
    const { outcome, events, text } = await run(gateway([adapter]), { primary: target(conn(CLOUD_ID), "down"), fallback: fb });
    expect(events[0]).toEqual({ type: "fallback", target: fb, reason: "PROVIDER_UNAVAILABLE" });
    expect(text).toBe("from fallback");
    expect(outcome).toMatchObject({ kind: "finished", usedFallback: true });
    expect(outcome.usage.billing).toBe("free_quota");
    expect(calls.map((c) => c.connectionId)).toEqual([CLOUD_ID, CLOUD2_ID]);
  });

  it("never falls back from local_only to cloud_allowed", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { down: () => err("PROVIDER_UNAVAILABLE", false), up: () => ok("cloud") });
    const local = conn(LOCAL_ID, { baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], dataPolicy: "local_only", billing: "local" });
    const { outcome, events } = await run(gateway([adapter]), { primary: target(local, "down"), fallback: target(conn(CLOUD_ID), "up") });
    expect(events).toEqual([]);
    expect(outcome).toMatchObject({ kind: "failed", usedFallback: false });
    expect(calls.map((c) => c.connectionId)).toEqual([LOCAL_ID]);
  });

  it("does not fall back on policy failures or after partial output", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", {
      denied: () => err("EGRESS_DENIED", false),
      partial: () => [{ type: "text_delta", text: "half" }, ...err("PROVIDER_UNAVAILABLE", true)],
      up: () => ok("x"),
    });
    const g = gateway([adapter]);
    const fb = target(conn(CLOUD2_ID), "up");
    expect((await run(g, { primary: target(conn(CLOUD_ID), "denied"), fallback: fb })).outcome.usedFallback).toBe(false);
    expect((await run(g, { primary: target(conn(CLOUD_ID), "partial"), fallback: fb })).outcome.usedFallback).toBe(false);
    expect(calls.some((c) => c.modelId === "up")).toBe(false);
  });
});

describe("accounting and bounds", () => {
  it("computes cost only from connection pricing (rounded up), else null", async () => {
    const priced = conn(CLOUD_ID, { kind: "fake", baseUrl: null, allowedHosts: [], pricing: { inputPerMTok: 3_000_000, outputPerMTok: 15_000_000 } });
    const g = gateway([fakeWithScripts()]);
    const { outcome } = await run(g, { primary: target(priced, "fake-script-usage") });
    // 1200 * $3/MTok + 345 * $15/MTok = $0.0036 + $0.005175 = 8775 micro-USD
    expect(outcome.usage).toEqual({ inputTokens: 1200, outputTokens: 345, costMicroUsd: 8775, billing: "metered" });
    expect(computeCostMicroUsd(null, 1200, 345)).toBeNull();
    expect(computeCostMicroUsd({ inputPerMTok: 1, outputPerMTok: 1 }, null, 10)).toBeNull();
    expect(computeCostMicroUsd({ inputPerMTok: 1, outputPerMTok: 1 }, 1, 0)).toBe(1);
    const { outcome: unknown } = await run(g, { primary: fake(BUILTIN_FAKE_MODEL_ID) });
    expect(unknown.usage).toEqual({ inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "local" });
  });

  it("caps output characters with finish reason length", async () => {
    const { adapter } = scriptedAdapter("openai_compatible", { m: () => [{ type: "text_delta", text: "abcdef" }, { type: "text_delta", text: "ghij" }, { type: "finish", reason: "stop" }] });
    const { outcome, text } = await run(gateway([adapter], { limits: { maxOutputChars: 8 } }), { primary: target(conn(CLOUD_ID), "m") });
    expect(text).toBe("abcdefgh");
    expect(outcome).toMatchObject({ kind: "finished", finishReason: "length", outputChars: 8 });
  });

  it("requests at most min(gateway cap, model max) output tokens", async () => {
    const { adapter, calls } = scriptedAdapter("openai_compatible", { m: () => ok("x") });
    const g = gateway([adapter]);
    await run(g, { primary: target(conn(CLOUD_ID), "m") });
    const t = target(conn(CLOUD_ID), "m");
    const info = { connectionId: CLOUD_ID, modelId: "m", displayName: "m", capabilities: normalizeCapabilities({ maxOutputTokens: 100 }), capabilityVersion: "0".repeat(64), probedAt: "2026-12-09T00:00:00.000Z" };
    await run(g, { primary: { ...t, info } });
    expect(calls.map((c) => c.request.maxOutputTokens)).toEqual([GATEWAY_LIMITS.maxOutputTokens, 100]);
  });

  it("bounds tool arguments and requires a JSON object and a sane name", () => {
    const base = { type: "tool_request" as const, id: "1", name: "x", valid: true, error: null };
    expect(validateToolRequest({ ...base, argumentsJson: `{"a":"${"z".repeat(100)}"}` }, 50)).toMatchObject({ valid: false, error: "arguments exceed 50 characters (truncated)" });
    expect(validateToolRequest({ ...base, argumentsJson: "null" }, 50)).toMatchObject({ valid: false });
    expect(validateToolRequest({ ...base, name: "rm -rf", argumentsJson: "{}" }, 50)).toMatchObject({ valid: false, error: "invalid tool name" });
    expect(validateToolRequest({ ...base, argumentsJson: "{}", valid: false, error: "bad fragment" }, 50)).toMatchObject({ valid: false, error: "bad fragment" });
    expect(validateToolRequest({ ...base, argumentsJson: '{"k":1}' }, 50)).toMatchObject({ valid: true, error: null });
  });
});

describe("capability probe", () => {
  it("normalizes tri-state capabilities (missing => unknown) and pins a stable sha256 version", async () => {
    const { adapter } = scriptedAdapter("openai_compatible", {}, [
      { modelId: "listed-only", displayName: "Listed", capabilities: {} },
      { modelId: "rich", displayName: "", capabilities: { streaming: "supported", toolCalling: "maybe" as never, contextTokens: 128_000, maxOutputTokens: -1 } },
      { modelId: "bad id with spaces", displayName: "x", capabilities: {} },
      { modelId: "rich", displayName: "dup", capabilities: {} },
    ]);
    const infos = await gateway([adapter]).probe(conn(CLOUD_ID), "2026-12-09T00:00:00.000Z");
    infos.forEach((i) => ModelInfo.parse(i));
    expect(infos.map((i) => i.modelId)).toEqual(["listed-only", "rich"]);
    expect(infos[0]?.capabilities).toEqual({ streaming: "unknown", toolCalling: "unknown", structuredOutput: "unknown", cancellation: "unknown", contextTokens: null, maxOutputTokens: null });
    expect(infos[1]?.capabilities).toMatchObject({ streaming: "supported", toolCalling: "unknown", contextTokens: 128_000, maxOutputTokens: null });
    expect(infos[1]?.displayName).toBe("rich");
    expect(infos[0]?.capabilityVersion).toBe(capabilityVersion("listed-only", infos[0]!.capabilities));
    expect(infos[0]?.capabilityVersion).toMatch(/^[0-9a-f]{64}$/);
    // Key order does not change the version.
    const caps = infos[1]!.capabilities;
    const reordered = Object.fromEntries(Object.entries(caps).reverse()) as typeof caps;
    expect(capabilityVersion("rich", reordered)).toBe(infos[1]?.capabilityVersion);
  });

  it("probe failures surface as redacted DomainErrors", async () => {
    const adapter: ProviderAdapter = {
      kind: "openai_compatible",
      listModels: () => Promise.reject(new ProviderError("PROVIDER_UNAVAILABLE", "401: bad key sk-abcdefghijklmnop")),
      stream: () => (async function* () {})(),
    };
    await expect(gateway([adapter]).probe(conn(CLOUD_ID), "2026-12-09T00:00:00.000Z")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", message: "401: bad key [REDACTED]" });
  });

  it("an unknown provider kind is CAPABILITY_UNSUPPORTED", async () => {
    await expect(gateway([fakeWithScripts()]).probe(conn(CLOUD_ID, { kind: "gemini" }), "2026-12-09T00:00:00.000Z")).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED" });
  });
});

it('bounds abort-ignoring stream next/return and discards late output without retries or fallback',async()=>{
 vi.useFakeTimers();try{for(const late of ['resolve','reject']){let release!:(value:IteratorResult<ProviderEvent>)=>void,reject!:(error:Error)=>void,calls=0,returns=0;const adapter:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>{calls++;return{[Symbol.asyncIterator]:()=>({next:()=>new Promise((resolve,fail)=>{release=resolve;reject=fail;}),return:()=>{returns++;return new Promise(()=>{});}})};}};const g=gateway([adapter]),controller=new AbortController();let final:Awaited<ReturnType<typeof run>>|undefined;const done=run(g,{primary:fake('primary'),fallback:fake('explicit-fallback')},controller.signal).then(value=>{final=value;return value;});controller.abort();await vi.advanceTimersByTimeAsync(250);expect(final,'unresponsive iterator must not keep an aborted run pending').toBeDefined();const result=await done;expect(result.outcome).toMatchObject({kind:'failed',code:'UNKNOWN_OUTCOME',usedFallback:false,usage:{inputTokens:null,outputTokens:null,costMicroUsd:null}});expect(result.events).toEqual([]);if(late==='resolve')release({done:false,value:{type:'text_delta',text:'LATE'}});else reject(Error('late private failure'));await vi.advanceTimersByTimeAsync(0);expect(result.events).toEqual([]);expect(calls).toBe(1);expect(returns).toBe(1);}}finally{vi.useRealTimers();}
});
it('bounds a missing reply without caller cancellation and preserves cooperative cancellation usage',async()=>{
 vi.useFakeTimers();try{let calls=0;const never:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:()=>{calls++;return new Promise(()=>{});},return:()=>new Promise(()=>{})})})};const g=gateway([never],{limits:{streamTimeoutMs:10}});let final:Awaited<ReturnType<typeof run>>|undefined;const done=run(g,{primary:fake('primary'),fallback:fake('explicit-fallback')}).then(value=>{final=value;return value;});await vi.advanceTimersByTimeAsync(250);expect(final).toBeDefined();expect((await done).outcome).toMatchObject({kind:'failed',code:'UNKNOWN_OUTCOME',usedFallback:false,usage:{inputTokens:null,outputTokens:null,costMicroUsd:null}});expect(calls).toBe(1);
 let next=0;const cooperative:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>{if(++next===1){await new Promise(resolve=>setTimeout(resolve,5));return{done:false,value:{type:'usage',inputTokens:10,outputTokens:20}};}return{done:true,value:undefined};},return:()=>new Promise(()=>{})})})};const controller=new AbortController(),pending=run(gateway([cooperative]),{primary:fake('primary')},controller.signal);controller.abort();await vi.advanceTimersByTimeAsync(10);expect((await pending).outcome).toMatchObject({kind:'cancelled',usage:{inputTokens:10,outputTokens:20}});
 }finally{vi.useRealTimers();}
});
it('caps empty, usage and unknown async event loops without availability retries or fallback',async()=>{
 for(const kind of ['empty','usage','unknown']){let calls=0,returns=0;const adapter:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>{if(++calls>100)throw Error('test failsafe: stream cap was not applied');const value:ProviderEvent=kind==='empty'?{type:'text_delta',text:''}:kind==='usage'?{type:'usage',inputTokens:null,outputTokens:null}:{type:'unreviewed_future_event'} as unknown as ProviderEvent;return{done:false,value};},return:async()=>{returns++;return{done:true,value:undefined};}})})};const result=await run(gateway([adapter],{limits:{maxProviderEvents:8}}),{primary:fake('primary'),fallback:fake('explicit-fallback')});expect(result.outcome).toMatchObject({kind:'failed',code:'BUDGET_EXCEEDED',usedFallback:false});expect(result.events.some(e=>e.type==='retry'||e.type==='fallback')).toBe(false);expect(calls).toBe(8);expect(returns).toBe(1);}
});
it('bounds abort-ignoring listing and rejects excessive invalid listing work before inspection',async()=>{
 vi.useFakeTimers();try{let release!:(models:Awaited<ReturnType<ProviderAdapter['listModels']>>)=>void;const adapter:ProviderAdapter={kind:'fake',listModels:()=>new Promise(resolve=>{release=resolve;}),stream:()=>({async *[Symbol.asyncIterator](){yield{type:'finish',reason:'stop'};}})};const controller=new AbortController(),pending=gateway([adapter]).probe(BUILTIN_FAKE_CONNECTION,'2026-12-10T00:00:00.000Z',controller.signal);const failed=expect(pending).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});controller.abort();await vi.advanceTimersByTimeAsync(250);await failed;release([{modelId:'late-model',displayName:'Late',capabilities:{}}]);await vi.advanceTimersByTimeAsync(0);}finally{vi.useRealTimers();}
 let inspected=0;const excessive:ProviderAdapter={kind:'fake',listModels:async()=>Array.from({length:20},()=>({get modelId(){inspected++;return'';},displayName:'invalid',capabilities:{}})),stream:()=>({async *[Symbol.asyncIterator](){yield{type:'finish',reason:'stop'};}})};await expect(gateway([excessive],{limits:{maxProbeEntries:4}}).probe(BUILTIN_FAKE_CONNECTION,'2026-12-10T00:00:00.000Z')).rejects.toMatchObject({code:'BUDGET_EXCEEDED'});expect(inspected).toBe(0);
});
it('refuses expanded or invalid response/work limits',()=>{
 for(const streamTimeoutMs of [0,-1,Infinity,NaN,600001,1.5])expect(()=>gateway([],{limits:{streamTimeoutMs}})).toThrow();for(const maxProviderEvents of [0,65537,Infinity])expect(()=>gateway([],{limits:{maxProviderEvents}})).toThrow();for(const maxProbeEntries of [0,4097,Infinity])expect(()=>gateway([],{limits:{maxProbeEntries}})).toThrow();
});
it('does not turn an empty missing terminal into an explicitly configured availability fallback',async()=>{
 let calls=0;const empty:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>{calls++;return{done:true,value:undefined};}})})};const result=await run(gateway([empty]),{primary:fake('primary'),fallback:fake('explicit-fallback')});expect(result.outcome).toMatchObject({kind:'failed',code:'UNKNOWN_OUTCOME',usedFallback:false,usage:{inputTokens:null,outputTokens:null,costMicroUsd:null}});expect(calls).toBe(1);expect(result.events).toEqual([]);
});
it('does not initially dispatch stream/listing work when already aborted or cancelled during setup',async()=>{
 let listed=0,streamed=0,next=0;const adapter:ProviderAdapter={kind:'fake',listModels:async()=>{listed++;return[];},stream:()=>{streamed++;return{[Symbol.asyncIterator]:()=>({next:async()=>{next++;return{done:true,value:undefined};}})};}};const controller=new AbortController();controller.abort();const g=gateway([adapter]);await expect(g.probe(BUILTIN_FAKE_CONNECTION,'2026-12-10T00:00:00.000Z',controller.signal)).rejects.toMatchObject({code:'CANCELLED'});expect((await run(g,{primary:fake('primary')},controller.signal)).outcome.kind).toBe('cancelled');expect({listed,streamed,next}).toEqual({listed:0,streamed:0,next:0});
 const setupAbort=new AbortController();const setup:ProviderAdapter={...adapter,stream:()=>{setupAbort.abort();return{[Symbol.asyncIterator]:()=>({next:async()=>{next++;return{done:true,value:undefined};}})};}};expect((await run(gateway([setup]),{primary:fake('primary')},setupAbort.signal)).outcome.kind).toBe('cancelled');expect(next).toBe(0);
 const contextAbort=new AbortController(),listing:ProviderAdapter={...adapter,kind:'openai_compatible'};const probeGateway=gateway([listing],{transport:()=>{contextAbort.abort();return{request:async()=>{throw Error('no network');}};}});await expect(probeGateway.probe(conn(CLOUD_ID),'2026-12-10T00:00:00.000Z',contextAbort.signal)).rejects.toMatchObject({code:'CANCELLED'});expect(listed).toBe(0);
});
it('keeps whole-call cost unknown for partial zero usage without verified stream completion',async()=>{
 for(const ending of ['work-limit','local-length']){let calls=0;const adapter:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>{if(++calls>10)throw Error('test finite failsafe');return{done:false,value:ending==='local-length'&&calls>1?{type:'text_delta',text:'too long'}:{type:'usage',inputTokens:0,outputTokens:0}};},return:async()=>({done:true,value:undefined})})})};const primary=target({...BUILTIN_FAKE_CONNECTION,pricing:{inputPerMTok:100000,outputPerMTok:500000}},'primary');const result=await run(gateway([adapter],{limits:{maxProviderEvents:3,maxOutputChars:1}}),{primary,fallback:fake('explicit-fallback')});expect(result.outcome.usage).toMatchObject({inputTokens:0,outputTokens:0,costMicroUsd:null});expect(result.outcome.usedFallback).toBe(false);if(ending==='work-limit')expect(result.outcome).toMatchObject({kind:'failed',code:'BUDGET_EXCEEDED'});else expect(result.outcome.finishReason).toBe('length');}
});
it('discards a model catalogue that settles during cancellation grace instead of reporting success',async()=>{
 let release!:(models:Awaited<ReturnType<ProviderAdapter['listModels']>>)=>void;const adapter:ProviderAdapter={kind:'fake',listModels:()=>new Promise(resolve=>{release=resolve;}),stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>({done:true,value:undefined})})})};const controller=new AbortController(),pending=gateway([adapter]).probe(BUILTIN_FAKE_CONNECTION,'2026-12-10T00:00:00.000Z',controller.signal);const failed=expect(pending).rejects.toMatchObject({code:'CANCELLED'});controller.abort();release([{modelId:'late-model',displayName:'Late',capabilities:{}}]);await failed;
});
it('does not accept stream or catalogue success past an elapsed deadline before timer delivery',async()=>{
 vi.useFakeTimers();try{const stream:ProviderAdapter={kind:'fake',listModels:async()=>[],stream:()=>({[Symbol.asyncIterator]:()=>({next:async()=>{vi.setSystemTime(Date.now()+11);return{done:false,value:{type:'finish',reason:'stop'}};},return:async()=>({done:true,value:undefined})})})};expect((await run(gateway([stream],{limits:{streamTimeoutMs:10}}),{primary:fake('primary')})).outcome).toMatchObject({kind:'failed',code:'UNKNOWN_OUTCOME'});const listing:ProviderAdapter={...stream,listModels:async()=>{vi.setSystemTime(Date.now()+11);return[];}};await expect(gateway([listing],{limits:{probeTimeoutMs:10}}).probe(BUILTIN_FAKE_CONNECTION,'2026-12-10T00:00:00.000Z')).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});}finally{vi.useRealTimers();}
});
it('forwards the trusted structured-output hint without making it approval authority',async()=>{
 const provider=createFakeAdapter(),stream=vi.spyOn(provider,'stream'),g=gateway([provider]);
 const responseFormat={type:'object',properties:{edits:{type:'array'}},required:['edits']};
 await run(g,{primary:fake(BUILTIN_FAKE_MODEL_ID),responseFormat});
 expect(stream.mock.calls[0]?.[1]).toMatchObject({responseFormat});
});
