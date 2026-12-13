import type { FinishReason, ModelCapabilities } from "@agent-studio/contracts";
import type { AdapterContext, ChatRequest, DiscoveredModel, ProviderAdapter, ProviderEvent } from "../types.js";
import { anthropicMessages } from "../tool-messages.js";
import {
  LIST_TIMEOUT_MS,
  MAX_LIST_PAGES,
  MAX_MODELS,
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
  tokenLimit,
  toolRequestEvent,
} from "../parsers.js";

/**
 * Anthropic Messages API (verified 2026-12-09):
 *  - streaming events: https://platform.claude.com/docs/en/build-with-claude/streaming — message_start (usage),
 *    content_block_start/delta(text_delta, input_json_delta)/stop, message_delta (cumulative usage, stop_reason),
 *    message_stop, ping, error (e.g. overloaded_error ≙ HTTP 529); unknown event types are ignored;
 *  - listing: https://platform.claude.com/docs/en/api/models/list — `data[]` with id, display_name,
 *    max_input_tokens, max_tokens, capabilities.structured_outputs.supported; pagination has_more/last_id/after_id;
 *  - versions: https://platform.claude.com/docs/en/api/versioning — 2023-06-01 defines the incremental SSE format
 *    and remains supported; newer versions only remove request parameters this adapter never sends.
 * The key goes in `x-api-key`, attached by the transport (never by this adapter).
 */
export const ANTHROPIC_VERSION = "2023-06-01";
const CREDENTIAL = { kind: "header", name: "x-api-key" } as const;
const MAX_BLOCKS = 256;

function mapStopReason(reason: string | undefined): FinishReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "unknown";
  }
}

function requestBody(request: ChatRequest): string {
  const system = request.messages.filter((m) => m.role === "system").map((m) => m.content);
  return JSON.stringify({
    model: request.modelId,
    max_tokens: request.maxOutputTokens,
    ...(system.length > 0 ? { system: system.join("\n\n") } : {}),
    messages: anthropicMessages(request.messages),
    ...(request.tools?.length ? { tools: request.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })) } : {}),
    stream: true,
  });
}

async function* streamMessages(ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const res = await ctx.http.request(
    {
      method: "POST",
      url: endpoint(ctx.connection.baseUrl, "/v1/messages"),
      headers: { "content-type": "application/json", accept: "text/event-stream", "anthropic-version": ANTHROPIC_VERSION },
      body: requestBody(request),
      credential: CREDENTIAL,
      timeoutMs: STREAM_TIMEOUT_MS,
    },
    signal,
  );
  if (!isOk(res.status)) {
    yield { type: "error", ...(await httpError(res)) };
    return;
  }
  const tools = new Map<number, { id: string; name: string; args: string }>();
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let stop: FinishReason | null = null;

  for await (const ev of sseEvents(res.body)) {
    const data = parseJsonRecord(ev.data);
    if (!isObject(data)) throw new PermanentProviderError("provider sent a malformed stream record");
    const type = str(data["type"]) ?? ev.event;
    switch (type) {
      case "message_start": {
        const u = obj(obj(data["message"])?.["usage"]);
        if (u) {
          inputTokens = sumInput(u);
          outputTokens = count(u["output_tokens"]);
        }
        break;
      }
      case "content_block_start": {
        const index = blockIndex(data);
        const block = obj(data["content_block"]);
        if (str(block?.["type"]) === "tool_use") tools.set(index, { id: str(block?.["id"]) ?? `toolu_${index}`, name: str(block?.["name"]) ?? "", args: "" });
        break;
      }
      case "content_block_delta": {
        const index = blockIndex(data);
        const delta = obj(data["delta"]);
        const dt = str(delta?.["type"]);
        if (dt === "text_delta") {
          const text = str(delta?.["text"]);
          if (text) yield { type: "text_delta", text };
        } else if (dt === "input_json_delta") {
          const t = tools.get(index);
          if (t) t.args = appendBounded(t.args, str(delta?.["partial_json"]) ?? "");
        }
        // thinking_delta / signature_delta / citations are not surfaced as text.
        break;
      }
      case "content_block_stop": {
        const index = blockIndex(data);
        const t = tools.get(index);
        if (t) {
          tools.delete(index);
          // A tool_use block with no input deltas has input {} (documented streaming behaviour).
          yield toolRequestEvent(t.id, t.name, t.args === "" ? "{}" : t.args);
        }
        break;
      }
      case "message_delta": {
        const reason = str(obj(data["delta"])?.["stop_reason"]);
        if (reason) stop = mapStopReason(reason);
        const u = obj(data["usage"]);
        if (u) {
          outputTokens = count(u["output_tokens"]) ?? outputTokens;
          if (u["input_tokens"] !== undefined && u["input_tokens"] !== null) inputTokens = sumInput(u);
        }
        break;
      }
      case "message_stop":
        throwIfAborted(signal);
        yield { type: "usage", inputTokens, outputTokens };
        yield { type: "finish", reason: stop ?? "unknown" };
        return;
      case "error":
        yield inStreamError(data);
        return;
      default:
        break; // ping and future event types
    }
  }
}

/** Total prompt tokens: uncached input plus cache writes and reads (all billed as input). */
function sumInput(u: Record<string, unknown>): number | null {
  const base = count(u["input_tokens"]);
  if (base === null) return null;
  return base + (count(u["cache_creation_input_tokens"]) ?? 0) + (count(u["cache_read_input_tokens"]) ?? 0);
}

function blockIndex(data: Record<string, unknown>): number {
  const index = count(data["index"]);
  if (index === null || index >= MAX_BLOCKS) throw new PermanentProviderError("provider sent an invalid content block index");
  return index;
}

function toModel(m: unknown): DiscoveredModel | null {
  if (!isObject(m)) return null;
  // Every Messages API model streams (documented); tool support is not established by the listing.
  const caps: Partial<ModelCapabilities> = { streaming: "supported" };
  const structured = obj(obj(m["capabilities"])?.["structured_outputs"])?.["supported"];
  if (typeof structured === "boolean") caps.structuredOutput = structured ? "supported" : "unsupported";
  const ctxTokens = tokenLimit(m["max_input_tokens"]);
  if (ctxTokens !== undefined) caps.contextTokens = ctxTokens;
  const outTokens = tokenLimit(m["max_tokens"]);
  if (outTokens !== undefined) caps.maxOutputTokens = outTokens;
  return discovered(m["id"], m["display_name"], caps);
}

export const anthropicAdapter: ProviderAdapter = {
  kind: "anthropic",
  async listModels(ctx, signal) {
    const all: unknown[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES && all.length < MAX_MODELS; page++) {
      throwIfAborted(signal);
      const query = `?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`;
      const res = await ctx.http.request(
        {
          method: "GET",
          url: endpoint(ctx.connection.baseUrl, `/v1/models${query}`),
          headers: { accept: "application/json", "anthropic-version": ANTHROPIC_VERSION },
          credential: CREDENTIAL,
          timeoutMs: LIST_TIMEOUT_MS,
        },
        signal,
      );
      const body = await readListing(res);
      if (!isObject(body)) break;
      all.push(...arr(body["data"]));
      const last = str(body["last_id"]);
      if (body["has_more"] !== true || !last || last === after) break;
      after = last;
    }
    throwIfAborted(signal);
    return capModels(all.map(toModel));
  },
  stream(ctx, request, signal) {
    return guardStream(signal, () => streamMessages(ctx, request, signal));
  },
};
