import type { ProviderAdapter } from "../types.js";
import { anthropicAdapter } from "./anthropic.js";
import { geminiAdapter } from "./gemini.js";
import { ollamaAdapter } from "./ollama.js";
import { openAiCompatibleAdapter } from "./openai-compatible.js";
import { openRouterAdapter } from "./openrouter.js";

/** The documented-HTTP-API provider adapters (ADR 0012). All network access goes through `ctx.http`. */
export const remoteAdapters: ProviderAdapter[] = [openAiCompatibleAdapter, ollamaAdapter, anthropicAdapter, geminiAdapter, openRouterAdapter];
