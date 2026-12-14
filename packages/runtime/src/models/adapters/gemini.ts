import type { FinishReason, ModelCapabilities } from "@agent-studio/contracts";
import type { AdapterContext, ChatRequest, DiscoveredModel, ProviderAdapter, ProviderEvent } from "../types.js";
import { geminiContents } from "../tool-messages.js";
import { DomainError } from "../../domain/errors.js";
import {
  LIST_TIMEOUT_MS,
  MAX_LIST_PAGES,
  MAX_MODELS,
  PermanentProviderError,
  STREAM_TIMEOUT_MS,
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
 * Gemini API (verified 2026-12-09):
 *  - listing: https://aistudio.google.com/api-reference/models/list-models — GET /v1beta/models?pageSize&pageToken
 *    → `{ models, nextPageToken }`; Model fields `name` ("models/{id}"), displayName, inputTokenLimit,
 *    outputTokenLimit, supportedGenerationMethods (https://aistudio.google.com/api-reference/models);
 *  - generation: https://aistudio.google.com/api-reference/generate-content — POST
 *    /v1beta/models/{model}:streamGenerateContent (with `alt=sse` for SSE framing), contents[].role user|model,
 *    systemInstruction, generationConfig.maxOutputTokens; responses carry candidates[].content.parts[] (text |
 *    functionCall {id?, name, args}), finishReason, usageMetadata, promptFeedback.blockReason.
 * The key goes in `x-goog-api-key` (attached by the transport); never in the URL query.
 * Invalid keys are reported as HTTP 400 with ErrorInfo reason API_KEY_INVALID (mapped to CREDENTIAL_MISSING).
 */
const CREDENTIAL = { kind: "header", name: "x-goog-api-key" } as const;
const MAX_TOOL_CALLS = 128;

function mapFinish(reason: string, hadTools: boolean): FinishReason {
  switch (reason) {
    case "STOP":
      return hadTools ? "tool_calls" : "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "content_filter";
    case "MALFORMED_FUNCTION_CALL":
    case "UNEXPECTED_TOOL_CALL":
      return "error";
    default:
      return "unknown";
  }
}

const isInvalidKey = (body: unknown): boolean => {
  const details = isObject(body) ? arr(obj(body["error"])?.["details"]) : [];
  return details.some((d) => isObject(d) && d["reason"] === "API_KEY_INVALID");
};

function requestBody(request: ChatRequest, connectionId: string): string {
  const system = request.messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
  return JSON.stringify({
    contents: geminiContents(request.messages, connectionId, request.modelId),
    ...(request.tools?.length ? { tools: [{ functionDeclarations: request.tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.inputSchema })) }] } : {}),
    ...(system.length > 0 ? { systemInstruction: { parts: system } } : {}),
    generationConfig: { maxOutputTokens: request.maxOutputTokens },
  });
}

async function* streamGenerate(ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const res = await ctx.http.request(
    {
      method: "POST",
      url: endpoint(ctx.connection.baseUrl, `/v1beta/models/${encodeURIComponent(request.modelId)}:streamGenerateContent?alt=sse`),
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: requestBody(request, ctx.connection.id),
      credential: CREDENTIAL,
      timeoutMs: STREAM_TIMEOUT_MS,
    },
    signal,
  );
  if (!isOk(res.status)) {
    yield { type: "error", ...(await httpError(res, isInvalidKey)) };
    return;
  }
  let toolCount = 0;
  let finish: FinishReason | null = null;
  let usage: { inputTokens: number | null; outputTokens: number | null } | null = null;

  for await (const ev of sseEvents(res.body)) {
    const data = parseJsonRecord(ev.data);
    if (!isObject(data)) throw new PermanentProviderError("provider sent a malformed stream record");
    if (data["error"] !== undefined && data["error"] !== null) {
      yield inStreamError(data);
      return;
    }
    const um = obj(data["usageMetadata"]);
    if (um) {
      const candidates = count(um["candidatesTokenCount"]);
      const thoughts = count(um["thoughtsTokenCount"]);
      usage = { inputTokens: count(um["promptTokenCount"]), outputTokens: candidates === null && thoughts === null ? null : (candidates ?? 0) + (thoughts ?? 0) };
    }
    if (str(obj(data["promptFeedback"])?.["blockReason"])) finish = "content_filter";
    const candidate = arr(data["candidates"])[0];
    if (!isObject(candidate)) continue;
    for (const part of arr(obj(candidate["content"])?.["parts"])) {
      if (!isObject(part)) continue;
      const fc = obj(part["functionCall"]);
      if (request.tools?.length && part["thoughtSignature"] !== undefined && (!fc || part["thought"] === true)) {
        throw new DomainError("CAPABILITY_UNSUPPORTED", "Gemini returned signed non-tool replay context not supported by this text/tool profile");
      }
      if (part["thought"] === true) continue;
      const text = str(part["text"]);
      if (text) yield { type: "text_delta", text };
      if (fc) {
        if (toolCount >= MAX_TOOL_CALLS) throw new PermanentProviderError("provider sent too many tool calls");
        const args = fc["args"] === undefined ? "{}" : JSON.stringify(fc["args"]);
        const event = toolRequestEvent(str(fc["id"]) ?? `call_${toolCount}`, str(fc["name"]) ?? "", args);
        const signature = part["thoughtSignature"];
        if (signature !== undefined && (typeof signature !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(signature))) {
          throw new DomainError("CAPABILITY_UNSUPPORTED", "Gemini replay signature exceeds this profile's bounds");
        }
        yield signature === undefined ? event : { ...event, providerContext: {
          kind: "gemini", connectionId: ctx.connection.id, modelId: request.modelId, thoughtSignature: signature,
        } };
        toolCount++;
      }
    }
    const reason = str(candidate["finishReason"]);
    if (reason) finish = mapFinish(reason, toolCount > 0);
  }
  throwIfAborted(signal);
  if (finish === null) return; // truncated: the guard reports it
  if (usage) yield { type: "usage", ...usage };
  yield { type: "finish", reason: finish };
}

function toModel(m: unknown): DiscoveredModel | null {
  if (!isObject(m)) return null;
  const name = str(m["name"]);
  if (!name) return null;
  const methods = Array.isArray(m["supportedGenerationMethods"]) ? m["supportedGenerationMethods"] : null;
  // Skip models that cannot generate content at all (embeddings, AQA, ...).
  if (methods && !methods.includes("generateContent") && !methods.includes("streamGenerateContent")) return null;
  const caps: Partial<ModelCapabilities> = {};
  // streamGenerateContent is the streaming transport for generateContent; listings commonly omit it.
  if (methods) caps.streaming = methods.includes("generateContent") || methods.includes("streamGenerateContent") ? "supported" : "unsupported";
  const ctxTokens = tokenLimit(m["inputTokenLimit"]);
  if (ctxTokens !== undefined) caps.contextTokens = ctxTokens;
  const outTokens = tokenLimit(m["outputTokenLimit"]);
  if (outTokens !== undefined) caps.maxOutputTokens = outTokens;
  const id = name.startsWith("models/") ? name.slice("models/".length) : name;
  return discovered(id, m["displayName"], caps);
}

export const geminiAdapter: ProviderAdapter = {
  kind: "gemini",
  async listModels(ctx, signal) {
    const all: unknown[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES && all.length < MAX_MODELS; page++) {
      throwIfAborted(signal);
      const query = `?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`;
      const res = await ctx.http.request(
        { method: "GET", url: endpoint(ctx.connection.baseUrl, `/v1beta/models${query}`), headers: { accept: "application/json" }, credential: CREDENTIAL, timeoutMs: LIST_TIMEOUT_MS },
        signal,
      );
      const body = await readListing(res, isInvalidKey);
      if (!isObject(body)) break;
      all.push(...arr(body["models"]));
      const next = str(body["nextPageToken"]);
      if (!next || next === token) break;
      token = next;
    }
    throwIfAborted(signal);
    return capModels(all.map(toModel));
  },
  stream(ctx, request, signal) {
    return guardStream(signal, () => streamGenerate(ctx, request, signal));
  },
};
