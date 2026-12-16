import type { ErrorCode, FinishReason, ModelCapabilities, ModelConnection, ProviderKind } from "@agent-studio/contracts";

/**
 * Stage 03 model gateway ports (ADR 0012). Frozen for the stage: adapters, gateway and transport
 * are built against these. Domain code imports types only; no SDK/network imports here.
 */

/** A tool call the assistant made earlier in the conversation (Stage 04, additive). */
export interface ProviderToolContext {
  readonly kind: "gemini";
  readonly connectionId: string;
  readonly modelId: string;
  /** Opaque replay bytes only; never displayed, persisted as reasoning, or used for authorization. */
  readonly thoughtSignature: string;
}
export interface AssistantToolCall {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
  readonly providerContext?: ProviderToolContext;
}

export type ChatMessage =
  | { readonly role: "system" | "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string; readonly toolCalls?: readonly AssistantToolCall[] }
  /** Result of an executed (or denied) tool call, fed back to the model as untrusted data. */
  | { readonly role: "tool"; readonly toolCallId: string; readonly name: string; readonly content: string; readonly isError: boolean };

/** Request-side tool definition (Stage 04). `name` is the provider-safe namespaced id. */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema object for the arguments. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ChatRequest {
  /** Optional trusted structured-output hint; adapters may support it without granting tool authority. */
  readonly responseFormat?: "json" | Readonly<Record<string, unknown>>;
  readonly modelId: string;
  readonly messages: readonly ChatMessage[];
  /** Hard upper bound requested from the provider; the gateway always sets it. */
  readonly maxOutputTokens: number;
  /** Tools the model may request. Omitted/empty => no tool definitions are sent. */
  readonly tools?: readonly ToolSpec[];
}

/** Normalized provider stream events (DESIGN §5). Provider output is untrusted data. */
export type ProviderEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_request";
      readonly id: string;
      readonly name: string;
      /** Raw (possibly malformed) argument JSON text, bounded by the gateway. */
      readonly argumentsJson: string;
      /** True only if argumentsJson parsed to a JSON object. */
      readonly valid: boolean;
      readonly error: string | null;
      readonly providerContext?: ProviderToolContext;
    }
  | { readonly type: "usage"; readonly inputTokens: number | null; readonly outputTokens: number | null }
  | { readonly type: "finish"; readonly reason: FinishReason }
  | {
      readonly type: "error";
      readonly code: ErrorCode;
      /** Redacted, bounded message; never contains credentials or request bodies. */
      readonly message: string;
      /** Safe to retry: the provider produced no output and the failure is transient (429, 5xx, connect). */
      readonly retryable: boolean;
      readonly retryAfterMs: number | null;
    };

/** How the transport attaches the connection's secret. Adapters never see the secret itself. */
export type CredentialPlacement =
  | { readonly kind: "none" }
  | { readonly kind: "bearer" }
  | { readonly kind: "header"; readonly name: string };

export interface HttpRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  /** Must not contain authorization material; the transport rejects such headers. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Human-approved GGUF upload only; never retried or redirected. */
  readonly streamBody?: AsyncIterable<Uint8Array>;
  /** Human model-store mutations must never be replayed through a redirect. */
  readonly allowRedirects?: boolean;
  readonly credential: CredentialPlacement;
  /** Per-request wall-clock cap; the transport also enforces connect and idle-read timeouts. */
  readonly timeoutMs: number;
  /** Longer silence allowed before headers and between chunks, for local inference; never beyond `timeoutMs`. */
  readonly quietMs?: number;
}

export interface HttpResponse {
  readonly status: number;
  header(name: string): string | null;
  /** Streaming body; ends early (with a CANCELLED/PROVIDER_UNAVAILABLE DomainError) on abort or timeout. */
  readonly body: AsyncIterable<Uint8Array>;
  /** Reads the whole body, capped at `maxBytes` (throws PROVIDER_UNAVAILABLE above the cap). */
  text(maxBytes: number): Promise<string>;
}

/**
 * The ONLY network path for providers. Bound to one connection: enforces its allowlist, https for
 * non-loopback hosts, manual redirects (cross-host or downgrade => EGRESS_DENIED, no credential
 * forwarding), timeouts, and attaches the in-memory secret. Throws DomainError on policy violations.
 */
export interface HttpTransport {
  request(request: HttpRequest, signal: AbortSignal): Promise<HttpResponse>;
}

/** What a provider's model listing reports. Listing never implies tool support (DESIGN §5). */
export interface DiscoveredModel {
  readonly modelId: string;
  readonly displayName: string;
  readonly capabilities: Partial<ModelCapabilities>;
}

export interface AdapterContext {
  readonly connection: ModelConnection;
  readonly http: HttpTransport;
}

/** One adapter per provider kind; stateless. */
export interface ProviderAdapter {
  readonly kind: ProviderKind;
  listModels(ctx: AdapterContext, signal: AbortSignal): Promise<DiscoveredModel[]>;
  /** Streams one completion. Must end with exactly one `finish` or `error` event; abort => CANCELLED. */
  stream(ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}
