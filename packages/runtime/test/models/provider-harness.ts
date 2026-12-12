import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelConnection, ProviderKind } from "@agent-studio/contracts";
import { DomainError } from "../../src/domain/errors.js";
import type { ChatRequest, HttpRequest, HttpResponse, HttpTransport, ProviderEvent } from "../../src/models/types.js";

/**
 * Offline replay harness for provider adapters. No network: a fake HttpTransport serves fixture bytes and
 * records every request (method, url, headers, body, credential placement) for assertions.
 *
 * Fixture chunk encoding: a string chunk is UTF-8 encoded as-is; `{ "b64": "..." }` is raw bytes, used to
 * split a stream in the middle of a multibyte UTF-8 sequence.
 */
export type FixtureChunk = string | { readonly b64: string };
export interface FixtureResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly chunks: FixtureChunk[];
}
export interface ProviderFixture {
  readonly name: string;
  readonly op: "stream" | "list";
  readonly response?: FixtureResponse;
  readonly responses?: FixtureResponse[];
  readonly expect?: ProviderEvent[];
  readonly expectModels?: unknown[];
  readonly expectError?: { readonly code: string };
}

export const FIXTURE_ROOT = fileURLToPath(new URL("../../../../fixtures/providers/", import.meta.url));

export function loadFixtures(dir: string): ProviderFixture[] {
  const path = join(FIXTURE_ROOT, dir);
  return readdirSync(path)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(path, f), "utf8")) as ProviderFixture);
}

export function chunkBytes(chunks: FixtureChunk[]): Uint8Array[] {
  const enc = new TextEncoder();
  return chunks.map((c) => (typeof c === "string" ? enc.encode(c) : Uint8Array.from(Buffer.from(c.b64, "base64"))));
}

/** Re-chunks a body one byte per chunk: the harshest boundary case. */
export function byteByByte(chunks: Uint8Array[]): Uint8Array[] {
  const all = Buffer.concat(chunks);
  return [...all].map((b) => Uint8Array.of(b));
}

export interface RecordedRequest {
  readonly request: HttpRequest;
}

export class FakeTransport implements HttpTransport {
  readonly requests: HttpRequest[] = [];
  private next = 0;
  constructor(
    private readonly responses: { status: number; headers?: Record<string, string>; body: Uint8Array[] }[],
    private readonly onChunk?: (index: number) => void,
  ) {}

  async request(request: HttpRequest, signal: AbortSignal): Promise<HttpResponse> {
    if (signal.aborted) throw new DomainError("CANCELLED", "aborted");
    this.requests.push(request);
    const r = this.responses[Math.min(this.next++, this.responses.length - 1)];
    if (!r) throw new DomainError("PROVIDER_UNAVAILABLE", "no fixture response");
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const onChunk = this.onChunk;
    const chunks = r.body;
    async function* body(): AsyncIterable<Uint8Array> {
      for (let i = 0; i < chunks.length; i++) {
        if (signal.aborted) throw new DomainError("CANCELLED", "aborted");
        onChunk?.(i);
        yield chunks[i] as Uint8Array;
      }
    }
    return {
      status: r.status,
      header: (name) => headers.get(name.toLowerCase()) ?? null,
      body: body(),
      text: async (maxBytes) => {
        const all = Buffer.concat(chunks);
        if (all.length > maxBytes) throw new DomainError("PROVIDER_UNAVAILABLE", "body too large");
        return new TextDecoder().decode(all);
      },
    };
  }
}

export function fixtureResponses(f: ProviderFixture, rechunk = false) {
  const list = f.responses ?? (f.response ? [f.response] : []);
  return list.map((r) => {
    const body = chunkBytes(r.chunks);
    return { status: r.status, ...(r.headers ? { headers: r.headers } : {}), body: rechunk ? byteByByte(body) : body };
  });
}

const BASE_URLS: Record<Exclude<ProviderKind, "fake">, string> = {
  openai_compatible: "https://api.openai.example/v1",
  ollama: "http://127.0.0.1:11434",
  anthropic: "https://api.anthropic.example",
  gemini: "https://generativelanguage.example",
  openrouter: "https://openrouter.example/api/v1",
};

export function connectionFor(kind: Exclude<ProviderKind, "fake">): ModelConnection {
  const baseUrl = BASE_URLS[kind];
  return {
    id: "11111111-2222-4333-8444-555555555555",
    kind,
    label: `test ${kind}`,
    baseUrl,
    allowedHosts: [new URL(baseUrl).hostname],
    billing: kind === "ollama" ? "local" : "metered",
    dataPolicy: kind === "ollama" ? "local_only" : "cloud_allowed",
    credentialRef: kind === "ollama" ? null : "agentStudio.credential.00000000-0000-4000-8000-000000000000",
    pricing: null,
    createdAt: "2026-12-09T00:00:00.000Z",
  };
}

export const REQUEST: ChatRequest = {
  modelId: "test-model",
  messages: [
    { role: "system", content: "You are terse." },
    { role: "user", content: "Say hi" },
  ],
  maxOutputTokens: 256,
};

export async function collect(it: AsyncIterable<ProviderEvent>): Promise<ProviderEvent[]> {
  const out: ProviderEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
