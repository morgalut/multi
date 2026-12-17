import { describe, expect, it } from "vitest";
import {WorkflowCodeOutputV2JsonSchema,WorkflowCodeOutputV3JsonSchema,workflowCodeOutputV3JsonSchemaFor} from "@agent-studio/contracts";
import type { ProviderKind } from "@agent-studio/contracts";
import { DomainError, isDomainError } from "../../src/domain/errors.js";
import { remoteAdapters } from "../../src/models/adapters/remote.js";
import type { CredentialPlacement, ProviderAdapter } from "../../src/models/types.js";
import { FakeTransport, REQUEST, collect, connectionFor, fixtureResponses, loadFixtures } from "./provider-harness.js";

type RemoteKind = Exclude<ProviderKind, "fake">;
const adapter = (kind: RemoteKind): ProviderAdapter => {
  const a = remoteAdapters.find((x) => x.kind === kind);
  if (!a) throw new Error(`missing adapter ${kind}`);
  return a;
};
const fixture = (kind: RemoteKind, name: string) => {
  const f = loadFixtures(kind).find((x) => x.name === name);
  if (!f) throw new Error(`missing fixture ${kind}/${name}`);
  return f;
};

const FORBIDDEN_HEADERS = ["authorization", "proxy-authorization", "x-api-key", "x-goog-api-key", "api-key", "cookie"];

interface Expected {
  streamUrl: string;
  listUrl: string;
  credential: CredentialPlacement;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const EXPECTED: Record<RemoteKind, Expected> = {
  openai_compatible: {
    streamUrl: "https://api.openai.example/v1/chat/completions",
    listUrl: "https://api.openai.example/v1/models",
    credential: { kind: "bearer" },
    body: {
      model: "test-model",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Say hi" },
      ],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 256,
    },
  },
  openrouter: {
    streamUrl: "https://openrouter.example/api/v1/chat/completions",
    listUrl: "https://openrouter.example/api/v1/models",
    credential: { kind: "bearer" },
    body: {
      model: "test-model",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Say hi" },
      ],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 256,
    },
  },
  ollama: {
    streamUrl: "http://127.0.0.1:11434/api/chat",
    listUrl: "http://127.0.0.1:11434/api/tags",
    credential: { kind: "none" },
    body: {
      model: "test-model",
      messages: [
        { role: "system", content: "You are terse." },
        { role: "user", content: "Say hi" },
      ],
      stream: true,
      options: { num_predict: 256 },
    },
  },
  anthropic: {
    streamUrl: "https://api.anthropic.example/v1/messages",
    listUrl: "https://api.anthropic.example/v1/models?limit=1000",
    credential: { kind: "header", name: "x-api-key" },
    headers: { "anthropic-version": "2023-06-01" },
    body: {
      model: "test-model",
      max_tokens: 256,
      system: "You are terse.",
      messages: [{ role: "user", content: "Say hi" }],
      stream: true,
    },
  },
  gemini: {
    streamUrl: "https://generativelanguage.example/v1beta/models/test-model:streamGenerateContent?alt=sse",
    listUrl: "https://generativelanguage.example/v1beta/models?pageSize=1000",
    credential: { kind: "header", name: "x-goog-api-key" },
    body: {
      contents: [{ role: "user", parts: [{ text: "Say hi" }] }],
      systemInstruction: { parts: [{ text: "You are terse." }] },
      generationConfig: { maxOutputTokens: 256 },
    },
  },
};

describe.each(Object.keys(EXPECTED) as RemoteKind[])("request shape and boundaries: %s", (kind) => {
  const exp = EXPECTED[kind];
  const conn = connectionFor(kind);

  it("streams via ctx.http with the documented URL, body (incl. max output tokens) and credential placement only", async () => {
    const http = new FakeTransport(fixtureResponses(fixture(kind, "stream-text")));
    await collect(adapter(kind).stream({ connection: conn, http }, REQUEST, new AbortController().signal));
    expect(http.requests).toHaveLength(1);
    const req = http.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe(exp.streamUrl);
    expect(JSON.parse(req.body ?? "null")).toEqual(exp.body);
    expect(req.credential).toEqual(exp.credential);
    expect(req.timeoutMs).toBeGreaterThan(0);
    for (const [k, v] of Object.entries(exp.headers ?? {})) expect(req.headers[k]).toBe(v);
  });

  it("lists models via ctx.http and never sets authorization material itself", async () => {
    const http = new FakeTransport(fixtureResponses(fixture(kind, "list")));
    await adapter(kind).listModels({ connection: conn, http }, new AbortController().signal);
    expect(http.requests[0]?.method).toBe("GET");
    expect(http.requests[0]?.url).toBe(exp.listUrl);
    expect(http.requests[0]?.credential).toEqual(exp.credential);
    for (const req of http.requests) {
      for (const h of Object.keys(req.headers)) expect(FORBIDDEN_HEADERS).not.toContain(h.toLowerCase());
      expect(req.url).not.toMatch(/[?&](key|api_key|token)=/i);
    }
  });

  it("tolerates a trailing slash on the base URL", async () => {
    const http = new FakeTransport(fixtureResponses(fixture(kind, "stream-text")));
    const slashed = { ...conn, baseUrl: `${conn.baseUrl}/` };
    await collect(adapter(kind).stream({ connection: slashed, http }, REQUEST, new AbortController().signal));
    expect(http.requests[0]?.url).toBe(exp.streamUrl);
  });

  it("a connection without a base URL fails closed without any request", async () => {
    const http = new FakeTransport([]);
    const events = await collect(adapter(kind).stream({ connection: { ...conn, baseUrl: null }, http }, REQUEST, new AbortController().signal));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", retryable: false });
    expect(http.requests).toHaveLength(0);
  });

  it("an already-aborted signal throws CANCELLED and sends nothing", async () => {
    const http = new FakeTransport(fixtureResponses(fixture(kind, "stream-text")));
    const ac = new AbortController();
    ac.abort();
    const err = await collect(adapter(kind).stream({ connection: conn, http }, REQUEST, ac.signal)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isDomainError(err) && err.code).toBe("CANCELLED");
    expect(http.requests).toHaveLength(0);
  });

  it("aborting mid-stream throws CANCELLED after partial output and emits no terminal event", async () => {
    const ac = new AbortController();
    const http = new FakeTransport(fixtureResponses(fixture(kind, "stream-text"), true), (i) => {
      if (i === 40) ac.abort();
    });
    const seen: string[] = [];
    const err = await (async () => {
      for await (const e of adapter(kind).stream({ connection: conn, http }, REQUEST, ac.signal)) seen.push(e.type);
    })().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe("CANCELLED");
    expect(seen).not.toContain("finish");
    expect(seen).not.toContain("error");
  });

  it("transport failures before output become one retryable error event; message is bounded", async () => {
    const http = { request: async () => { throw new DomainError("PROVIDER_UNAVAILABLE", "connect ECONNREFUSED"); } };
    const events = await collect(adapter(kind).stream({ connection: conn, http }, REQUEST, new AbortController().signal));
    expect(events).toEqual([{ type: "error", code: "PROVIDER_UNAVAILABLE", message: "connect ECONNREFUSED", retryable: true, retryAfterMs: null }]);
  });

  it("egress denials from the transport are surfaced, not retried", async () => {
    const http = { request: async () => { throw new DomainError("EGRESS_DENIED", "host not allowed"); } };
    const events = await collect(adapter(kind).stream({ connection: conn, http }, REQUEST, new AbortController().signal));
    expect(events).toEqual([{ type: "error", code: "EGRESS_DENIED", message: "host not allowed", retryable: false, retryAfterMs: null }]);
  });

  it("a non-JSON error body is never echoed (only the status)", async () => {
    const http = new FakeTransport([{ status: 500, body: [new TextEncoder().encode("<html>secret request echo: Say hi</html>")] }]);
    const events = await collect(adapter(kind).stream({ connection: conn, http }, REQUEST, new AbortController().signal));
    expect(events).toEqual([{ type: "error", code: "PROVIDER_UNAVAILABLE", message: "HTTP 500", retryable: true, retryAfterMs: null }]);
  });

  it("a stream cut off before a finish is a single error event, retryable only without output", async () => {
    const f = fixture(kind, "stream-text");
    const first = fixtureResponses(f)[0]!;
    const all = Buffer.concat(first.body);
    const truncated = { ...first, body: [Uint8Array.from(all.subarray(0, Math.floor(all.length / 2)))] };
    const events = await collect(adapter(kind).stream({ connection: conn, http: new FakeTransport([truncated]) }, REQUEST, new AbortController().signal));
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "error", code: "PROVIDER_UNAVAILABLE" });
    const hadOutput = events.some((e) => e.type === "text_delta" || e.type === "tool_request");
    expect(last && last.type === "error" && last.retryable).toBe(!hadOutput);
  });
});

describe("provider-specific request details", () => {
  it("uses the supported completion allowance on the official OpenAI endpoint", async () => {
    const http = new FakeTransport(fixtureResponses(fixture("openai_compatible", "stream-text")));
    const conn = { ...connectionFor("openai_compatible"), baseUrl: "https://api.openai.com/v1" };
    await collect(adapter("openai_compatible").stream({ connection: conn, http }, { ...REQUEST, modelId: "gpt-6-luna" }, new AbortController().signal));
    const body = JSON.parse(http.requests[0]!.body!);
    expect(body.max_completion_tokens).toBe(REQUEST.maxOutputTokens);
    expect(body).not.toHaveProperty("max_tokens");
  });

  it("keeps compatible-server token syntax even for OpenAI-like model names", async () => {
    const http = new FakeTransport(fixtureResponses(fixture("openai_compatible", "stream-text")));
    await collect(adapter("openai_compatible").stream({ connection: connectionFor("openai_compatible"), http }, { ...REQUEST, modelId: "gpt-6-luna" }, new AbortController().signal));
    expect(JSON.parse(http.requests[0]!.body!)).toMatchObject({ max_tokens: REQUEST.maxOutputTokens });
    expect(JSON.parse(http.requests[0]!.body!)).not.toHaveProperty("max_completion_tokens");
  });

  it("ollama sends bearer only when the connection has a credential reference", async () => {
    const conn = { ...connectionFor("ollama"), credentialRef: "agentStudio.credential.00000000-0000-4000-8000-000000000001" };
    const http = new FakeTransport(fixtureResponses(fixture("ollama", "stream-text")));
    await collect(adapter("ollama").stream({ connection: conn, http }, REQUEST, new AbortController().signal));
    expect(http.requests[0]?.credential).toEqual({ kind: "bearer" });
  });

  it("gemini URL-encodes the model id path segment", async () => {
    const http = new FakeTransport(fixtureResponses(fixture("gemini", "stream-text")));
    await collect(adapter("gemini").stream({ connection: connectionFor("gemini"), http }, { ...REQUEST, modelId: "tuned/x y" }, new AbortController().signal));
    expect(http.requests[0]?.url).toBe("https://generativelanguage.example/v1beta/models/tuned%2Fx%20y:streamGenerateContent?alt=sse");
  });

  it("anthropic listing follows has_more pagination with after_id", async () => {
    const http = new FakeTransport(fixtureResponses(fixture("anthropic", "list-paginated")));
    const models = await adapter("anthropic").listModels({ connection: connectionFor("anthropic"), http }, new AbortController().signal);
    expect(http.requests.map((r) => r.url)).toEqual([
      "https://api.anthropic.example/v1/models?limit=1000",
      "https://api.anthropic.example/v1/models?limit=1000&after_id=claude-b",
    ]);
    expect(models.map((m) => m.modelId)).toEqual(["claude-a", "claude-b", "claude-c"]);
  });

  it("gemini listing follows nextPageToken pagination", async () => {
    const http = new FakeTransport(fixtureResponses(fixture("gemini", "list-paginated")));
    const models = await adapter("gemini").listModels({ connection: connectionFor("gemini"), http }, new AbortController().signal);
    expect(http.requests.map((r) => r.url)).toEqual([
      "https://generativelanguage.example/v1beta/models?pageSize=1000",
      "https://generativelanguage.example/v1beta/models?pageSize=1000&pageToken=tok%2B1",
    ]);
    expect(models.map((m) => m.modelId)).toEqual(["gemini-a", "gemini-b"]);
  });

  it("exports exactly the five remote adapters", () => {
    expect(remoteAdapters.map((a) => a.kind).sort()).toEqual(["anthropic", "gemini", "ollama", "openai_compatible", "openrouter"]);
  });
});

it('uses native structured JSON for trusted loopback Ollama workflow requests only',async()=>{
 const schema={type:'object',properties:{edits:{type:'array'}},required:['edits'],additionalProperties:false};
 const local=connectionFor('ollama'),http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));
 await collect(adapter('ollama').stream({connection:local,http},{...REQUEST,responseFormat:schema},new AbortController().signal));
 expect(JSON.parse(http.requests[0]!.body!)).toMatchObject({format:schema,think:false,options:{temperature:0,num_predict:REQUEST.maxOutputTokens}});
 const remote={...local,baseUrl:'https://ollama.com',allowedHosts:['ollama.com']},other=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));
 await collect(adapter('ollama').stream({connection:remote,http:other},{...REQUEST,responseFormat:schema},new AbortController().signal));
 expect(JSON.parse(other.requests[0]!.body!)).not.toHaveProperty('format');
});

it('uses native JSON mode for union schemas unsupported by the tested local Ollama code grammar, without another request',async()=>{
 const http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));
 await collect(adapter('ollama').stream({connection:connectionFor('ollama'),http},{...REQUEST,responseFormat:WorkflowCodeOutputV2JsonSchema},new AbortController().signal));
 expect(http.requests).toHaveLength(1);expect(JSON.parse(http.requests[0]!.body!)).toMatchObject({format:'json',think:false,options:{temperature:0}});
});

it('uses the tested version 3 code sampler once without changing deterministic file selection',async()=>{const http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));await collect(adapter('ollama').stream({connection:connectionFor('ollama'),http},{...REQUEST,responseFormat:WorkflowCodeOutputV3JsonSchema},new AbortController().signal));expect(http.requests).toHaveLength(1);expect(JSON.parse(http.requests[0]!.body!)).toMatchObject({format:{type:'object',required:['version','edits','done'],properties:{version:{const:3},edits:{type:'array'}}},think:false,options:{temperature:0.2,num_predict:REQUEST.maxOutputTokens}});});

it('limits local edits to the approved file names without changing the shared format',async()=>{
 const http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text'))),before=JSON.stringify(WorkflowCodeOutputV3JsonSchema);
 await collect(adapter('ollama').stream({connection:connectionFor('ollama'),http},{...REQUEST,responseFormat:workflowCodeOutputV3JsonSchemaFor(['hello.sh','greeting.sh'])},new AbortController().signal));
 expect(JSON.parse(http.requests[0]!.body!).format.properties.edits).toMatchObject({maxItems:2,items:{properties:{path:{type:'string',enum:['hello.sh','greeting.sh']}}}});
 expect(JSON.stringify(WorkflowCodeOutputV3JsonSchema)).toBe(before);
});

it('discovers Ollama tool support from show when tags omits capabilities; failed metadata stays unknown',async()=>{
 const response=(value:unknown,status=200)=>({status,body:[new TextEncoder().encode(JSON.stringify(value))]});
 const http=new FakeTransport([response({models:[{name:'local-tools'},{name:'legacy'}]}),response({capabilities:['completion','tools']}),response({},404)]);
 const models=await adapter('ollama').listModels({connection:connectionFor('ollama'),http},new AbortController().signal);
 expect(models[0]?.capabilities.toolCalling).toBe('supported');expect(models[1]?.capabilities.toolCalling).toBeUndefined();
 expect(http.requests.slice(1).map(r=>({method:r.method,url:r.url,body:JSON.parse(r.body??'null')}))).toEqual(['local-tools','legacy'].map(model=>({method:'POST',url:'http://127.0.0.1:11434/api/show',body:{model,verbose:false}})));
});

it('bounds local Ollama tool turns by disabling hidden thinking without increasing token limits',async()=>{
 const http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));
 await collect(adapter('ollama').stream({connection:connectionFor('ollama'),http},{...REQUEST,tools:[{name:'echo',description:'echo text',inputSchema:{type:'object',properties:{text:{type:'string'}}}}]},new AbortController().signal));
 expect(JSON.parse(http.requests[0]!.body!)).toMatchObject({think:false,options:{num_predict:REQUEST.maxOutputTokens}});
});

it('sizes the Ollama context for large tool requests so the default window cannot silently drop tool definitions',async()=>{
 const send=async(description:string,maxOutputTokens=REQUEST.maxOutputTokens)=>{const http=new FakeTransport(fixtureResponses(fixture('ollama','stream-text')));
  await collect(adapter('ollama').stream({connection:connectionFor('ollama'),http},{...REQUEST,maxOutputTokens,tools:[{name:'push_files',description,inputSchema:{type:'object'}}]},new AbortController().signal));
  return JSON.parse(http.requests[0]!.body!).options as {num_ctx?:number;num_predict:number};};
 expect((await send('small')).num_ctx).toBeUndefined();
 const large=await send('x'.repeat(16_000),4096);expect(large.num_ctx).toBe(16_384);expect(large.num_predict).toBe(4096);
 expect((await send('x'.repeat(400_000),4096)).num_ctx).toBe(65_536);
});

it('does not offer embedding-only Ollama models for chat',async()=>{
 const response=(value:unknown)=>({status:200,body:[new TextEncoder().encode(JSON.stringify(value))]});
 const http=new FakeTransport([response({models:[{name:'bge-m3:latest'},{name:'qwen3:4b'}]}),response({capabilities:['embedding']}),response({capabilities:['completion','tools']})]);
 const models=await adapter('ollama').listModels({connection:connectionFor('ollama'),http},new AbortController().signal);
 expect(models.map(model=>model.modelId)).toEqual(['qwen3:4b']);
});
