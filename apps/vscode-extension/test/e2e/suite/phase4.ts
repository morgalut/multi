import {createHash} from "node:crypto";
import {writeFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import * as assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import type { Event } from "@agent-studio/contracts";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";

/**
 * Launch 4 — Stage 03 model gateway, end to end through the real runtime worker:
 * a loopback mock OpenAI-compatible server (inside this test process), a connection added through the real
 * `agentStudio.addModelConnection` command with scripted answers (ExtensionMode.Test only), model selection,
 * a streamed chat with usage, switching back to the offline fake model, secret redaction, and refusal of a
 * plain-http remote URL.
 */

/** Must never appear in the output channel, prompts or notifications. Not a real key. */
const SENTINEL = "sk-e2e-SENTINEL-5b1d7e0a-not-a-real-key";
const MOCK_MODEL = "mock-model";
const CHUNKS = ["Hello ", "from ", "the mock"];
const USAGE = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };

interface MockServer {
  readonly port: number;
  readonly requests: Array<{ method: string; path: string; authorized: boolean; hasAuthorization: boolean }>;
  close(): Promise<void>;
}

/** Minimal OpenAI-compatible server on 127.0.0.1. Paths are matched by suffix so any base-path convention works. */
async function startMockServer(): Promise<MockServer> {
  const requests: MockServer["requests"] = [];
  const localModels=new Set<string>();
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    const authorized = req.headers.authorization === `Bearer ${SENTINEL}`;
    requests.push({ method: req.method ?? "", path, authorized, hasAuthorization: req.headers.authorization !== undefined });
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const localAsset = path.endsWith('/api/tags') || path.endsWith('/api/pull') || path.endsWith('/api/create') || path.includes('/api/blobs/');
      if (!authorized && !localAsset) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "missing or wrong API key", type: "invalid_request_error" } }));
        return;
      }
      if(req.method==='GET'&&path.endsWith('/api/tags')){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({models:[...localModels].map(model=>({name:model,model}))}));return;}
      if(req.method==='POST'&&path.includes('/api/blobs/')){const digest='sha256:'+createHash('sha256').update(Buffer.concat(chunks)).digest('hex');res.writeHead(path.endsWith(digest)?201:400).end();return;}
      if(req.method==='POST'&&(path.endsWith('/api/pull')||path.endsWith('/api/create'))){const body=JSON.parse(Buffer.concat(chunks).toString()) as {model:string};localModels.add(body.model);res.writeHead(200,{'content-type':'application/x-ndjson'}).end('{"status":"transferring","completed":16,"total":16}\n{"status":"success"}\n');return;}
      if (req.method === "GET" && path.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: MOCK_MODEL, object: "model", created: 1767225600, owned_by: "e2e" }] }));
        return;
      }
      if (req.method === "POST" && path.endsWith("/chat/completions")) {
        let body: { stream?: boolean } = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { stream?: boolean };
        } catch {
          /* answered below */
        }
        const base = { id: "chatcmpl-e2e", object: "chat.completion.chunk", created: 1767225600, model: MOCK_MODEL };
        if (body.stream !== true) {
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
            id: "chatcmpl-e2e", object: "chat.completion", created: 1767225600, model: MOCK_MODEL,
            choices: [{ index: 0, message: { role: "assistant", content: CHUNKS.join("") }, finish_reason: "stop" }], usage: USAGE,
          }));
          return;
        }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`);
        for (const c of CHUNKS) res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: c }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: USAGE })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "not found" } }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return { port, requests, close: () => new Promise((r) => server.close(() => r())) };
}

function runEvents(api: AgentStudioTestApi, runId: string): Event[] {
  return api.events().filter((e) => "runId" in e.payload && e.payload.runId === runId);
}

async function chat(api: AgentStudioTestApi, text: string): Promise<{ runId: string; events: Event[] }> {
  const { runId } = await api.send(text);
  await waitFor(() => runEvents(api, runId).some((e) => ["model.stream_finished", "model.stream_failed", "model.stream_cancelled"].includes(e.payload.kind)), `run ${runId} to end`, 30_000);
  return { runId, events: runEvents(api, runId) };
}

function streamedText(events: readonly Event[]): string {
  return events.map((e) => (e.payload.kind === "model.text_delta" ? e.payload.text : "")).join("");
}

export function registerPhase4(): void {
  suite("Agent Studio E2E — launch 4 (Stage 03 model gateway, loopback mock provider)", function () {
    this.timeout(90_000);
    let api: AgentStudioTestApi;
    let mock: MockServer;

    suiteSetup(async () => {
      api = await getApi();
      mock = await startMockServer();
      console.log(`[evidence] mock OpenAI-compatible server on 127.0.0.1:${mock.port}`);
    });

    suiteTeardown(async () => {
      await mock?.close();
    });

    test("runtime negotiated protocol v3 and the model status bar item is shown", () => {
      assert.deepEqual(api.runtimeStatus(), { status: "ready" });
      assert.equal(api.protocolVersion(), 15, "protocol v11 retains v3 model methods");
      assert.match(api.modelStatusBarText(), /^\$\(hubot\) /);
      const fake = api.models().find((m) => api.connections().find((c) => c.id === m.connectionId)?.kind === "fake");
      assert.ok(fake, "the runtime lists the offline fake model");
    });

    test('settings gear opens the native setup menu and dismissal does not change the model',async()=>{
      const before=api.binding();api.scriptModelUi([]);await api.postWebviewMessage({type:'openModelSettings'});
      assert.deepEqual(api.binding(),before);assert.ok(api.modelUiPrompts().some(p=>p.title==='Agent Studio model settings'&&p.shown.some(s=>s.includes('Download local model'))));
    });

    test("add an API key and select a model through the settings gear (scripted native prompts)", async () => {
      const before = api.connections().length;
      api.scriptModelUi(["Add API key or local server", "OpenAI-compatible", "E2E mock", `http://127.0.0.1:${mock.port}/v1`, "Allow", "local", "local_only", "No pricing", SENTINEL,MOCK_MODEL]);
      await vscode.commands.executeCommand("agentStudio.modelSettings");
      assert.equal(api.modelUiRemaining(), 0, "every scripted answer was consumed");
      const added = api.connections().find((c) => c.label === "E2E mock");
      assert.ok(added, `connection added (messages: ${JSON.stringify(api.modelUiMessages())})`);
      assert.equal(api.connections().length, before + 1);
      assert.deepEqual(
        { kind: added.kind, allowedHosts: added.allowedHosts, billing: added.billing, dataPolicy: added.dataPolicy, pricing: added.pricing },
        { kind: "openai_compatible", allowedHosts: ["127.0.0.1"], billing: "local", dataPolicy: "local_only", pricing: null },
      );
      assert.equal(added.credentialRef, `agentStudio.credential.${added.id}`);
      assert.ok(mock.requests.some((r) => r.method === "GET" && r.path.endsWith("/models") && r.authorized), `probe reached the mock with the stored key: ${JSON.stringify(mock.requests)}`);
      assert.ok(api.models().some((m) => m.connectionId === added.id && m.modelId === MOCK_MODEL), "probed model is listed");
    });

    test("select the mock model: status bar shows model and billing; selection renders cost unknown and capability states", async () => {
      api.scriptModelUi([MOCK_MODEL, "No fallback"]);
      assert.equal((await api.postWebviewMessage({ type: "selectModel" })).accepted, true);
      await waitFor(() => api.binding()?.modelId === MOCK_MODEL, "binding to the mock model");
      const b = api.binding();
      assert.equal(b?.providerKind, "openai_compatible");
      assert.equal(b?.billing, "local");
      assert.equal(b?.fallback, null);
      assert.equal(api.modelStatusBarText(), `$(hubot) ${MOCK_MODEL} · local`);
      const picker = [...api.modelUiPrompts()].reverse().find((p) => p.title === "Select model");
      const row = picker?.shown.find((s) => s.replace(/^\$\(pass-filled\) /, "").startsWith(MOCK_MODEL));
      assert.ok(row, "mock model shown in the picker");
      assert.match(row, /local · local_only · cost unknown/);
      assert.match(row, /streaming/);
      assert.equal(api.viewState().model?.billing, "local");
    });

    test('settings compares real models for a named next stage without changing modes',async()=>{
      const mode=api.session()?.mode;api.scriptModelUi(['Choose model for a stage','Planning',MOCK_MODEL]);await vscode.commands.executeCommand('agentStudio.modelSettings');assert.equal(api.modelUiRemaining(),0);assert.equal(api.binding()?.modelId,MOCK_MODEL);assert.equal(api.session()?.mode,mode);assert.ok(api.modelUiPrompts().some(p=>p.title==='Model for planning'&&p.shown.some(s=>s.includes('no measured quality ranking'))));
    });

    test("chat streams through the mock: text and usage arrive (cost unknown, never $0)", async () => {
      const { runId, events } = await chat(api, "Say hello");
      const kinds = events.map((e) => e.payload.kind);
      console.log(`[evidence] mock run kinds: ${JSON.stringify(kinds)}`);
      assert.ok(kinds.includes("model.stream_finished"), `run finished: ${JSON.stringify(events.map((e) => e.payload))}`);
      assert.equal(streamedText(events), CHUNKS.join(""));
      const bound = events.find((e) => e.payload.kind === "model.run_bound");
      assert.ok(bound && bound.payload.kind === "model.run_bound");
      assert.equal(bound.payload.binding.modelId, MOCK_MODEL);
      assert.equal(bound.payload.usedFallback, false);
      const usage = events.find((e) => e.payload.kind === "model.usage");
      assert.ok(usage && usage.payload.kind === "model.usage", "usage reported");
      assert.deepEqual(usage.payload.usage, { inputTokens: USAGE.prompt_tokens, outputTokens: USAGE.completion_tokens, costMicroUsd: null, billing: "local" });
      const entry = api.viewState().transcript.find((t) => t.key === `a-${runId}`);
      assert.ok(entry && entry.kind === "assistant");
      assert.equal(entry.text, CHUNKS.join(""));
      assert.ok(mock.requests.some((r) => r.method === "POST" && r.path.endsWith("/chat/completions") && r.authorized), "inference reached the mock with the key");
      const activity=api.viewState().activity;
      assert.ok(activity.some(row=>row.runId===runId&&row.status==='success'&&row.title==='Response completed'));
      assert.ok(activity.some(row=>row.runId===runId&&row.title==='Provider usage'));
      assert.ok(!JSON.stringify(activity).includes(SENTINEL),'activity contains no credential');
    });

    test("switch back to the offline fake model (model switching) and chat again", async () => {
      const fakeConn = api.connections().find((c) => c.kind === "fake");
      const fake = api.models().find((m) => m.connectionId === fakeConn?.id);
      assert.ok(fake, "fake model listed");
      const postsBefore = mock.requests.filter((r) => r.method === "POST").length;
      api.scriptModelUi([fake.displayName, "No fallback"]);
      await vscode.commands.executeCommand("agentStudio.selectModel");
      await waitFor(() => api.binding()?.providerKind === "fake", "binding back to the fake model");
      const { events } = await chat(api, "offline please");
      assert.ok(events.some((e) => e.payload.kind === "model.stream_finished"), JSON.stringify(events.map((e) => e.payload)));
      const bound = events.find((e) => e.payload.kind === "model.run_bound");
      assert.ok(bound && bound.payload.kind === "model.run_bound" && bound.payload.binding.providerKind === "fake");
      assert.ok(streamedText(events).length > 0);
      assert.equal(mock.requests.filter((r) => r.method === "POST").length, postsBefore, "the fake run made no network request");
      assert.ok(api.events().some((e) => e.payload.kind === "session.model_changed"), "model changes are recorded as events");
    });

    test("a plain-http remote URL is refused and nothing is created", async () => {
      const before = api.connections().length;
      const prompts = api.modelUiPrompts().length;
      api.scriptModelUi(["OpenAI-compatible", "Insecure", "http://example.com/v1", "Allow", "metered", "No pricing", SENTINEL]);
      await vscode.commands.executeCommand("agentStudio.addModelConnection");
      const refused = api.modelUiPrompts().slice(prompts).find((p) => p.rejected);
      assert.ok(refused, "the URL prompt refused the input");
      assert.match(refused.rejected ?? "", /must use https/);
      assert.equal(api.connections().length, before);
      assert.ok(!api.connections().some((c) => c.label === "Insecure"));
    });

    test("the API key never appears in the output channel, prompts or notifications", () => {
      const lines = api.outputLines();
      assert.ok(lines.length > 0);
      const visible = [...lines, ...api.modelUiPrompts().flatMap((p) => [p.title, ...p.shown, p.rejected ?? ""]), ...api.modelUiMessages(), api.modelStatusBarTooltip()].join("\n");
      assert.ok(!visible.includes(SENTINEL), "sentinel key absent from every user-visible surface");
      const synced = lines.map((l) => JSON.parse(l) as { type: string }).filter((l) => l.type === "models_synced");
      console.log(`[evidence] models_synced lines: ${synced.length}; output lines scanned: ${lines.length}`);
    });

    test("credentials are handed to a restarted worker from SecretStorage", async () => {
      const status = await vscode.commands.executeCommand<string>("agentStudio.restartRuntime");
      assert.equal(status, "ready");
      await waitFor(() => api.connections().some((c) => c.label === "E2E mock"), "connections reloaded after restart");
      const added = api.connections().find((c) => c.label === "E2E mock");
      assert.ok(added);
      api.scriptModelUi([MOCK_MODEL, "No fallback"]);
      await vscode.commands.executeCommand("agentStudio.selectModel");
      await waitFor(() => api.binding()?.modelId === MOCK_MODEL, "binding to the mock model after restart");
      const { events } = await chat(api, "after restart");
      assert.equal(streamedText(events), CHUNKS.join(""), JSON.stringify(events.map((e) => e.payload)));
      assert.ok(!api.outputLines().join("\n").includes(SENTINEL));
    });
    test('settings gear downloads only after approval and imports a local GGUF through the real worker and mock Ollama',async()=>{
      api.scriptModelUi(['Connect local Ollama (no API key)','E2E local Ollama',`http://127.0.0.1:${mock.port}`,'Allow']);
      await vscode.commands.executeCommand('agentStudio.modelSettings');assert.equal(api.modelUiRemaining(),0);
      assert.equal(api.connections().find(c=>c.label==='E2E local Ollama')?.credentialRef,null,'local setup stores no credential');
      const before=mock.requests.filter(r=>r.path.endsWith('/api/pull')).length;
      api.scriptModelUi(['Download local model','E2E local Ollama','example:small','Deny']);await vscode.commands.executeCommand('agentStudio.modelSettings');
      assert.equal(mock.requests.filter(r=>r.path.endsWith('/api/pull')).length,before,'denial made no pull request');
      api.scriptModelUi(['Download local model','E2E local Ollama','example:small','Approve','example:small']);await vscode.commands.executeCommand('agentStudio.modelSettings');
      assert.equal(api.modelUiRemaining(),0);assert.equal(api.binding()?.modelId,'example:small');assert.equal(mock.requests.filter(r=>r.path.endsWith('/api/pull')).length,before+1);
      assert.ok(mock.requests.filter(r=>r.path.endsWith('/api/tags')||r.path.endsWith('/api/pull')).every(r=>!r.hasAuthorization),'local catalog and approved download send no API key');
      const path=join(process.env['AS_E2E_WORKSPACE']!,'fixture.gguf');writeFileSync(path,Buffer.from('GGUF-test-fixture-not-real-weights'));
      try{api.scriptModelUi(['Import local GGUF path','E2E local Ollama','imported:local',path,'Approve','imported:local']);await vscode.commands.executeCommand('agentStudio.modelSettings');assert.equal(api.modelUiRemaining(),0);assert.equal(api.binding()?.modelId,'imported:local');assert.ok(mock.requests.some(r=>r.path.includes('/api/blobs/sha256:')));assert.ok(api.events().some(e=>e.payload.kind==='log'&&e.payload.message.includes('Model asset')&&e.payload.message.includes('succeeded')));}finally{rmSync(path,{force:true});}
      assert.ok(mock.requests.filter(r=>r.path.endsWith('/api/create')||r.path.includes('/api/blobs/')).every(r=>!r.hasAuthorization),'local import sends no API key');
    });
    test('local-model dropdown installs only the approved catalog choice and activates it',async()=>{
      const before=mock.requests.filter(r=>r.path.endsWith('/api/pull')).length;
      api.scriptModelUi(['Browse local models','E2E local Ollama','Download qwen2.5-coder:1.5b','Deny']);
      await api.postWebviewMessage({type:'openModelSettings'});
      assert.equal(mock.requests.filter(r=>r.path.endsWith('/api/pull')).length,before);
      api.scriptModelUi(['Browse local models','E2E local Ollama','Download qwen2.5-coder:1.5b','Approve','qwen2.5-coder:1.5b']);
      await api.postWebviewMessage({type:'openModelSettings'});
      assert.equal(api.modelUiRemaining(),0);assert.equal(api.binding()?.modelId,'qwen2.5-coder:1.5b');
      assert.equal(mock.requests.filter(r=>r.path.endsWith('/api/pull')).length,before+1);
      api.scriptModelUi(['Browse local models','E2E local Ollama','Use imported:local']);
      await api.postWebviewMessage({type:'openModelSettings'});assert.equal(api.binding()?.modelId,'imported:local');
    });
    test('account availability stays visible without starting sign-in or replacing the model',async()=>{
      const before=api.binding();api.scriptModelUi(['Accounts & sign-in','ChatGPT / Codex','Keep current connection']);
      await api.postWebviewMessage({type:'openModelSettings'});assert.deepEqual(api.binding(),before);
      assert.ok(api.viewState().activity.some(row=>row.category==='settings'&&row.title==='Account integration unavailable'));
    });
    test('chat New session starts a fresh conversation and Change model selects its real provider',async()=>{
      const previous=api.session(),previousBinding=api.binding();assert.ok(previous);
      assert.equal((await api.postWebviewMessage({type:'newSession'})).accepted,true);
      await waitFor(()=>api.session()?.id!==previous.id,'new session via chat');
      assert.equal(api.session()?.mode,previous.mode);assert.equal(api.session()?.policy,previous.policy);
      assert.deepEqual(api.binding(),previousBinding);assert.ok(api.viewState().transcript.every(t=>t.kind==="notice"));
      api.scriptModelUi([MOCK_MODEL,'No fallback']);
      assert.equal((await api.postWebviewMessage({type:'selectModel'})).accepted,true);
      assert.equal(api.binding()?.modelId,MOCK_MODEL);
    });
  });
}
