/** Explicit OAuth lifecycle using pinned SDK PKCE/issuer checks. Never installed as a retry handler. */
import { randomBytes } from "node:crypto";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState, type StoredOAuthTokens, type StoredOAuthClientInformation } from "@modelcontextprotocol/client";
import type { McpServerConfig, ModelConnection } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { createHttpTransport, checkEgress, isLoopbackHost, type TransportOptions } from "../models/transport.js";
import { CredentialVault } from "../models/credentials.js";
import { validateMcpServerInput } from "./config.js";
const denied = () => new DomainError("POLICY_DENIED", "MCP OAuth callback is invalid, expired or already consumed");
const failed = () => new DomainError("PROVIDER_UNAVAILABLE", "MCP OAuth failed; check configured authorization hosts and retry explicitly");
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export class McpOAuthFlow implements OAuthClientProvider {
  readonly redirectUrl: string;
  readonly clientMetadata;
  private readonly nonce = randomBytes(32).toString("hex");
  private readonly expiresAt = Date.now() + 5 * 60_000;
  private readonly controller = new AbortController();
  private verifier = "";
  private client: StoredOAuthClientInformation | undefined;
  private token: StoredOAuthTokens | undefined;
  private discovery: OAuthDiscoveryState | undefined;
  private authorizationUrl: string | undefined;
  private consumed = false;
  private begun = false;
  private readonly fetchFn: typeof fetch;
  private readonly endpoint: string;
  private readonly allow: Extract<McpServerConfig["transport"], { kind: "http" }>;

  constructor(server: McpServerConfig, redirectUrl: string, stored?: string, options: TransportOptions = {}) {
    const { createdAt, ...input } = server;
    const config = validateMcpServerInput(input);
    if (config.transport.kind !== "http" || config.transport.auth.kind !== "oauth" || !config.enabled) throw denied();
    this.allow = config.transport; this.endpoint = this.allow.url;
    const redirect = new URL(redirectUrl);
    if (!["vscode:", "vscode-insiders:"].includes(redirect.protocol) || redirect.host !== "agent-studio-dev.agent-studio-vscode"
      || redirect.pathname !== `/mcp-oauth/${server.id}` || redirect.search || redirect.hash || redirect.username || redirect.password) throw denied();
    this.redirectUrl = redirect.href;
    this.clientMetadata = { client_name: "Agent Studio", redirect_uris: [this.redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    if (stored !== undefined) {
      let parsed: unknown; try { parsed = JSON.parse(stored); } catch { throw denied(); }
      if (!record(parsed) || typeof parsed["access_token"] !== "string" || typeof parsed["issuer"] !== "string"
        || !record(parsed["agentStudioOAuth"]) || !record(parsed["agentStudioOAuth"]["client"])) throw denied();
      const client = parsed["agentStudioOAuth"]["client"];
      if (typeof client["client_id"] !== "string" || client["client_id"].length > 2048 || client["issuer"] !== parsed["issuer"] || client["client_secret"] !== undefined) throw denied();
      this.checkedUrl(parsed["issuer"]);
      // Stored values originate in saveTokens/saveClientInformation; token syntax is checked again by the MCP vault.
      this.client = client as StoredOAuthClientInformation;
      const { agentStudioOAuth: _metadata, ...tokens } = parsed; void _metadata;
      this.token = tokens as StoredOAuthTokens;
    }
    const scope: ModelConnection = { id: server.id, kind: "openai_compatible", label: "MCP OAuth", baseUrl: this.endpoint,
      allowedHosts: this.allow.allowedHosts, dataPolicy: "cloud_allowed", billing: "unknown", pricing: null, credentialRef: null, createdAt };
    const transport = createHttpTransport(scope, new CredentialVault(), { ...options, maxRedirects: 0 });
    this.fetchFn = async (url, init) => {
      const request = new Request(url, init); this.checkedUrl(request.url);
      if (request.method !== "GET" && request.method !== "POST") throw denied();
      const body = request.method === "POST" ? await request.text() : undefined;
      if (body !== undefined && Buffer.byteLength(body) > 32768) throw denied();
      const response = await transport.request({ method: request.method as "GET" | "POST", url: request.url,
        headers: Object.fromEntries(request.headers), ...(body === undefined ? {} : { body }), credential: { kind: "none" }, timeoutMs: 15_000,
      }, AbortSignal.any([request.signal, this.controller.signal]));
      const chunks: Uint8Array[] = []; let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength; if (bytes > 64 * 1024) throw failed(); chunks.push(chunk);
      }
      const headers = new Headers(); const contentType = response.header("content-type"); if (contentType) headers.set("content-type", contentType);
      return new Response([204, 205, 304].includes(response.status) ? null : Buffer.concat(chunks), { status: response.status, headers });
    };
  }
  private checkedUrl(raw: string): URL {
    const url = checkEgress(raw, { allowedHosts: this.allow.allowedHosts, dataPolicy: "cloud_allowed" });
    if (url.hash || (!this.allow.allowLoopback && isLoopbackHost(url.hostname))) throw denied();
    return url;
  }
  state(): string { return this.nonce; }
  clientInformation(): StoredOAuthClientInformation | undefined { return this.client; }
  saveClientInformation(value: StoredOAuthClientInformation): void {
    if (value.client_secret !== undefined || typeof value.issuer !== "string") throw denied();
    this.checkedUrl(value.issuer); this.client = value;
  }
  tokens(): StoredOAuthTokens | undefined { return this.token; }
  saveTokens(value: StoredOAuthTokens): void {
    if (value.token_type.toLowerCase() !== "bearer" || typeof value.issuer !== "string") throw denied();
    this.checkedUrl(value.issuer); this.token = { ...value, token_type: "Bearer" };
  }
  saveCodeVerifier(value: string): void { this.verifier = value; }
  codeVerifier(): string { if (!this.verifier) throw denied(); return this.verifier; }
  saveDiscoveryState(value: OAuthDiscoveryState): void { this.checkedUrl(value.authorizationServerUrl); this.discovery = value; }
  discoveryState(): OAuthDiscoveryState | undefined { return this.discovery; }
  redirectToAuthorization(url: URL): void { if (this.consumed && !this.begun) throw denied(); this.checkedUrl(url.href); this.authorizationUrl = url.href; }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all" || scope === "tokens") this.token = undefined;
    if (scope === "all" || scope === "client") this.client = undefined;
    if (scope === "all" || scope === "verifier") this.verifier = "";
    if (scope === "all" || scope === "discovery") this.discovery = undefined;
  }
  private exportTokens(): string {
    if (!this.token || !this.client) throw failed();
    const raw = JSON.stringify({ ...this.token, agentStudioOAuth: { client: this.client } });
    if (raw.length > 16384) throw failed(); return raw;
  }
  async begin(): Promise<string> {
    if (this.begun || this.consumed || this.controller.signal.aborted) throw denied();
    this.begun = true;
    try {
      const result = await auth(this, { serverUrl: this.endpoint, fetchFn: this.fetchFn, forceReauthorization: true });
      if (result !== "REDIRECT" || !this.authorizationUrl) throw failed();
      return this.authorizationUrl;
    } catch { this.cancel(); throw failed(); }
  }
  async complete(callbackUrl: string): Promise<string> {
    const callback = new URL(callbackUrl); const redirect = new URL(this.redirectUrl);
    if (!this.begun || this.consumed || this.controller.signal.aborted || Date.now() >= this.expiresAt
      || callback.origin !== redirect.origin || callback.protocol !== redirect.protocol || callback.host !== redirect.host || callback.pathname !== redirect.pathname
      || callback.username || callback.password || callback.hash || callback.searchParams.getAll("state").length !== 1 || callback.searchParams.get("state") !== this.nonce
      || callback.searchParams.getAll("code").length !== 1 || !callback.searchParams.get("code") || callback.searchParams.has("error")
      || callback.searchParams.getAll("iss").length > 1) throw denied();
    this.consumed = true;
    try {
      const iss = callback.searchParams.get("iss");
      const result = await auth(this, { serverUrl: this.endpoint, authorizationCode: callback.searchParams.get("code")!, ...(iss === null ? {} : { iss }), fetchFn: this.fetchFn });
      if (result !== "AUTHORIZED") throw failed();
      return this.exportTokens();
    } catch { throw failed(); } finally { this.verifier = ""; }
  }
  async refresh(): Promise<string> {
    if (this.begun || this.consumed || !this.token?.refresh_token || this.controller.signal.aborted) throw denied();
    this.consumed = true;
    try {
      // No redirect is returned or opened on refresh failure; no MCP request is attached to this operation.
      const result = await auth(this, { serverUrl: this.endpoint, fetchFn: this.fetchFn });
      if (result !== "AUTHORIZED") throw failed(); return this.exportTokens();
    } catch { throw failed(); }
  }
  cancel(): void { this.controller.abort(); this.verifier = ""; this.consumed = true; }
}
