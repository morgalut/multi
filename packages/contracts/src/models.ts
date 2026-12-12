import { z } from "zod";
import { Uuid, UtcTimestamp } from "./entities.js";

/**
 * Stage 03 model gateway contracts (DESIGN §5, ADR 0012). Additive: carried by runtime protocol v3.
 * No secret ever appears in these shapes: connections hold a SecretStorage *reference* only.
 */

export const ProviderKind = z.enum(["fake", "openai_compatible", "ollama", "anthropic", "gemini", "openrouter"]);
export type ProviderKind = z.infer<typeof ProviderKind>;

/** DESIGN §5 billing classes. `unknown` is never treated as free. */
export const BillingClass = z.enum(["subscription", "metered", "free_quota", "local", "unknown"]);
export type BillingClass = z.infer<typeof BillingClass>;

/** Where prompt data may go. `local_only` connections must resolve to loopback (or no network). */
export const DataPolicy = z.enum(["local_only", "cloud_allowed"]);
export type DataPolicy = z.infer<typeof DataPolicy>;

/** Tri-state capability: anything not proven `supported` is disabled. */
export const CapabilityState = z.enum(["supported", "unsupported", "unknown"]);
export type CapabilityState = z.infer<typeof CapabilityState>;

const HostName = z.string().min(1).max(253).regex(/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/);
const MicroUsd = z.number().int().nonnegative().max(1_000_000_000);
const Label = z.string().min(1).max(128);
export const ModelId = z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/);

/** Optional user-entered prices (micro-USD per million tokens). Absent => cost is unknown (null), never 0. */
export const Pricing = z.strictObject({ inputPerMTok: MicroUsd, outputPerMTok: MicroUsd });
export type Pricing = z.infer<typeof Pricing>;

export const ModelConnection = z.strictObject({
  id: Uuid,
  kind: ProviderKind,
  label: Label,
  /** Absolute http(s) base URL; null only for `fake`. Remote (non-loopback) URLs must be https. */
  baseUrl: z.string().max(2048).nullable(),
  /** Explicit egress allowlist: exact hostnames this connection may contact (baseUrl's host must be listed). */
  allowedHosts: z.array(HostName).max(16),
  billing: BillingClass,
  dataPolicy: DataPolicy,
  /** SecretStorage key for the API key, or null for no-auth endpoints (fake, local Ollama). */
  credentialRef: z.string().max(256).regex(/^agentStudio\.credential\.[0-9a-f-]{36}$/).nullable(),
  pricing: Pricing.nullable(),
  createdAt: UtcTimestamp,
});
export type ModelConnection = z.infer<typeof ModelConnection>;

export const ModelConnectionInput = ModelConnection.omit({ createdAt: true });
export type ModelConnectionInput = z.infer<typeof ModelConnectionInput>;

export const ModelCapabilities = z.strictObject({
  streaming: CapabilityState,
  toolCalling: CapabilityState,
  structuredOutput: CapabilityState,
  cancellation: CapabilityState,
  /** Context window in tokens, null when the provider does not report it. */
  contextTokens: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
});
export type ModelCapabilities = z.infer<typeof ModelCapabilities>;

export const ModelInfo = z.strictObject({
  connectionId: Uuid,
  modelId: ModelId,
  displayName: Label,
  capabilities: ModelCapabilities,
  /** sha256 hex of the canonical capability probe result; bindings pin it. */
  capabilityVersion: z.string().regex(/^[0-9a-f]{64}$/),
  probedAt: UtcTimestamp,
});
export type ModelInfo = z.infer<typeof ModelInfo>;

export const ModelRef = z.strictObject({ connectionId: Uuid, modelId: ModelId });
export type ModelRef = z.infer<typeof ModelRef>;

/** DESIGN §3 ModelBinding. `fallback` is only ever used if the user configured it explicitly. */
export const ModelBinding = z.strictObject({
  connectionId: Uuid,
  modelId: ModelId,
  providerKind: ProviderKind,
  capabilityVersion: z.string().regex(/^[0-9a-f]{64}$/),
  billing: BillingClass,
  dataPolicy: DataPolicy,
  fallback: ModelRef.nullable(),
});
export type ModelBinding = z.infer<typeof ModelBinding>;

/** Token/cost accounting. null = not reported / not computable. Unknown cost is null, never 0. */
export const Usage = z.strictObject({
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  costMicroUsd: MicroUsd.nullable(),
  billing: BillingClass,
});
export type Usage = z.infer<typeof Usage>;

export const FinishReason = z.enum(["stop", "length", "tool_calls", "content_filter", "cancelled", "error", "unknown"]);
export type FinishReason = z.infer<typeof FinishReason>;

// ---- Runtime protocol v3 methods (additive; v1/v2 shapes stay frozen) ----
export const MODEL_PROTOCOL_VERSION = 3 as const;

export const ModelRuntimeMethods = {
  "models.connections.list": { params: z.strictObject({}), result: z.array(ModelConnection).max(64) },
  "models.connections.upsert": { params: z.strictObject({ connection: ModelConnectionInput }), result: ModelConnection },
  "models.connections.remove": { params: z.strictObject({ connectionId: Uuid }), result: z.strictObject({ removed: z.boolean() }) },
  /**
   * Hands the worker an API key for this session of the worker process only (memory; never persisted,
   * logged or echoed). The extension reads it from SecretStorage by the connection's credentialRef.
   */
  "models.credentials.provide": { params: z.strictObject({ connectionId: Uuid, secret: z.string().min(1).max(8192) }), result: z.strictObject({ accepted: z.literal(true) }) },
  "models.credentials.clear": { params: z.strictObject({ connectionId: Uuid }), result: z.strictObject({ cleared: z.boolean() }) },
  /** Lists models of one connection and probes capabilities (network only within its allowlist). */
  "models.probe": { params: z.strictObject({ connectionId: Uuid }), result: z.array(ModelInfo).max(500) },
  /** Cached probe results for all connections (no network). */
  "models.list": { params: z.strictObject({}), result: z.array(ModelInfo).max(2000) },
  "session.getModel": { params: z.strictObject({ sessionId: Uuid }), result: ModelBinding.nullable() },
  /** Binds the session's model for future runs; running runs keep their pinned binding. */
  "session.setModel": { params: z.strictObject({ sessionId: Uuid, model: ModelRef, fallback: ModelRef.nullable() }), result: ModelBinding },
} as const;
export type ModelRuntimeMethod = keyof typeof ModelRuntimeMethods;
export type ModelParams<M extends ModelRuntimeMethod> = z.infer<(typeof ModelRuntimeMethods)[M]["params"]>;
export type ModelResult<M extends ModelRuntimeMethod> = z.infer<(typeof ModelRuntimeMethods)[M]["result"]>;
