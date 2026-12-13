import { describe, expect, it } from "vitest";
import type { Event, EventPayload, ModelBinding, ModelRuntimeMethod, ModelParams, ModelResult, RuntimeMethod, RuntimeParams, RuntimeResult, Session } from "@agent-studio/contracts";
import type { RuntimeNotification } from "../../src/rpc-client.js";
import { SessionController, buildTranscript, type ModelRpc, type RuntimeRpc } from "../../src/session-controller.js";
import { ExtensionToWebview, assistantMeta, formatCost, formatUsage, modelLine, toolRequestLines, type TranscriptEntry, type ViewState } from "../../src/webview/messages.js";
import { StructuredLog } from "../../src/structured-log.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const SID = uuid(1);
const RUN = uuid(50);
const RUN2 = uuid(51);
const CID = uuid(60);
const HASH = "b".repeat(64);

const binding = (over: Partial<ModelBinding> = {}): ModelBinding => ({
  connectionId: CID, modelId: "llama3", providerKind: "ollama", capabilityVersion: HASH, billing: "local", dataPolicy: "local_only", fallback: null, ...over,
});
const session: Session = { id: SID, workspaceId: "ws", mode: "PLAN", policy: "MANUAL", policyVersion: 0, status: "active", createdAt: "2026-12-09T00:00:00.000Z" };
const ev = (seq: number, payload: EventPayload): Event => ({ id: uuid(1000 + seq), sessionId: SID, seq, traceId: uuid(9), timestamp: "2026-12-09T00:00:00.000Z", payload });

type Assistant = Extract<TranscriptEntry, { kind: "assistant" }>;

describe("transcript: Stage 03 model events", () => {
  const events: Event[] = [
    ev(1, { kind: "session.created", session }),
    ev(2, { kind: "session.model_changed", from: null, to: binding() }),
    ev(3, { kind: "chat.user_message", runId: RUN, text: "hi" }),
    // run_bound and a retry may be committed before the stream starts.
    ev(4, { kind: "model.run_bound", runId: RUN, binding: binding(), usedFallback: false, fallbackReason: null }),
    ev(5, { kind: "model.retry", runId: RUN, attempt: 1, delayMs: 1500, code: "RATE_LIMITED" }),
    ev(6, { kind: "model.stream_started", runId: RUN, mode: "PLAN", policyVersion: 0, providerId: CID, modelId: "llama3" }),
    ev(7, { kind: "model.text_delta", runId: RUN, index: 0, text: "Hello" }),
    ev(8, { kind: "model.tool_request", runId: RUN, toolCallId: "call_1", name: "read_file", argumentsJson: '{"path":"<img src=x onerror=alert(1)>"}', valid: true, error: null }),
    ev(9, { kind: "model.tool_request", runId: RUN, toolCallId: "call_2", name: "write_file", argumentsJson: "{not json", valid: false, error: "arguments are not a JSON object" }),
    ev(10, { kind: "model.usage", runId: RUN, usage: { inputTokens: 12, outputTokens: 3400, costMicroUsd: null, billing: "metered" } }),
    ev(11, { kind: "model.finish_reason", runId: RUN, reason: "tool_calls" }),
    ev(12, { kind: "model.stream_finished", runId: RUN, outputChars: 5 }),
    ev(13, { kind: "chat.user_message", runId: RUN2, text: "again" }),
    ev(14, { kind: "model.run_bound", runId: RUN2, binding: binding({ connectionId: uuid(61), modelId: "qwen", fallback: null }), usedFallback: true, fallbackReason: "PROVIDER_UNAVAILABLE" }),
    ev(15, { kind: "model.stream_started", runId: RUN2, mode: "PLAN", policyVersion: 0, providerId: uuid(61), modelId: "qwen" }),
    ev(16, { kind: "model.stream_finished", runId: RUN2, outputChars: 0 }),
  ];
  const t = buildTranscript(events);

  it("renders model change, retry and fallback notices", () => {
    const notices = t.filter((e) => e.kind === "notice").map((e) => (e as { text: string }).text);
    expect(notices[0]).toBe("Model default → llama3 (ollama, local, local_only). Applies to the next run.");
    expect(notices[1]).toBe("Retrying (attempt 1) in 1.5 s after RATE_LIMITED; no output had been produced yet.");
    expect(notices[2]).toMatch(/^Fallback used: this run used your configured fallback qwen .* because the primary model failed with PROVIDER_UNAVAILABLE\.$/);
  });

  it("attaches the bound model, usage and finish reason to the run (even when bound before the stream started)", () => {
    const a = t.find((e) => e.key === `a-${RUN}`) as Assistant;
    expect(a).toMatchObject({ model: "llama3 (ollama)", billing: "local", usedFallback: false, text: "Hello", state: "finished", finishReason: "tool_calls", usage: { inputTokens: 12, outputTokens: 3400, costMicroUsd: null } });
    const meta = assistantMeta(a, "Fake model (offline)");
    expect(meta.header).toBe("llama3 (ollama) · PLAN · policy v0 · finished · finish: tool_calls");
    expect(meta.usage).toBe("12 in / 3,400 out tokens · cost unknown · metered");
    const b = t.find((e) => e.key === `a-${RUN2}`) as Assistant;
    expect(assistantMeta(b, "x").header).toMatch(/^qwen \(ollama\) — fallback · /);
    // A finished run that never reported usage says so instead of showing zero.
    expect(assistantMeta(b, "x").usage).toBe("tokens unknown · cost unknown · local");
  });

  it("renders tool requests as requested, not executed (arguments are inert text)", () => {
    const tools = t.filter((e): e is Extract<TranscriptEntry, { kind: "tool_request" }> => e.kind === "tool_request");
    expect(tools).toHaveLength(2);
    expect(toolRequestLines(tools[0]!)).toEqual({ header: "Tool request: read_file — requested, not executed", args: '{"path":"<img src=x onerror=alert(1)>"}', problem: undefined });
    expect(toolRequestLines(tools[1]!).problem).toBe("Invalid arguments: arguments are not a JSON object");
  });

  it("the resulting state message validates (webview accepts it) and rejects smuggled fields", () => {
    const state: ViewState = {
      activity: [],
      runtime: { status: "ready" }, modelLabel: "llama3 (Ollama)",
      model: { label: "llama3 (Ollama)", providerKind: "ollama", billing: "local", dataPolicy: "local_only", fallback: null },
      session: { id: SID, mode: "PLAN", policy: "MANUAL", policyVersion: 0, status: "active" }, transcript: t, historyWindowed: false, activeRun: null,
    };
    expect(ExtensionToWebview.safeParse({ type: "state", state }).success).toBe(true);
    const bad = { ...state, transcript: [{ kind: "tool_request", key: "t", name: "x", argumentsPreview: "", valid: true, error: null, execute: true }] };
    expect(ExtensionToWebview.safeParse({ type: "state", state: bad }).success).toBe(false);
    const badUsage = { ...state, transcript: [{ ...(t.find((e) => e.kind === "assistant") as Assistant), usage: { inputTokens: 1, outputTokens: 1, costMicroUsd: -1, billing: "metered" } }] };
    expect(ExtensionToWebview.safeParse({ type: "state", state: badUsage }).success).toBe(false);
  });

  it("cost formatting: unknown is never $0; a priced zero is an explicit amount", () => {
    expect(formatCost(null)).toBe("cost unknown");
    expect(formatCost(undefined)).toBe("cost unknown");
    expect(formatCost(420)).toBe("cost $0.00042");
    expect(formatCost(0)).toBe("cost $0");
    expect(formatUsage(undefined)).toBe("tokens unknown · cost unknown");
    expect(formatUsage({ inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "unknown" })).toBe("tokens unknown · cost unknown · unknown");
    expect(formatUsage({ inputTokens: 5, outputTokens: null, costMicroUsd: 1_250_000, billing: "metered" })).toBe("5 in / unknown out tokens · cost $1.25 · metered");
  });

  it("sidebar model line shows billing, data policy and fallback", () => {
    expect(modelLine({ modelLabel: "Fake model (offline)", model: null })).toBe("Model: Fake model (offline)");
    expect(modelLine({ modelLabel: "", model: { label: "llama3 (Ollama)", providerKind: "ollama", billing: "local", dataPolicy: "local_only", fallback: "qwen" } })).toBe("Model: llama3 (Ollama) · local · local_only · fallback qwen");
  });

  it("the output channel logs tool request names and sizes, never tool arguments or chat text", () => {
    const lines: string[] = [];
    const log = new StructuredLog({ appendLine: (l) => lines.push(l) });
    for (const e of events) log.event(e, "live");
    const all = lines.join("\n");
    expect(all).not.toContain("onerror");
    expect(all).not.toContain("Hello");
    expect(all).toContain('"tool":"read_file"');
    expect(all).toContain('"executed":false');
    expect(all).toContain('"usedFallback":true');
  });
});

class FakeRpc implements RuntimeRpc, ModelRpc {
  readonly calls: string[] = [];
  private listener: ((n: RuntimeNotification) => void) | undefined;
  constructor(private readonly handler: (method: string, params: unknown) => unknown) {}
  request<M extends RuntimeMethod>(method: M, params: RuntimeParams<M>): Promise<RuntimeResult<M>>;
  request<M extends ModelRuntimeMethod>(method: M, params: ModelParams<M>): Promise<ModelResult<M>>;
  request(method: string, params: unknown): Promise<unknown> {
    this.calls.push(method);
    return Promise.resolve(this.handler(method, params));
  }
  onNotification(l: (n: RuntimeNotification) => void): () => void {
    this.listener = l;
    return () => (this.listener = undefined);
  }
  push(e: Event): void {
    this.listener?.({ method: "event.appended", event: e });
  }
}

describe("SessionController model binding", () => {
  const store = [ev(1, { kind: "session.created", session })];
  const handler = (bound: ModelBinding | null) => (method: string, params: unknown) => {
    switch (method) {
      case "session.list":
        return [session];
      case "events.replay":
        return store.filter((e) => e.seq > (params as { afterSeq: number }).afterSeq);
      case "session.getModel":
        return bound;
      case "session.setModel": {
        const p = params as { model: { connectionId: string; modelId: string }; fallback: null };
        return binding({ ...p.model, fallback: p.fallback });
      }
      default:
        throw new Error(method);
    }
  };

  it("reads the binding on start (v3), follows session.model_changed and setModel", async () => {
    const rpc = new FakeRpc(handler(binding()));
    const c = new SessionController(rpc, "ws", { models: rpc });
    await c.start();
    expect(c.binding?.modelId).toBe("llama3");
    rpc.push(ev(2, { kind: "session.model_changed", from: binding(), to: binding({ modelId: "qwen" }) }));
    expect(c.binding?.modelId).toBe("qwen");
    const b = await c.setModel({ connectionId: CID, modelId: "mistral" }, null);
    expect(b.modelId).toBe("mistral");
    expect(c.binding?.modelId).toBe("mistral");
    expect(rpc.calls).toContain("session.setModel");
  });

  it("without v3 it never calls model methods and refuses setModel", async () => {
    const rpc = new FakeRpc(handler(null));
    const c = new SessionController(rpc, "ws");
    await c.start();
    expect(c.binding).toBeNull();
    expect(rpc.calls).not.toContain("session.getModel");
    await expect(c.setModel({ connectionId: CID, modelId: "m" }, null)).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
  });

  it.each(["selection", "event", "newer-refresh", "dispose", "same-session-restart"] as const)("rejects a delayed binding refresh after %s", async (change) => {
    let resolve!: (value: ModelBinding) => void;
    const delayed = new Promise<ModelBinding>((done) => { resolve = done; });
    let defer = false;
    const rpc = new FakeRpc((method, params) => method === "session.getModel" && defer ? delayed : handler(binding())(method, params));
    const c = new SessionController(rpc, "ws", { models: rpc });
    await c.start();
    defer = true;
    const work = c.refreshBinding();
    const refusal = expect(work).rejects.toMatchObject({ code: change === "dispose" || change === "same-session-restart" ? "UNKNOWN_OUTCOME" : "STALE_BASE" });
    if (change === "selection") await c.setModel({ connectionId: CID, modelId: "mistral" }, null);
    if (change === "event") rpc.push(ev(2, { kind: "session.model_changed", from: binding(), to: binding({ modelId: "qwen" }) }));
    if (change === "newer-refresh") { defer = false; await c.refreshBinding(); }
    if (change === "dispose") c.dispose();
    if (change === "same-session-restart") { defer = false; await c.start(); }
    const before = c.binding;
    resolve(binding({ modelId: "obsolete" }));
    await refusal;
    expect(c.binding).toEqual(before);
    expect(rpc.calls.filter(method => method === "session.setModel")).toHaveLength(change === "selection" ? 1 : 0);
    c.dispose();
  });
});
