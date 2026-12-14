import type { FinishReason, ProviderKind } from "@agent-studio/contracts";
import type { AdapterContext, ChatRequest, CredentialPlacement, DiscoveredModel, ProviderAdapter, ProviderEvent } from "../types.js";
import { functionTools, openAiMessages } from "../tool-messages.js";
import {
  LIST_TIMEOUT_MS,
  PermanentProviderError,
  STREAM_TIMEOUT_MS,
  appendBounded,
  arr,
  capModels,
  count,
  discovered,
  endpoint,
  guardStream,
  httpError,
  inStreamError,
  isObject,
  isOk,
  obj,
  parseJsonRecord,
  readListing,
  sseEvents,
  str,
  throwIfAborted,
  toolRequestEvent,
} from "../parsers.js";

/**
 * OpenAI Chat Completions wire format (also served by OpenRouter, vLLM, llama.cpp, LM Studio, ...).
 * Reference: https://platform.openai.com/docs/api-reference/chat/create-streaming (stream:true,
 * stream_options.include_usage, `data: [DONE]`) and https://platform.openai.com/docs/api-reference/models/list.
 * Official OpenAI uses `max_completion_tokens` (verified against the current API reference and a live
 * unsupported_parameter response on2026-12-10). Other compatible servers retain `max_tokens`.
 */

const MAX_TOOL_CALLS = 128;

export function mapOpenAiFinish(reason: string): FinishReason {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return "unknown";
  }
}

export function openAiChatBody(request: ChatRequest, officialOpenAi = false): string {
  return JSON.stringify({
    model: request.modelId,
    messages: openAiMessages(request.messages),
    ...(request.tools?.length ? { tools: functionTools(request.tools) } : {}),
    stream: true,
    stream_options: { include_usage: true },
    ...(officialOpenAi ? { max_completion_tokens: request.maxOutputTokens } : { max_tokens: request.maxOutputTokens }),
  });
}

/** A declared no-auth compatible endpoint can be local; the official API still requires a key. */
function credentialFor(ctx: AdapterContext): CredentialPlacement {
  if (ctx.connection.kind !== "openai_compatible" || ctx.connection.credentialRef !== null) return { kind: "bearer" };
  const target = new URL(endpoint(ctx.connection.baseUrl, "/models"));
  return target.hostname === "api.openai.com" ? { kind: "bearer" } : { kind: "none" };
}

async function* streamChat(ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const url = endpoint(ctx.connection.baseUrl, "/chat/completions");
  const target = new URL(url);
  const officialOpenAi = ctx.connection.kind === "openai_compatible" && target.protocol === "https:" && target.hostname === "api.openai.com";
  const res = await ctx.http.request(
    {
      method: "POST",
      url,
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: openAiChatBody(request, officialOpenAi),
      credential: credentialFor(ctx),
      timeoutMs: STREAM_TIMEOUT_MS,
    },
    signal,
  );
  if (!isOk(res.status)) {
    yield { type: "error", ...(await httpError(res)) };
    return;
  }
  const tools = new Map<number, { id: string; name: string; args: string }>();
  let finish: FinishReason | null = null;
  let usage: { inputTokens: number | null; outputTokens: number | null } | null = null;

  for await (const ev of sseEvents(res.body)) {
    if (ev.data === "[DONE]") break;
    const chunk = parseJsonRecord(ev.data);
    if (!isObject(chunk)) throw new PermanentProviderError("provider sent a malformed stream record");
    if (chunk["error"] !== undefined && chunk["error"] !== null) {
      yield inStreamError(chunk);
      return;
    }
    const u = obj(chunk["usage"]);
    if (u) usage = { inputTokens: count(u["prompt_tokens"]), outputTokens: count(u["completion_tokens"]) };
    for (const choice of arr(chunk["choices"])) {
      if (!isObject(choice) || (count(choice["index"]) ?? 0) !== 0) continue;
      const delta = obj(choice["delta"]);
      const content = str(delta?.["content"]);
      if (content) yield { type: "text_delta", text: content };
      for (const tc of arr(delta?.["tool_calls"])) {
        if (!isObject(tc)) continue;
        const index = count(tc["index"]) ?? 0;
        if (index >= MAX_TOOL_CALLS) throw new PermanentProviderError("provider sent too many tool calls");
        const entry = tools.get(index) ?? { id: "", name: "", args: "" };
        const id = str(tc["id"]);
        if (id && entry.id === "") entry.id = id;
        const fn = obj(tc["function"]);
        const name = str(fn?.["name"]);
        if (name && entry.name === "") entry.name = name;
        entry.args = appendBounded(entry.args, str(fn?.["arguments"]) ?? "");
        tools.set(index, entry);
      }
      const reason = str(choice["finish_reason"]);
      if (reason === "error") {
        yield { type: "error", code: "PROVIDER_UNAVAILABLE", message: "provider reported an error finish", retryable: false, retryAfterMs: null };
        return;
      }
      if (reason) finish = mapOpenAiFinish(reason);
    }
  }
  throwIfAborted(signal);
  if (finish === null) return; // truncated: the guard reports it
  for (const [index, t] of [...tools.entries()].sort((a, b) => a[0] - b[0])) {
    yield toolRequestEvent(t.id || `call_${index}`, t.name, t.args === "" ? "{}" : t.args);
  }
  if (usage) yield { type: "usage", ...usage };
  yield { type: "finish", reason: finish === "stop" && tools.size > 0 ? "tool_calls" : finish };
}

/** Shared adapter for OpenAI-compatible chat endpoints; `parseListing` differs per provider. */
export function openAiLikeAdapter(kind: ProviderKind, parseListing: (body: unknown) => DiscoveredModel[]): ProviderAdapter {
  return {
    kind,
    async listModels(ctx, signal) {
      throwIfAborted(signal);
      const res = await ctx.http.request(
        { method: "GET", url: endpoint(ctx.connection.baseUrl, "/models"), headers: { accept: "application/json" }, credential: credentialFor(ctx), timeoutMs: LIST_TIMEOUT_MS },
        signal,
      );
      const body = await readListing(res);
      throwIfAborted(signal);
      return parseListing(body);
    },
    stream(ctx, request, signal) {
      return guardStream(signal, () => streamChat(ctx, request, signal));
    },
  };
}

/** Generic `/models` listing: ids only. A listing never establishes tool support or limits. */
function parseOpenAiListing(body: unknown): DiscoveredModel[] {
  const data = isObject(body) ? arr(body["data"]) : [];
  return capModels(data.map((m) => (isObject(m) ? discovered(m["id"], m["id"], {}) : null)));
}

export const openAiCompatibleAdapter: ProviderAdapter = openAiLikeAdapter("openai_compatible", parseOpenAiListing);
