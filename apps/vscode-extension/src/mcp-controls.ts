/** Human-only MCP configuration and approval flows. Never supplied to a model or webview. */
import { McpServerName } from "@agent-studio/contracts";
import { readableValue } from "./readable-text.js";
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, McpServerConfigInput, type Event, type McpServerConfig, type Session, type McpToolInfo } from "@agent-studio/contracts";
import type { SecretStore } from "./credentials.js";
import type { Redactor } from "./redaction.js";
import type { ModelUi } from "./model-commands.js";
import type { RuntimeRequester } from "./rpc-client.js";

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function refs(server: McpServerConfig): string[] {
  const t = server.transport;
  return t.kind === "stdio" ? [...new Set(Object.values(t.secretEnv))] : t.auth.kind === "none" ? [] : [t.auth.credentialRef];
}

/** One endpoint rule for the form and the submitted value; returns the problem as text. */
function mcpEndpoint(raw: string): { url: URL; loopback: boolean } | string {
  let url: URL;
  try { url = new URL(raw); } catch { return "Invalid MCP endpoint."; }
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\./.test(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.hash || url.search) return "Use HTTPS, or loopback HTTP, without credentials, query or fragment.";
  return { url, loopback };
}
/** Separate physical namespace, bound to server/config so an endpoint change cannot inherit a key. */
export class McpSecrets {
  constructor(private readonly store: SecretStore, private readonly redactor: Redactor) {}
  private key(server: McpServerConfig, ref: string): string {
    if (!refs(server).includes(ref)) throw new Error("Undeclared MCP credential reference.");
    return `agentStudio.mcp.${server.id}.${digest(server.transport)}.${ref}`;
  }
  async save(server: McpServerConfig, ref: string, secret: string): Promise<void> {
    if (!secret || secret.length > 16384 || secret.includes("\0") || /[\uD800-\uDFFF]/u.test(secret)) throw new Error("Invalid MCP credential.");
    this.redactor.add(secret);
    if (server.transport.kind === "http" && server.transport.auth.kind === "oauth") {
      let tokenSet: unknown;
      try { tokenSet = JSON.parse(secret); } catch { throw new Error("Invalid MCP OAuth token set."); }
      if (!tokenSet || typeof tokenSet !== "object") throw new Error("Invalid MCP OAuth token set.");
      for (const key of ["access_token", "refresh_token", "id_token"]) {
        const token = (tokenSet as Record<string, unknown>)[key];
        if (typeof token === "string") this.redactor.add(token);
      }
    }
    await this.store.store(this.key(server, ref), secret);
  }
  async provide(rpc: RuntimeRequester, server: McpServerConfig): Promise<void> {
    for (const ref of refs(server)) {
      const secret = await this.store.get(this.key(server, ref));
      if (secret === undefined) continue;
      this.redactor.add(secret);
      if (server.transport.kind === "http" && server.transport.auth.kind === "oauth") {
        try {
          const tokens = JSON.parse(secret) as Record<string, unknown>;
          for (const name of ["access_token", "refresh_token", "id_token"]) if (typeof tokens[name] === "string") this.redactor.add(tokens[name]);
        } catch { throw new Error("Invalid stored MCP OAuth credentials."); }
      }
      await rpc.request("mcp.credentials.provide", { serverId: server.id, credentialRef: ref, secret });
    }
  }
  async remove(server: McpServerConfig): Promise<void> {
    for (const ref of refs(server)) await this.store.delete(this.key(server, ref));
  }
}

export interface McpControlDeps {
  readonly rpc: RuntimeRequester;
  readonly secrets: McpSecrets;
  readonly ui: ModelUi;
  readonly session: () => Session | null;
  /** Fails when this controls instance no longer belongs to the current trusted worker. */
  readonly assertCurrent: () => void;
  readonly redirectUrl?: (serverId: string) => string;
  readonly openExternal?: (url: string) => Promise<boolean>;
}

export class McpControls {
  private readonly shown = new Set<string>();
  constructor(private readonly deps: McpControlDeps) {}

  private current(pin: Session): boolean {
    try { this.deps.assertCurrent(); } catch { return false; }
    const now = this.deps.session();
    return now !== null && now.status !== "closed" && now.id === pin.id && now.workspaceId === pin.workspaceId
      && now.mode === pin.mode && now.policy === pin.policy && now.policyVersion === pin.policyVersion;
  }

  async onEvent(event: Event, source: string): Promise<void> {
    if (source !== "live" || event.payload.kind !== "mcp.tool_call_pending") return;
    const p = event.payload;
    const pin = this.deps.session();
    if (!pin || !this.current(pin) || event.sessionId !== pin.id || p.request.sessionId !== pin.id
      || p.request.mode !== pin.mode || p.request.policyVersion !== pin.policyVersion
      || p.request.expiresAt <= Date.now() || digest(p.request) !== p.requestDigest || this.shown.has(p.request.id)) return;
    if (this.shown.size >= 4096) return; // deny by expiry rather than unbounded UI state
    this.shown.add(p.request.id);
    const approved = await this.deps.ui.confirm("Approve one MCP tool call?", [
      `Tool: ${p.request.namespacedToolId}`, `Server: ${p.request.serverId}`, `Exact arguments (complete; invisible characters shown as ⟦U+XXXX⟧):\n${readableValue(JSON.parse(p.argumentsJson))}\n`, `Session: ${pin.id}`,
      `Run: ${p.runId}; call: ${p.toolCallId}`, `Mode: ${pin.mode}; policy: ${pin.policy} v${pin.policyVersion}`,
      `Classification: ${p.request.classification}`, `Schema: ${p.request.schemaHash}`,
      `Arguments digest: ${p.request.argumentsDigest}`,
      `Expires: ${new Date(p.request.expiresAt).toISOString()}`, `Request digest: ${p.requestDigest}`,
    ].join("\n"), "Approve Once");
    if (!this.current(pin) || p.request.expiresAt <= Date.now()) {
      if (approved) this.deps.ui.warn(`The approval for ${p.request.namespacedToolId} came too late: the request expired or the session changed. The tool was not called. Ask again to get a new request.`);
      return;
    }
    await this.deps.rpc.request("mcp.toolcall.decide", { request: p.request, shownDigest: p.requestDigest, decision: approved ? "approve" : "deny" });
  }

  async pickServer(): Promise<McpServerConfig | undefined> {
    this.deps.assertCurrent();
    const servers = await this.deps.rpc.request("mcp.servers.list", {});
    return this.deps.ui.pick(servers.map(s => ({ label: s.label, description: `${s.name} · ${s.transport.kind} · ${s.enabled ? "enabled" : "disabled"}`, value: s })), { title: "MCP server", placeHolder: "Choose a configured server" });
  }

  async addHttp(preset?:{name:string;url:string;auth:"bearer"}): Promise<void> {
    const ui = this.deps.ui;
    const name = preset?.name ?? await ui.input({ title: "Add HTTP MCP server", prompt: "Server name (lowercase letters, digits and hyphens; at most 24 characters).", validate: v => McpServerName.safeParse(v).success ? undefined : "Use 1-24 lowercase letters, digits or hyphens, starting with a letter or digit." });
    if (name === undefined) return;
    const raw = preset?.url ?? await ui.input({ title: "MCP endpoint", prompt: "Exact HTTPS endpoint, or explicitly approved loopback HTTP endpoint.", validate: v => { const checked = mcpEndpoint(v); return typeof checked === "string" ? checked : undefined; } });
    if (raw === undefined) return;
    const endpoint = mcpEndpoint(raw);
    if (typeof endpoint === "string") throw new Error(endpoint);
    const { url, loopback } = endpoint;
    const auth = preset?.auth ?? await ui.pick([
      { label: "No authentication", value: "none" as const }, { label: "Bearer token in SecretStorage", value: "bearer" as const },
      { label: "OAuth browser sign-in", value: "oauth" as const },
    ], { title: "MCP authentication", placeHolder: "Choose authentication" });
    if (!auth) return;
    const id = randomUUID();
    const server = McpServerConfigInput.parse({ id, name, label: name, source: "user", enabled: true,
      transport: { kind: "http", url: url.href, allowedHosts: [url.hostname], allowLoopback: loopback, auth: auth === "none" ? { kind: "none" } : { kind: auth, credentialRef: `agentStudio.credential.${id}` } } });
    if (!await ui.confirm("Add this MCP server?", `${JSON.stringify(server, null, 2)}\nConnecting sends MCP protocol traffic to this endpoint. Tool calls require broker authorization.`, "Add Server")) return;
    this.deps.assertCurrent();
    const saved = await this.deps.rpc.request("mcp.servers.upsert", { server });
    if (auth === "bearer") await this.setCredential(saved);
  }

  async setCredential(server?: McpServerConfig): Promise<void> {
    const chosen = server ?? await this.pickServer();
    if (!chosen) return;
    const declared = refs(chosen);
    if (!declared.length) { this.deps.ui.info("This server has no declared credentials."); return; }
    for (const ref of declared) {
      const secret = await this.deps.ui.input({ title: "MCP credential", prompt: `Secret for ${chosen.label}, ${ref}. Stored separately from model credentials.`, password: true });
      if (secret === undefined) return;
      this.deps.assertCurrent();
      await this.deps.secrets.save(chosen, ref, secret);
    }
    await this.deps.secrets.provide(this.deps.rpc, chosen);
  }

  async connect(server?: McpServerConfig): Promise<void> {
    const chosen = server ?? await this.pickServer(); const pin = this.deps.session();
    if (!chosen || !pin || !this.current(pin)) return;
    if (!await this.deps.ui.confirm("Connect MCP server?", `${chosen.label}\n${JSON.stringify(chosen.transport, null, 2)}`, "Connect")) return;
    if (!this.current(pin)) return;
    await this.deps.secrets.provide(this.deps.rpc, chosen);
    const result = await this.deps.rpc.request("mcp.connect", { serverId: chosen.id, sessionId: pin.id });
    if (result.launch) {
      const { request, requestDigest } = result.launch;
      if (digest(request) !== requestDigest) throw new Error("MCP launch digest mismatch.");
      const approved = await this.deps.ui.confirm("Approve one isolated MCP server launch?", `${JSON.stringify(request, null, 2)}\nRequest digest: ${requestDigest}`, "Approve Once");
      if (!this.current(pin) || request.expiresAt <= Date.now()) return;
      await this.deps.rpc.request("mcp.launch.decide", { request, shownDigest: requestDigest, decision: approved ? "approve" : "deny" });
    }
  }

  async disconnect(): Promise<void> {
    const server = await this.pickServer(); if (!server) return;
    this.deps.assertCurrent();
    await this.deps.rpc.request("mcp.disconnect", { serverId: server.id });
  }
  async remove(): Promise<void> {
    const server = await this.pickServer(); if (!server) return;
    if (!await this.deps.ui.confirm("Remove MCP server?", `${server.label}\nIts connection will close and its stored MCP credentials will be removed.`, "Remove")) return;
    this.deps.assertCurrent();
    await this.deps.rpc.request("mcp.servers.remove", { serverId: server.id });
    await this.deps.secrets.remove(server);
  }
  async classify(): Promise<void> {
    const tools = await this.deps.rpc.request("mcp.tools.list", { serverId: null });
    const tool = await this.deps.ui.pick<McpToolInfo>(tools.map(t => ({ label: t.namespacedId, description: t.classification, detail: t.description, value: t })), { title: "Classify MCP tool", placeHolder: "Server hints are untrusted; inspect the tool before classifying it" });
    if (!tool) return;
    const classification = await this.deps.ui.pick([
      { label: "Unknown (approval required; denied in PLAN/REVIEWER)", value: "unknown" as const },
      { label: "Mutating (approval required; denied in PLAN/REVIEWER)", value: "mutating" as const },
      { label: "Read only (AUTO may call without a prompt)", value: "read_only" as const },
    ], { title: "Tool classification", placeHolder: "Your decision applies only to this schema" });
    if (!classification || !await this.deps.ui.confirm("Set MCP tool classification?", `${tool.namespacedId}\n${tool.description}\nInput schema: ${tool.inputSchemaJson}\nSchema hash: ${tool.schemaHash}\nServer hints (untrusted): ${JSON.stringify(tool.annotations)}\nClassification: ${classification}`, "Set Classification")) return;
    this.deps.assertCurrent();
    await this.deps.rpc.request("mcp.tools.classify", { serverId: tool.serverId, toolName: tool.toolName, schemaHash: tool.schemaHash, classification });
  }
  async importPreview(sourcePath: string, content: string): Promise<void> {
    const preview = await this.deps.rpc.request("mcp.import.preview", { sourcePath, content });
    for (const error of preview.errors) this.deps.ui.warn(error);
    for (const item of preview.items) {
      if (!await this.deps.ui.confirm("Import disabled MCP server?", `${JSON.stringify(item.server, null, 2)}\n${item.warnings.join("\n")}\nImport never connects or launches.`, "Import Disabled")) continue;
      this.deps.assertCurrent();
      await this.deps.rpc.request("mcp.servers.upsert", { server: { ...item.server, enabled: false } });
    }
  }
  async configure(): Promise<void> {
    const server = await this.pickServer(); if (!server) return;
    const { createdAt: _createdAt, ...input } = server; void _createdAt;
    const text = await this.deps.ui.input({ title: "Configure MCP server", prompt: "Edit transport settings, approved hosts, mounts and credential references. Secret values belong in Set MCP Credential.", value: JSON.stringify(input) });
    if (text === undefined) return;
    let parsed: unknown; try { parsed = JSON.parse(text); } catch { throw new Error("Invalid MCP JSON configuration."); }
    const changed = McpServerConfigInput.safeParse(parsed);
    if (!changed.success || changed.data.id !== server.id) throw new Error("Invalid MCP configuration or changed server identity.");
    if (!await this.deps.ui.confirm("Save MCP configuration?", `${JSON.stringify(changed.data, null, 2)}\nThis closes the existing connection and invalidates approvals.`, "Save Configuration")) return;
    this.deps.assertCurrent();
    await this.deps.rpc.request("mcp.servers.upsert", { server: changed.data });
    if (digest(server.transport) !== digest(changed.data.transport)) await this.deps.secrets.remove(server);
  }
  async signIn(refresh = false): Promise<void> {
    const server = await this.pickServer(); const pin = this.deps.session();
    if (!server || !pin || !this.current(pin)) return;
    if (server.transport.kind !== "http" || server.transport.auth.kind !== "oauth" || !this.deps.redirectUrl || !this.deps.openExternal) throw new Error("Choose an HTTP MCP server configured for OAuth.");
    if (!await this.deps.ui.confirm(refresh ? "Refresh MCP sign-in?" : "Sign in to MCP server?", `${server.label}\nEndpoint: ${server.transport.url}\nApproved authorization hosts: ${server.transport.allowedHosts.join(", ")}\nAuthentication will not replay any tool call.`, refresh ? "Refresh" : "Sign In")) return;
    if (!this.current(pin)) return;
    const params = { serverId: server.id, sessionId: pin.id, redirectUrl: this.deps.redirectUrl(server.id) };
    if (refresh) {
      await this.deps.secrets.provide(this.deps.rpc, server);
      const result = await this.deps.rpc.request("mcp.oauth.refresh", params);
      await this.deps.secrets.save(server, server.transport.auth.credentialRef, result.tokenSet);
      this.deps.ui.info("MCP credentials refreshed. Connect explicitly to resume.");
      return;
    }
    const result = await this.deps.rpc.request("mcp.oauth.begin", params);
    const url = new URL(result.authorizationUrl);
    if (!server.transport.allowedHosts.includes(url.hostname) || (url.protocol !== "https:" && !(url.protocol === "http:" && server.transport.allowLoopback && (url.hostname === "localhost" || url.hostname === "[::1]" || /^127\./.test(url.hostname)))) || url.username || url.password) throw new Error("Unapproved MCP authorization endpoint.");
    if (!await this.deps.ui.confirm("Open MCP sign-in in your browser?", `${url.href}`, "Open Browser")) {
      await this.deps.rpc.request("mcp.disconnect", { serverId: server.id }); return;
    }
    if (!this.current(pin)) return;
    if (!await this.deps.openExternal(url.href)) {
      await this.deps.rpc.request("mcp.disconnect", { serverId: server.id });
      throw new Error("MCP sign-in browser could not open.");
    }
  }
  async completeOAuth(serverId: string, callbackUrl: string): Promise<void> {
    this.deps.assertCurrent();
    const server = (await this.deps.rpc.request("mcp.servers.list", {})).find(s => s.id === serverId);
    if (!server || server.transport.kind !== "http" || server.transport.auth.kind !== "oauth") throw new Error("MCP OAuth server is unavailable.");
    const result = await this.deps.rpc.request("mcp.oauth.complete", { serverId, callbackUrl });
    this.deps.assertCurrent();
    await this.deps.secrets.save(server, server.transport.auth.credentialRef, result.tokenSet);
    this.deps.ui.info("MCP sign-in stored. Connect explicitly to use the server.");
  }

  async toggleEnabled(): Promise<void> {
    const server = await this.pickServer(); if (!server) return;
    if (!await this.deps.ui.confirm(`${server.enabled ? "Disable" : "Enable"} MCP server?`, `${JSON.stringify(server, null, 2)}\nThis does not launch or connect.`, server.enabled ? "Disable" : "Enable")) return;
    this.deps.assertCurrent();
    const { createdAt: _createdAt, ...input } = server; void _createdAt;
    await this.deps.rpc.request("mcp.servers.upsert", { server: { ...input, enabled: !server.enabled } });
  }
}
