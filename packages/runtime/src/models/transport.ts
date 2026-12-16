import type { ModelConnection } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { CredentialVault } from "./credentials.js";
import { ProviderError } from "./errors.js";
import type { HttpRequest, HttpResponse, HttpTransport } from "./types.js";

/**
 * The ONLY network path for model providers (ADR 0012). One transport is bound to one connection.
 * Every check runs before any byte leaves the process; the secret is attached last, only to an
 * allowlisted origin, and is never sent to a redirect target on another origin.
 */
export interface TransportOptions {
  /** Injected for tests; defaults to Node's global fetch. */
  readonly fetch?: typeof fetch;
  /** Time allowed until response headers arrive (connect + TLS + server think time). Default 15 s. */
  readonly connectTimeoutMs?: number;
  /** Max silence between two body chunks. Default 60 s. */
  readonly idleTimeoutMs?: number;
  /** Max same-origin redirects followed (hard cap 3). Default 3. */
  readonly maxRedirects?: number;
}

export const TRANSPORT_DEFAULTS = Object.freeze({ connectTimeoutMs: 15_000, idleTimeoutMs: 60_000, maxRedirects: 3, maxRequestTimeoutMs: 30 * 60_000 });

/** Caller-provided headers that could carry or smuggle authorization; only the transport attaches credentials. */
const FORBIDDEN_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "x-goog-api-key", "cookie", "host"]);
/** Query parameters that would put a credential in a URL (logged by proxies/servers); refused outright. */
const CREDENTIAL_QUERY = /^(?:key|api[_-]?key|apikey|access[_-]?token|token|secret|password|auth)$/i;
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Loopback = `localhost`, an IPv4 literal in 127.0.0.0/8, or `[::1]`. Applied to WHATWG-parsed hostnames, so
 * shorthand/hex IPv4 forms are already normalized (e.g. `127.1` -> `127.0.0.1`). Other names (including
 * `*.localhost`) are not loopback. Note: `localhost` is trusted to resolve to loopback (OS resolver).
 */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "[::1]" || h === "::1") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) && octets[0] === 127;
}

function egress(message: string): DomainError {
  return new DomainError("EGRESS_DENIED", message);
}

function effectivePort(u: URL): string {
  return u.port || (u.protocol === "https:" ? "443" : "80");
}

/**
 * Validates one absolute URL against a connection's egress policy. Throws EGRESS_DENIED. Exported so
 * connection upserts can reuse exactly the same rules. Messages contain the host only, never the query.
 */
export function checkEgress(raw: string, connection: Pick<ModelConnection, "allowedHosts" | "dataPolicy">): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw egress("invalid provider URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw egress(`scheme ${url.protocol} is not allowed`);
  if (url.username !== "" || url.password !== "") throw egress("credentials in URLs are not allowed");
  for (const name of url.searchParams.keys()) {
    if (CREDENTIAL_QUERY.test(name)) throw egress("credentials in URL query parameters are not allowed");
  }
  const host = url.hostname.toLowerCase();
  if (!connection.allowedHosts.includes(host)) throw egress(`host ${host} is not in this connection's allowlist`);
  const loopback = isLoopbackHost(host);
  if (!loopback && url.protocol !== "https:") throw egress(`https is required for non-loopback host ${host}`);
  if (connection.dataPolicy === "local_only" && !loopback) throw egress(`local_only connection may only contact loopback hosts (got ${host})`);
  return url;
}

interface Signals {
  readonly caller: AbortSignal;
  readonly total: AbortSignal;
  readonly connect: AbortController;
  readonly combined: AbortSignal;
}

function mapFailure(e: unknown, s: Signals): DomainError {
  if (s.caller.aborted) return new DomainError("CANCELLED", "provider request cancelled");
  if (s.total.aborted) return new ProviderError("PROVIDER_UNAVAILABLE", "provider request timed out");
  if (s.connect.signal.aborted) return new ProviderError("PROVIDER_UNAVAILABLE", "provider did not respond in time", true);
  if (e instanceof DomainError) return e;
  // Never include the provider's error text: it may echo URLs or headers. Only the errno-style code.
  const cause = (e as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === "string" && /^[A-Z_]{2,40}$/.test(cause.code) ? ` (${cause.code})` : "";
  return new ProviderError("PROVIDER_UNAVAILABLE", `network error${code}`, true);
}

class Response_ implements HttpResponse {
  private consumed = false;
  readonly body: AsyncIterable<Uint8Array>;

  constructor(
    private readonly res: globalThis.Response,
    private readonly signals: Signals,
    private readonly idleTimeoutMs: number,
  ) {
    this.body = { [Symbol.asyncIterator]: () => this.chunks()[Symbol.asyncIterator]() };
  }

  get status(): number {
    return this.res.status;
  }

  header(name: string): string | null {
    return this.res.headers.get(name);
  }

  async text(maxBytes: number): Promise<string> {
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of this.body) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new ProviderError("PROVIDER_UNAVAILABLE", `provider response exceeds ${maxBytes} bytes`);
      parts.push(chunk);
    }
    const all = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      all.set(p, off);
      off += p.byteLength;
    }
    return new TextDecoder("utf-8").decode(all);
  }

  private async *chunks(): AsyncGenerator<Uint8Array> {
    if (this.consumed) throw new DomainError("INTERNAL", "provider response body already consumed");
    this.consumed = true;
    const stream = this.res.body;
    if (!stream) return;
    const reader = stream.getReader();
    try {
      for (;;) {
        const r = await this.readWithIdle(reader);
        if (r.done) return;
        if (r.value) yield r.value;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  private readWithIdle(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<{ done: boolean; value?: Uint8Array | undefined }> {
    const s = this.signals;
    return new Promise((resolve, reject) => {
      const fail = (e: DomainError) => {
        cleanup();
        reader.cancel().catch(() => {});
        reject(e);
      };
      const onAbort = () => fail(mapFailure(undefined, s));
      const timer = setTimeout(() => fail(new ProviderError("PROVIDER_UNAVAILABLE", "provider stream stalled (idle timeout)")), this.idleTimeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        s.combined.removeEventListener("abort", onAbort);
      };
      if (s.combined.aborted) return onAbort();
      s.combined.addEventListener("abort", onAbort, { once: true });
      reader.read().then(
        (r) => {
          cleanup();
          resolve(r);
        },
        (e: unknown) => {
          cleanup();
          reject(mapFailure(e, s));
        },
      );
    });
  }
}

export function createHttpTransport(connection: ModelConnection, vault: CredentialVault, opts: TransportOptions = {}): HttpTransport {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const connectTimeoutMs = Math.max(1, opts.connectTimeoutMs ?? TRANSPORT_DEFAULTS.connectTimeoutMs);
  const idleTimeoutMs = Math.max(1, opts.idleTimeoutMs ?? TRANSPORT_DEFAULTS.idleTimeoutMs);
  const maxRedirects = Math.min(TRANSPORT_DEFAULTS.maxRedirects, Math.max(0, opts.maxRedirects ?? TRANSPORT_DEFAULTS.maxRedirects));

  return {
    async request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse> {
      if (signal.aborted) throw new DomainError("CANCELLED", "provider request cancelled");
      if (req.method !== "GET" && req.method !== "POST") throw egress("method not allowed");
      if (req.streamBody && (req.body !== undefined || req.method !== "POST")) throw new DomainError("INVALID_MESSAGE", "invalid streaming upload request");
      let url = checkEgress(req.url, connection);

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        const lower = name.toLowerCase();
        if (FORBIDDEN_HEADERS.has(lower)) throw new DomainError("POLICY_DENIED", `header ${lower} may only be set by the transport`);
        if (!HEADER_TOKEN.test(name) || /[\r\n\0]/.test(value)) throw new DomainError("INVALID_MESSAGE", "invalid request header");
        headers[lower] = value;
      }
      const placement = req.credential;
      if (placement.kind !== "none") {
        const name = placement.kind === "bearer" ? "authorization" : placement.name.toLowerCase();
        if (placement.kind === "header" && (!HEADER_TOKEN.test(name) || name === "host" || name === "cookie" || name === "proxy-authorization")) {
          throw new DomainError("INVALID_MESSAGE", "invalid credential header name");
        }
        // Attached only after every policy check above; the value never appears in any message.
        const secret = vault.get(connection.id);
        if (secret === undefined) throw new DomainError("CREDENTIAL_MISSING", `no credential provided for connection ${connection.label}`);
        headers[name] = placement.kind === "bearer" ? `Bearer ${secret}` : secret;
      }

      const timeoutMs = Math.min(TRANSPORT_DEFAULTS.maxRequestTimeoutMs, Math.max(1, Math.floor(req.timeoutMs)));
      const total = AbortSignal.timeout(timeoutMs);
      const connect = new AbortController();
      const signals: Signals = { caller: signal, total, connect, combined: AbortSignal.any([signal, total, connect.signal]) };

      let method: "GET" | "POST" = req.method;
      let body = req.body;
      for (let hop = 0; ; hop++) {
        const timer = setTimeout(() => connect.abort(), req.quietMs ?? connectTimeoutMs);
        let res: globalThis.Response;
        try {
          res = await doFetch(url, { method, headers, ...(req.streamBody ? {body: req.streamBody as unknown as NonNullable<NonNullable<Parameters<typeof globalThis.fetch>[1]>["body"]>, duplex: "half" as const} : body !== undefined ? { body } : {}), redirect: "manual", signal: signals.combined });
        } catch (e) {
          throw mapFailure(e, signals);
        } finally {
          clearTimeout(timer);
        }
        if (!REDIRECTS.has(res.status)) return new Response_(res, signals, req.quietMs ?? idleTimeoutMs);

        await res.body?.cancel().catch(() => {});
        if (req.streamBody || req.allowRedirects === false) throw egress("this request cannot be redirected or replayed");
        const location = res.headers.get("location");
        if (!location) throw new ProviderError("PROVIDER_UNAVAILABLE", `provider redirect (${res.status}) without a location`);
        if (hop >= maxRedirects) throw egress("too many provider redirects");
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw egress("invalid provider redirect location");
        }
        // Same scheme + host + port only: no downgrade, no credential forwarding to another origin.
        if (next.protocol !== url.protocol || next.hostname.toLowerCase() !== url.hostname.toLowerCase() || effectivePort(next) !== effectivePort(url)) {
          throw egress("provider redirected to a different origin; not followed");
        }
        url = checkEgress(next.href, connection);
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          body = undefined;
          delete headers["content-type"];
        }
      }
    },
  };
}

/** Transport for connections that must not use the network at all (the fake provider). */
export const denyAllTransport: HttpTransport = {
  request(): Promise<HttpResponse> {
    return Promise.reject(egress("this connection has no network egress"));
  },
};
