/** SDK Streamable HTTP over the shared endpoint/credential/timeout enforcement (ADR 0012/0013).
 * No auth provider or reconnection driver is installed: an approved tools/call is never replayed.
 */
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { McpServerConfig, ModelConnection } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { createHttpTransport, type TransportOptions } from "../models/transport.js";
import { McpCredentialVault } from "./credentials.js";
import { validateMcpServerInput } from "./config.js";

const MAX_BODY = 256 * 1024;
const invalid = () => new DomainError("EGRESS_DENIED", "MCP transport refused an unsupported method, endpoint or request body");

export function createMcpHttpTransport(server: McpServerConfig, vault: McpCredentialVault, options: TransportOptions = {}): StreamableHTTPClientTransport {
  const { createdAt, ...input } = server;
  const checked = validateMcpServerInput(input);
  if (checked.transport.kind !== "http") throw invalid();
  const config = checked.transport;
  const endpoint = new URL(config.url);
  // Reuse the shared egress implementation without registering a model or consulting provider keys.
  const scope: ModelConnection = {
    id: server.id, kind: "openai_compatible", label: "MCP server", baseUrl: config.url,
    allowedHosts: config.allowedHosts, dataPolicy: "cloud_allowed", billing: "unknown", pricing: null,
    credentialRef: config.auth.kind === "none" ? null : config.auth.credentialRef, createdAt,
  };
  const http = createHttpTransport(scope, vault.httpVault(server), { ...options, maxRedirects: 0 });

  return new StreamableHTTPClientTransport(endpoint, {
    redirectPolicy: "same-origin",
    onInsufficientScope: "throw", maxStepUpRetries: 0,
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
    fetch: async (url, init) => {
      const request = new Request(url, init);
      if (request.url !== endpoint.href || (request.method !== "GET" && request.method !== "POST")) throw invalid();
      const body = request.method === "POST" ? await request.text() : undefined;
      if (body !== undefined && new TextEncoder().encode(body).byteLength > MAX_BODY) throw invalid();
      const response = await http.request({
        method: request.method as "GET" | "POST", url: endpoint.href,
        headers: Object.fromEntries(request.headers), ...(body === undefined ? {} : { body }),
        credential: config.auth.kind === "none" ? { kind: "none" } : { kind: "bearer" }, timeoutMs: 60_000,
      }, request.signal);
      const headers = new Headers();
      for (const name of ["content-type", "mcp-session-id", "mcp-protocol-version", "www-authenticate", "retry-after"]) {
        const value = response.header(name); if (value !== null) headers.set(name, value);
      }
      const iterator = response.body[Symbol.asyncIterator]();
      let total = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await iterator.next();
            if (next.done) { controller.close(); return; }
            total += next.value.byteLength;
            if (total > MAX_BODY) throw new DomainError("PROVIDER_UNAVAILABLE", "MCP response exceeds transport budget");
            controller.enqueue(next.value);
          } catch (error) {
            await iterator.return?.(); controller.error(error);
          }
        },
        async cancel() { await iterator.return?.(); },
      });
      return new Response([204, 205, 304].includes(response.status) ? null : stream, { status: response.status, headers });
    },
  });
}
