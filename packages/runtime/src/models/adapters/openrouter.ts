import type { ModelCapabilities } from "@agent-studio/contracts";
import type { DiscoveredModel, ProviderAdapter } from "../types.js";
import { arr, capModels, discovered, isObject, obj, tokenLimit } from "../parsers.js";
import { openAiLikeAdapter } from "./openai-compatible.js";

/**
 * OpenRouter: OpenAI-compatible chat completions at {base}/chat/completions (base e.g. https://openrouter.ai/api/v1),
 * SSE with `: OPENROUTER PROCESSING` comments and in-stream `{error:{code,message}}` + finish_reason "error".
 * Listing (verified 2026-12-09, https://openrouter.ai/docs/api-reference/models/get-models): `data[]` with `id`,
 * `name`, `context_length` (int|null), `top_provider.max_completion_tokens` (int|null) and `supported_parameters`.
 * Only an explicit "tools" entry marks tool calling supported; otherwise the capability stays unknown (absent).
 */
function parseOpenRouterListing(body: unknown): DiscoveredModel[] {
  const data = isObject(body) ? arr(body["data"]) : [];
  return capModels(
    data.map((m) => {
      if (!isObject(m)) return null;
      const caps: Partial<ModelCapabilities> = {};
      if (arr(m["supported_parameters"]).includes("tools")) caps.toolCalling = "supported";
      const ctx = tokenLimit(m["context_length"]);
      if (ctx !== undefined) caps.contextTokens = ctx;
      const out = tokenLimit(obj(m["top_provider"])?.["max_completion_tokens"]);
      if (out !== undefined) caps.maxOutputTokens = out;
      return discovered(m["id"], m["name"], caps);
    }),
  );
}

export const openRouterAdapter: ProviderAdapter = openAiLikeAdapter("openrouter", parseOpenRouterListing);
