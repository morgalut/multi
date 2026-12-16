import { describe, expect, it } from "vitest";
import { ModelConnection, type ModelBinding, type ModelConnectionInput, type ModelInfo, type ModelRef } from "@agent-studio/contracts";
import { CredentialVault, credentialRefFor, type SecretStore } from "../../src/credentials.js";
import {
  addModelConnection,
  bindingLabel,
  capabilityBadge,
  dataPolicyChoices,
  fallbackAllowed,
  isLoopbackHost,
  modelPickItems,
  modelStatusText,
  parseBaseUrl,
  parseUsdPerMTok,
  PROVIDERS,
  refreshModels,
  removeModelConnection,
  selectModel,
} from "../../src/model-commands.js";
import { RpcRequestError, type ClientMethod, type RuntimeRequester } from "../../src/rpc-client.js";
import { ScriptedModelUi } from "../../src/scripted-model-ui.js";
import { StructuredLog } from "../../src/structured-log.js";

const SENTINEL = "sk-test-SENTINEL-41c0ffee-do-not-log";
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const SID = uuid(1);
const HASH = "a".repeat(64);
const NOW = "2026-12-09T00:00:00.000Z";

class MemorySecrets implements SecretStore {
  readonly data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k);
  }
  async store(k: string, v: string) {
    this.data.set(k, v);
  }
  async delete(k: string) {
    this.data.delete(k);
  }
}

/** Minimal runtime stub with the v3 model methods (the real runtime gateway lands separately). */
class StubRuntime implements RuntimeRequester {
  readonly calls: Array<{ method: ClientMethod; params: unknown }> = [];
  readonly connections = new Map<string, ModelConnection>();
  models: ModelInfo[] = [];
  provided = new Map<string, string>();
  failUpsert: RpcRequestError | undefined;
  probeResult: (id: string) => ModelInfo[] = (id) => [info(id, "llama3")];

  request<M extends ClientMethod>(method: M, params: never): Promise<never> {
    this.calls.push({ method, params });
    return this.handle(method, params as Record<string, unknown>) as Promise<never>;
  }

  private async handle(method: ClientMethod, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "models.connections.list":
        return [...this.connections.values()];
      case "models.connections.upsert": {
        if (this.failUpsert) throw this.failUpsert;
        const c = ModelConnection.parse({ ...(p["connection"] as ModelConnectionInput), createdAt: NOW });
        this.connections.set(c.id, c);
        return c;
      }
      case "models.connections.remove":
        return { removed: this.connections.delete(p["connectionId"] as string) };
      case "models.credentials.provide":
        this.provided.set(p["connectionId"] as string, p["secret"] as string);
        return { accepted: true };
      case "models.credentials.clear":
        return { cleared: this.provided.delete(p["connectionId"] as string) };
      case "models.probe": {
        const found = this.probeResult(p["connectionId"] as string);
        this.models = [...this.models.filter((m) => m.connectionId !== p["connectionId"]), ...found];
        return found;
      }
      case "models.list":
        return this.models;
      default:
        throw new Error(`unexpected ${method}`);
    }
  }
}

function info(connectionId: string, modelId: string, caps: Partial<ModelInfo["capabilities"]> = {}): ModelInfo {
  return {
    connectionId, modelId, displayName: modelId, capabilityVersion: HASH, probedAt: NOW,
    capabilities: { streaming: "supported", toolCalling: "unknown", structuredOutput: "unsupported", cancellation: "supported", contextTokens: null, maxOutputTokens: null, ...caps },
  };
}

function conn(id: string, over: Partial<ModelConnection> = {}): ModelConnection {
  return { id, kind: "ollama", label: `conn-${id.slice(-2)}`, baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], billing: "local", dataPolicy: "local_only", credentialRef: null, pricing: null, createdAt: NOW, ...over };
}

function harness() {
  const lines: string[] = [];
  const log = new StructuredLog({ appendLine: (l) => lines.push(l) });
  const secrets = new MemorySecrets();
  const vault = new CredentialVault(secrets, log.redactor, (lvl, m) => log.log(lvl, m));
  const rpc = new StubRuntime();
  const ui = new ScriptedModelUi();
  let n = 100;
  const deps = { rpc, vault, ui, newId: () => uuid(n++), log: (lvl: "debug" | "info" | "warn" | "error", m: string) => log.log(lvl, m) };
  return { lines, log, secrets, vault, rpc, ui, deps };
}

describe("URL and policy rules", () => {
  it("loopback detection", () => {
    for (const h of ["127.0.0.1", "127.1.2.3", "localhost", "[::1]"]) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ["10.0.0.1", "example.com", "127.0.0.1.nip.io", "localhost.example.com", "[::2]", "0.0.0.0"]) expect(isLoopbackHost(h), h).toBe(false);
  });

  it("http is accepted only for loopback; remote endpoints must use https", () => {
    expect(parseBaseUrl("http://127.0.0.1:11434")).toMatchObject({ ok: true, value: { host: "127.0.0.1", loopback: true } });
    expect(parseBaseUrl("http://localhost:8080/v1/")).toMatchObject({ ok: true, value: { url: "http://localhost:8080/v1", loopback: true } });
    expect(parseBaseUrl("https://api.example.com/v1")).toMatchObject({ ok: true, value: { host: "api.example.com", loopback: false } });
    for (const bad of ["http://example.com/v1", "http://192.168.1.20:11434", "ftp://127.0.0.1", "https://user:pw@api.example.com", "https://api.example.com/v1?key=x", "not a url", ""]) {
      expect(parseBaseUrl(bad).ok, bad).toBe(false);
    }
    const r = parseBaseUrl("http://example.com/v1");
    expect(!r.ok && r.error).toMatch(/must use https/);
  });

  it("local_only is offered only for loopback URLs and never for cloud providers", () => {
    const openai = PROVIDERS.find((p) => p.kind === "openai_compatible")!;
    const anthropic = PROVIDERS.find((p) => p.kind === "anthropic")!;
    expect(dataPolicyChoices(openai, true)).toEqual(["local_only", "cloud_allowed"]);
    expect(dataPolicyChoices(openai, false)).toEqual(["cloud_allowed"]);
    expect(dataPolicyChoices(anthropic, true)).toEqual(["cloud_allowed"]);
  });

  it("documented default base URLs (Ollama is loopback)", () => {
    expect(PROVIDERS.map((p) => [p.kind, p.defaultBaseUrl])).toEqual([
      ["openai_compatible", "https://api.openai.com/v1"],
      ["ollama", "http://127.0.0.1:11434"],
      ["anthropic", "https://api.anthropic.com"],
      ["gemini", "https://generativelanguage.googleapis.com"],
      ["openrouter", "https://openrouter.ai/api/v1"],
    ]);
    for (const p of PROVIDERS) expect(parseBaseUrl(p.defaultBaseUrl).ok, p.kind).toBe(true);
  });

  it("prices are parsed to integer micro-USD without float error", () => {
    expect(parseUsdPerMTok("2.5")).toBe(2_500_000);
    expect(parseUsdPerMTok("0.000001")).toBe(1);
    expect(parseUsdPerMTok("0")).toBe(0);
    expect(parseUsdPerMTok("1000")).toBe(1_000_000_000);
    for (const bad of ["-1", "1e3", "abc", "1001", "0.0000001", ""]) expect(parseUsdPerMTok(bad), bad).toBeUndefined();
  });

  it("a fallback never widens egress from local_only to cloud", () => {
    const local = conn(uuid(1));
    const cloud = conn(uuid(2), { dataPolicy: "cloud_allowed", billing: "metered" });
    expect(fallbackAllowed(local, local)).toBe(true);
    expect(fallbackAllowed(local, cloud)).toBe(false);
    expect(fallbackAllowed(cloud, local)).toBe(true);
  });
});

describe("addModelConnection (scripted UI port)", () => {
  it("connects standard local Ollama without asking for any API key",async()=>{
    const h=harness();h.ui.enqueue(["Ollama","Keyless local","http://127.0.0.1:11434","Allow","local","local_only","No pricing"]);
    const result=await addModelConnection(h.deps);
    expect(result?.connection.credentialRef).toBeNull();expect(result?.credential).toBe("none");
    expect(h.ui.prompts().some(prompt=>prompt.kind==="input"&&prompt.shown.join(" ").includes("API key"))).toBe(false);
    expect(h.rpc.calls.map(call=>call.method)).toEqual(["models.connections.upsert","models.probe"]);
  });

  it("Ollama on loopback: local billing, local_only, no key; upsert then probe", async () => {
    const h = harness();
    h.ui.enqueue(["Ollama", "My Ollama", "http://127.0.0.1:11434", "Allow", "local", "local_only", "No pricing"]);
    const r = await addModelConnection(h.deps);
    expect(h.ui.remaining()).toBe(0);
    expect(r?.connection).toMatchObject({ kind: "ollama", label: "My Ollama", baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], billing: "local", dataPolicy: "local_only", credentialRef: null, pricing: null });
    expect(r?.credential).toBe("none");
    expect(r?.models.map((m) => m.modelId)).toEqual(["llama3"]);
    expect(h.rpc.calls.map((c) => c.method)).toEqual(["models.connections.upsert", "models.probe"]);
    // The allowlist was shown for confirmation, and the billing default for Ollama on loopback is "local".
    const confirm = h.ui.prompts().find((p) => p.kind === "confirm");
    expect(confirm?.title).toContain("127.0.0.1");
    const billing = h.ui.prompts().find((p) => p.kind === "pick" && p.shown.some((s) => s.startsWith("free_quota")));
    expect(billing?.shown[0]).toMatch(/^local — default/);
  });

  it("OpenAI-compatible remote: https only, cloud_allowed forced, metered default, key stored + provided, pricing", async () => {
    const h = harness();
    h.ui.enqueue(["OpenAI-compatible", "Remote", "https://api.example.com/v1", "Allow", "metered", "Enter prices", "2.5", "10", SENTINEL]);
    const r = await addModelConnection(h.deps);
    const id = r!.connection.id;
    expect(r?.connection).toMatchObject({ dataPolicy: "cloud_allowed", billing: "metered", allowedHosts: ["api.example.com"], credentialRef: credentialRefFor(id), pricing: { inputPerMTok: 2_500_000, outputPerMTok: 10_000_000 } });
    expect(r?.credential).toBe("provided");
    expect(h.secrets.data.get(credentialRefFor(id))).toBe(SENTINEL);
    expect(h.rpc.provided.get(id)).toBe(SENTINEL);
    expect(h.rpc.calls.map((c) => c.method)).toEqual(["models.connections.upsert", "models.credentials.provide", "models.probe"]);
    // No data-policy question was asked for a remote URL (it can only be cloud_allowed).
    expect(h.ui.prompts().some((p) => p.kind === "pick" && p.shown.some((s) => s.startsWith("local_only")))).toBe(false);
    // "local" billing is not offered for a remote host.
    const billing = h.ui.prompts().find((p) => p.kind === "pick" && p.shown.some((s) => s.startsWith("free_quota")));
    expect(billing?.shown.some((s) => s.startsWith("local "))).toBe(false);
    // The secret never appears in the log, the prompts shown, or the notifications.
    const visible = [...h.lines, ...h.ui.prompts().flatMap((p) => [p.title, ...p.shown]), ...h.ui.messages()].join("\n");
    expect(visible).not.toContain(SENTINEL);
    expect(JSON.stringify(h.rpc.connections.get(id))).not.toContain(SENTINEL);
  });

  it("refuses a plain-http remote URL: the validator rejects it and nothing is created", async () => {
    const h = harness();
    h.ui.enqueue(["OpenAI-compatible", "Bad", "http://example.com/v1", "Allow", "metered", "No pricing", SENTINEL]);
    const r = await addModelConnection(h.deps);
    expect(r).toBeUndefined();
    const rejected = h.ui.prompts().find((p) => p.rejected);
    expect(rejected?.rejected).toMatch(/must use https/);
    expect(h.rpc.calls).toEqual([]);
    expect(h.secrets.data.size).toBe(0);
  });

  it("a loopback URL with a cloud provider kind is still cloud_allowed", async () => {
    const h = harness();
    h.ui.enqueue(["Anthropic", "Proxy", "http://127.0.0.1:9000", "Allow", "metered", "No pricing", SENTINEL]);
    const r = await addModelConnection(h.deps);
    expect(r?.connection.dataPolicy).toBe("cloud_allowed");
  });

  it("a key is required for non-loopback endpoints", async () => {
    const h = harness();
    h.ui.enqueue(["Gemini", "G", "https://generativelanguage.googleapis.com", "Allow", "free_quota", "No pricing", ""]);
    expect(await addModelConnection(h.deps)).toBeUndefined();
    expect(h.ui.prompts().at(-1)?.rejected).toMatch(/Enter the API key/);
    expect(h.rpc.calls).toEqual([]);
  });

  it("declining the host allowlist cancels without side effects", async () => {
    const h = harness();
    h.ui.enqueue(["Ollama", "x", "http://127.0.0.1:11434", "Cancel"]);
    expect(await addModelConnection(h.deps)).toBeUndefined();
    expect(h.rpc.calls).toEqual([]);
  });

  it("a definitely-failed upsert removes the just-stored key; an UNKNOWN_OUTCOME keeps it", async () => {
    const h = harness();
    h.rpc.failUpsert = new RpcRequestError("remote", "EGRESS_DENIED", "denied", "models.connections.upsert");
    h.ui.enqueue(["OpenRouter", "OR", "https://openrouter.ai/api/v1", "Allow", "metered", "No pricing", SENTINEL]);
    await expect(addModelConnection(h.deps)).rejects.toMatchObject({ code: "EGRESS_DENIED" });
    expect(h.secrets.data.size).toBe(0);

    const h2 = harness();
    h2.rpc.failUpsert = new RpcRequestError("closed", "UNKNOWN_OUTCOME", "lost", "models.connections.upsert");
    h2.ui.enqueue(["OpenRouter", "OR", "https://openrouter.ai/api/v1", "Allow", "metered", "No pricing", SENTINEL]);
    await expect(addModelConnection(h2.deps)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(h2.secrets.data.size).toBe(1);
  });

  it("a failed probe keeps the connection and tells the user", async () => {
    const h = harness();
    h.rpc.probeResult = () => {
      throw new RpcRequestError("remote", "PROVIDER_UNAVAILABLE", "connection refused", "models.probe");
    };
    h.ui.enqueue(["Ollama", "x", "http://127.0.0.1:11434", "Allow", "local", "local_only", "No pricing"]);
    const r = await addModelConnection(h.deps);
    expect(r?.probeError).toMatch(/PROVIDER_UNAVAILABLE/);
    expect(h.rpc.connections.size).toBe(1);
    expect(h.ui.messages().at(-1)).toMatch(/^warn: .*Refresh Models/);
  });
});

describe("removeModelConnection", () => {
  it("clears the worker copy, removes the connection and deletes the stored secret", async () => {
    const h = harness();
    const id = uuid(7);
    h.rpc.connections.set(id, conn(id, { kind: "openai_compatible", label: "Gone", credentialRef: credentialRefFor(id), dataPolicy: "cloud_allowed", billing: "metered", baseUrl: "https://x.example", allowedHosts: ["x.example"] }));
    h.rpc.connections.set(uuid(8), conn(uuid(8), { kind: "fake", label: "Fake", baseUrl: null, allowedHosts: [] }));
    await h.vault.save(id, SENTINEL);
    h.ui.enqueue(["Gone", "Remove"]);
    const removed = await removeModelConnection(h.deps);
    expect(removed?.id).toBe(id);
    expect(h.rpc.calls.map((c) => c.method)).toEqual(["models.connections.list", "models.credentials.clear", "models.connections.remove"]);
    expect(h.secrets.data.size).toBe(0);
    // The built-in fake connection is not offered for removal.
    expect(h.ui.prompts()[0]?.shown.some((s) => s.startsWith("Fake"))).toBe(false);
  });
});

describe("selectModel rendering and binding", () => {
  const local = conn(uuid(1), { label: "Ollama" });
  const cloud = conn(uuid(2), { kind: "openai_compatible", label: "Cloud", dataPolicy: "cloud_allowed", billing: "metered", baseUrl: "https://api.example.com/v1", allowedHosts: ["api.example.com"] });
  const priced = conn(uuid(3), { kind: "openrouter", label: "Priced", dataPolicy: "cloud_allowed", billing: "metered", baseUrl: "https://openrouter.ai/api/v1", allowedHosts: ["openrouter.ai"], pricing: { inputPerMTok: 2_500_000, outputPerMTok: 10_000_000 } });
  const models = [
    info(local.id, "llama3"),
    info(local.id, "qwen", { streaming: "unknown", toolCalling: "supported", structuredOutput: "supported", contextTokens: 32768 }),
    info(cloud.id, "gpt-x", { streaming: "unsupported" }),
    info(cloud.id, "gpt-y"),
    info(priced.id, "router-1"),
  ];

  it("groups by connection and shows billing, data policy, cost (or \"cost unknown\") and capability states", () => {
    const items = modelPickItems(models, [local, cloud, priced], null);
    expect(items.filter((i) => i.separator).map((i) => i.label)).toEqual(["Ollama (Ollama)", "Cloud (OpenAI-compatible)", "Priced (OpenRouter)"]);
    const llama = items.find((i) => i.label === "llama3")!;
    expect(llama.description).toBe("local · local_only · cost unknown");
    expect(llama.detail).toBe("$(check) streaming · $(question) tools: unknown (disabled) · $(circle-slash) structured output: unsupported · context unknown");
    const qwen = items.find((i) => i.label === "qwen")!;
    expect(qwen.detail).toContain("$(question) streaming: unknown (disabled)");
    expect(qwen.detail).toContain("$(check) tools");
    expect(qwen.detail).toContain("context 32,768 tokens");
    const gpt = items.find((i) => i.label === "gpt-x")!;
    expect(gpt.description).toBe("metered · cloud_allowed · cost unknown");
    expect(gpt.detail).toContain("$(circle-slash) streaming: unsupported");
    const router = items.find((i) => i.label === "router-1")!;
    expect(router.description).toBe("metered · cloud_allowed · $2.5 in / $10 out per 1M tokens");
    // Never "$0" for an unknown cost.
    for (const i of items) expect(i.description ?? "").not.toMatch(/\$0(?![.\d])/);
  });

  it("never shows an unsupported or unknown capability as supported", () => {
    expect(capabilityBadge("tools", "unsupported")).not.toContain("$(check)");
    expect(capabilityBadge("tools", "unknown")).not.toContain("$(check)");
    expect(capabilityBadge("tools", "supported")).toBe("$(check) tools");
  });

  it("marks the current model, and the status bar shows model and billing", () => {
    const binding: ModelBinding = { connectionId: local.id, modelId: "llama3", providerKind: "ollama", capabilityVersion: HASH, billing: "local", dataPolicy: "local_only", fallback: null };
    const items = modelPickItems(models, [local, cloud], binding);
    expect(items.find((i) => i.value?.model.modelId === "llama3")?.label).toBe("$(pass-filled) llama3");
    expect(modelStatusText(binding, models)).toBe("$(hubot) llama3 · local");
    expect(modelStatusText(null)).toBe("$(hubot) Configure model");
    expect(bindingLabel(binding, [local], models)).toBe("llama3 (Ollama)");
    expect(bindingLabel({ ...binding, providerKind: "fake" })).toBe("Fake model (test fixture)");
  });

  async function runSelect(answers: string[], current: ModelBinding | null = null) {
    const h = harness();
    for (const c of [local, cloud, priced]) h.rpc.connections.set(c.id, c);
    h.rpc.models = models;
    const set: Array<{ model: ModelRef; fallback: ModelRef | null }> = [];
    h.ui.enqueue(answers);
    const binding = await selectModel({
      ...h.deps, sessionId: SID, current, assertCurrent: () => {},
      setModel: async (model, fallback) => {
        set.push({ model, fallback });
        const c = h.rpc.connections.get(model.connectionId)!;
        return { ...model, providerKind: c.kind, capabilityVersion: HASH, billing: c.billing, dataPolicy: c.dataPolicy, fallback };
      },
    });
    return { h, set, binding };
  }

  it.each(["primary", "fallback", "response"])("does not report or dispatch a model selection after scope changes at %s", async (stage) => {
    const h = harness(); h.rpc.connections.set(local.id, local); h.rpc.models = models.filter(m => m.connectionId === local.id);
    h.ui.enqueue(["llama3", "No fallback"]);
    let stale = false, picks = 0, dispatched = 0;
    const pick = h.ui.pick.bind(h.ui);
    const ui = Object.assign(Object.create(h.ui) as typeof h.ui, {pick: async (...args: Parameters<typeof pick>) => {
      const value = await pick(...args); picks++;
      if ((stage === "primary" && picks === 1) || (stage === "fallback" && picks === 2)) stale = true;
      return value;
    }});
    await expect(selectModel({...h.deps, ui, sessionId: SID, current: null,
      assertCurrent: () => {if(stale) throw new RpcRequestError("closed", "UNKNOWN_OUTCOME", "session changed", "session.setModel");},
      setModel: async (model, fallback) => {dispatched++; stale = stage === "response"; return {...model, providerKind: "ollama", capabilityVersion: HASH, billing: "local", dataPolicy: "local_only", fallback};},
    })).rejects.toMatchObject({code: "UNKNOWN_OUTCOME"});
    expect(dispatched).toBe(stage === "response" ? 1 : 0);
    expect(h.lines.join("\n")).not.toContain("model set to");
  });

  it("binds without a fallback by default choice", async () => {
    const { set, binding } = await runSelect(["llama3", "No fallback"]);
    expect(set).toEqual([{ model: { connectionId: local.id, modelId: "llama3" }, fallback: null }]);
    expect(binding?.billing).toBe("local");
  });

  it("offers only egress-preserving fallbacks for a local_only primary", async () => {
    const { h, set } = await runSelect(["llama3", "qwen"]);
    const fallbackPrompt = h.ui.prompts().find((p) => p.title === "Fallback model (optional)")!;
    expect(fallbackPrompt.shown.map((s) => s.split(" — ")[0])).toEqual(["No fallback", "qwen"]);
    expect(set[0]?.fallback).toEqual({ connectionId: local.id, modelId: "qwen" });
  });

  it("a cloud primary may pick an explicit fallback from another connection", async () => {
    const { set } = await runSelect(["gpt-y", "router-1"]);
    expect(set[0]?.fallback).toEqual({ connectionId: priced.id, modelId: "router-1" });
  });

  it("dismissing either pick changes nothing", async () => {
    expect((await runSelect([])).set).toEqual([]);
    expect((await runSelect(["llama3"])).set).toEqual([]);
  });

  it("stops before binding a model the runtime would refuse, and stays quiet about unknown streaming", async () => {
    const { h, set } = await runSelect(["gpt-x"]);
    expect(set).toEqual([]);
    expect(h.ui.messages().some((m) => /cannot stream responses/.test(m))).toBe(true);
    const unknown = await runSelect(["qwen", "No fallback"]);
    expect(unknown.set).toHaveLength(1);
    expect(unknown.h.ui.messages().some((m) => /stream/.test(m))).toBe(false);
  });
});

describe("refreshModels", () => {
  it("probes every connection and reports failures per connection", async () => {
    const h = harness();
    h.rpc.connections.set(uuid(1), conn(uuid(1), { label: "ok" }));
    h.rpc.connections.set(uuid(2), conn(uuid(2), { label: "down" }));
    h.rpc.probeResult = (id) => {
      if (id === uuid(2)) throw new RpcRequestError("remote", "PROVIDER_UNAVAILABLE", "refused", "models.probe");
      return [info(id, "m")];
    };
    const r = await refreshModels(h.deps);
    expect(r).toEqual([{ connectionId: uuid(1), models: 1 }, { connectionId: uuid(2), models: null, error: "PROVIDER_UNAVAILABLE: refused" }]);
    expect(h.ui.messages()[0]).toMatch(/^warn: .*down: PROVIDER_UNAVAILABLE/);
  });
});

it.each([true,false])("refreshes an old Gemini capability cache only with consent: %s",async(approved)=>{
 const h=harness(),connection=conn(uuid(55),{kind:"gemini",label:"Gemini",dataPolicy:"cloud_allowed",billing:"metered"});
 h.rpc.connections.set(connection.id,connection);h.rpc.models=[info(connection.id,"gemini-cached",{streaming:"unsupported"})];
 h.rpc.probeResult=()=>[info(connection.id,"gemini-cached")];h.ui.enqueue(["gemini-cached",approved?"Refresh models":"Deny","No fallback"]);
 let dispatches=0;const result=await selectModel({...h.deps,sessionId:SID,current:null,assertCurrent:()=>{},setModel:async(model,fallback)=>{dispatches++;return {...model,providerKind:"gemini",capabilityVersion:HASH,billing:"metered",dataPolicy:"cloud_allowed",fallback};}});
 expect(h.rpc.calls.filter(c=>c.method==="models.probe")).toHaveLength(approved?1:0);expect(dispatches).toBe(approved?1:0);expect(result?.modelId).toBe(approved?"gemini-cached":undefined);
});
