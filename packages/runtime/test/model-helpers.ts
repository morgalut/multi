import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ModelBinding, ModelConnection, ProviderKind } from "@agent-studio/contracts";
import { parseFakeScript, type FakeScript } from "../src/models/adapters/fake.js";
import type { RunTarget } from "../src/models/gateway.js";
import type { AdapterContext, ChatRequest, DiscoveredModel, ProviderAdapter, ProviderEvent } from "../src/models/types.js";

const FIXTURES = fileURLToPath(new URL("../../../fixtures/providers/fake/", import.meta.url));

/** All scripted fake-provider fixtures (fixtures/providers/fake/*.json). */
export function fakeScripts(): FakeScript[] {
  return readdirSync(FIXTURES)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseFakeScript(JSON.parse(readFileSync(`${FIXTURES}${f}`, "utf8"))));
}

export const CLOUD_ID = "22222222-2222-4222-8222-222222222222";
export const CLOUD2_ID = "33333333-3333-4333-8333-333333333333";
export const LOCAL_ID = "44444444-4444-4444-8444-444444444444";

export function conn(id: string, over: Partial<ModelConnection> = {}): ModelConnection {
  return {
    id,
    kind: "openai_compatible",
    label: `conn-${id.slice(0, 4)}`,
    baseUrl: "https://api.example.com/v1",
    allowedHosts: ["api.example.com"],
    billing: "metered",
    dataPolicy: "cloud_allowed",
    credentialRef: null,
    pricing: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    ...over,
  };
}

export function target(connection: ModelConnection, modelId: string): RunTarget {
  const binding: ModelBinding = {
    connectionId: connection.id,
    modelId,
    providerKind: connection.kind,
    capabilityVersion: "0".repeat(64),
    billing: connection.billing,
    dataPolicy: connection.dataPolicy,
    fallback: null,
  };
  return { connection, binding, info: null };
}

export type Script = (attempt: number, request: ChatRequest, ctx: AdapterContext, signal: AbortSignal) => AsyncIterable<ProviderEvent> | ProviderEvent[];

/**
 * A scripted adapter for any provider kind. `scripts[modelId]` decides the events of each attempt;
 * every call is recorded. Models are listed from `models`.
 */
export function scriptedAdapter(kind: ProviderKind, scripts: Record<string, Script>, models: DiscoveredModel[] = []) {
  const calls: Array<{ modelId: string; request: ChatRequest; connectionId: string }> = [];
  const attempts = new Map<string, number>();
  const adapter: ProviderAdapter = {
    kind,
    listModels: async () => models,
    async *stream(ctx, request, signal) {
      calls.push({ modelId: request.modelId, request, connectionId: ctx.connection.id });
      const n = (attempts.get(request.modelId) ?? 0) + 1;
      attempts.set(request.modelId, n);
      const script = scripts[request.modelId];
      if (!script) throw new Error(`no script for ${request.modelId}`);
      yield* script(n, request, ctx, signal);
    },
  };
  return { adapter, calls };
}

export const ok = (text: string): ProviderEvent[] => [
  { type: "text_delta", text },
  { type: "finish", reason: "stop" },
];
export const err = (code: Extract<ProviderEvent, { type: "error" }>["code"], retryable: boolean, retryAfterMs: number | null = null, message = `${code} from provider`): ProviderEvent[] => [
  { type: "error", code, message, retryable, retryAfterMs },
];
