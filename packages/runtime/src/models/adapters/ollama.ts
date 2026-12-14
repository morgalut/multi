import {URL} from 'node:url';
import {isLoopbackHost} from '../transport.js';
import type { FinishReason } from "@agent-studio/contracts";
import type { AdapterContext, ChatRequest, CredentialPlacement, ProviderAdapter, ProviderEvent } from "../types.js";
import { functionTools, ollamaMessages } from "../tool-messages.js";
import {
  LIST_TIMEOUT_MS,
  PermanentProviderError,
  STREAM_TIMEOUT_MS,
  arr,
  boundedProviderMessage,
  capModels,
  count,
  discovered,
  endpoint,
  guardStream,
  httpError,
  isObject,
  isOk,
  ndjsonLines,
  obj,
  parseJsonRecord,
  readListing,
  str,
  throwIfAborted,
  toolRequestEvent,
} from "../parsers.js";

/**
 * Ollama native API (verified 2026-12-09 against https://github.com/ollama/ollama/blob/main/docs/api.md):
 *  - GET {base}/api/tags → `{ models: [{ name, model, details, ... }] }` (no capability data);
 *  - POST {base}/api/chat with `stream: true` → NDJSON records `{ message: { content, tool_calls? }, done }`,
 *    the final one `done: true` with `done_reason`, `prompt_eval_count`, `eval_count`;
 *  - `options.num_predict` bounds output tokens (Modelfile parameter);
 *  - tool calls arrive as `message.tool_calls[].function { name, arguments }` with `arguments` a JSON object.
 * Mid-stream errors are not documented; Ollama emits `{ "error": "..." }` records, handled here.
 * No credential by default; a configured credentialRef (authorized remote endpoint behind a proxy) uses bearer.
 */

const MAX_TOOL_CALLS = 128;

const credential = (ctx: AdapterContext): CredentialPlacement => (ctx.connection.credentialRef ? { kind: "bearer" } : { kind: "none" });

function mapDoneReason(reason: string | undefined, hadTools: boolean): FinishReason {
  if (reason === "length") return "length";
  if (reason === "stop") return hadTools ? "tool_calls" : "stop";
  return "unknown";
}

/** Sampler hint only: the tested Ollama union grammar can fail/loop on code-in-JSON.
 * Use its documented JSON mode for unions, then let the unchanged runtime schema validate the result.
 * This is selected before dispatch, never a retry/fallback and never an execution permission. */
function hasUnion(value:unknown):boolean{
 if(Array.isArray(value))return value.some(hasUnion);
 if(value===null||typeof value!=='object')return false;
 const object=value as Record<string,unknown>;
 return Array.isArray(object['anyOf'])||Array.isArray(object['oneOf'])||Object.values(object).some(hasUnion);
}

/** Grammar hint, never validation: avoid union productions while retaining both exact edit forms.
 * Runtime v3 validation still requires exactly one of text or replacements and checks all bounds. */
const CODE_V3_SAMPLING_HINT={type:'object',properties:{version:{type:'integer',const:3},edits:{type:'array',maxItems:16,items:{type:'object',properties:{path:{type:'string'},text:{type:['string','null']},replacements:{type:'array',items:{type:'object',properties:{oldText:{type:'string'},newText:{type:'string'}},required:['oldText','newText'],additionalProperties:false}}},required:['path'],additionalProperties:false}},done:{type:'boolean'}},required:['version','edits','done'],additionalProperties:false};
async function* streamChat(ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const structured=request.responseFormat && ctx.connection.baseUrl && isLoopbackHost(new URL(ctx.connection.baseUrl).hostname);
  const codeV3=typeof request.responseFormat==='object'&&request.responseFormat!==null&&obj(obj(request.responseFormat['properties'])?.['version'])?.['const']===3;
  const res = await ctx.http.request(
    {
      method: "POST",
      url: endpoint(ctx.connection.baseUrl, "/api/chat"),
      headers: { "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify({
        model: request.modelId,
        messages: ollamaMessages(request.messages),
        ...(request.tools?.length ? { tools: functionTools(request.tools) } : {}),
        stream: true,
        ...(structured ? {format:codeV3?CODE_V3_SAMPLING_HINT:hasUnion(request.responseFormat)?'json':request.responseFormat,think:false} : {}),
        options: { num_predict: request.maxOutputTokens, ...(structured ? {temperature:codeV3?0.2:0}: {}) },
      }),
      credential: credential(ctx),
      timeoutMs: STREAM_TIMEOUT_MS,
    },
    signal,
  );
  if (!isOk(res.status)) {
    yield { type: "error", ...(await httpError(res)) };
    return;
  }
  let toolCount = 0;
  for await (const line of ndjsonLines(res.body)) {
    const rec = parseJsonRecord(line);
    if (!isObject(rec)) throw new PermanentProviderError("provider sent a malformed stream record");
    const error = rec["error"];
    if (error !== undefined && error !== null) {
      const msg = typeof error === "string" ? error : (str(obj(error)?.["message"]) ?? "provider reported a stream error");
      yield { type: "error", code: "PROVIDER_UNAVAILABLE", message: boundedProviderMessage(msg), retryable: false, retryAfterMs: null };
      return;
    }
    const message = obj(rec["message"]);
    const content = str(message?.["content"]);
    if (content) yield { type: "text_delta", text: content };
    for (const tc of arr(message?.["tool_calls"])) {
      const fn = isObject(tc) ? obj(tc["function"]) : undefined;
      if (!fn) continue;
      if (toolCount >= MAX_TOOL_CALLS) throw new PermanentProviderError("provider sent too many tool calls");
      const rawArgs = fn["arguments"];
      const args = typeof rawArgs === "string" ? rawArgs : rawArgs === undefined ? "{}" : JSON.stringify(rawArgs);
      const id = (isObject(tc) ? str(tc["id"]) : undefined) ?? `call_${toolCount}`;
      yield toolRequestEvent(id, str(fn["name"]) ?? "", args);
      toolCount++;
    }
    if (rec["done"] === true) {
      throwIfAborted(signal);
      yield { type: "usage", inputTokens: count(rec["prompt_eval_count"]), outputTokens: count(rec["eval_count"]) };
      yield { type: "finish", reason: mapDoneReason(str(rec["done_reason"]), toolCount > 0) };
      return;
    }
  }
}

export const ollamaAdapter: ProviderAdapter = {
  kind: "ollama",
  async listModels(ctx, signal) {
    throwIfAborted(signal);
    const res = await ctx.http.request(
      { method: "GET", url: endpoint(ctx.connection.baseUrl, "/api/tags"), headers: { accept: "application/json" }, credential: credential(ctx), timeoutMs: LIST_TIMEOUT_MS },
      signal,
    );
    const body = await readListing(res);
    throwIfAborted(signal);
    const models = isObject(body) ? arr(body["models"]) : [];
    return capModels(models.map((m) => (isObject(m) ? discovered(m["model"] ?? m["name"], m["name"],
      arr(m["capabilities"]).includes("tools") ? { toolCalling: "supported" } : {}) : null)));
  },
  stream(ctx, request, signal) {
    return guardStream(signal, () => streamChat(ctx, request, signal));
  },
};
