/** One MCP connection registry over the existing runtime DB, event owner and native broker. */
import { createHash } from "node:crypto";
import {
  canonicalJson, McpRuntimeMethods, McpServerStatus, McpResourceInfo, McpPromptInfo,
  type McpRuntimeMethod, type McpServerConfig, type McpLaunchRequest, type McpToolInfo, type McpResult, type EventPayload, type Session,
} from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { NativeMcpLaunchAuthority } from "../adapters/native-mcp-launch.js";
import { BrokerStdioTransport } from "./stdio.js";
import { NativeMcpDispatchAuthority } from "../adapters/native-mcp.js";
import type { Clock, IdGenerator, UnitOfWork } from "../ports/index.js";
import type { SafetyService } from "../workflow/safety-service.js";
import type { ToolSpec } from "../models/types.js";
import { previewMcpImport, validateMcpServerInput } from "./config.js";
import { McpCredentialVault } from "./credentials.js";
import { McpOAuthFlow } from "./oauth.js";
import { createMcpHttpTransport } from "./http.js";
import { SdkMcpPeer, type SdkPeerOptions } from "./sdk-peer.js";
import { McpToolGateway } from "./tool-gateway.js";
import type { StdioChannel, McpToolResult } from "./ports.js";

type Peer = Pick<SdkMcpPeer, "connect" | "close" | "info" | "discoverTools" | "discoverResources" | "discoverPrompts" | "invoke">;
type Lease = Awaited<ReturnType<SafetyService["acquireMcp"]>>;
interface Connection {
  config: McpServerConfig;
  pin: Session;
  controller: AbortController;
  status: McpServerStatus;
  digest: string;
  lease?: Lease;
  peer?: Peer;
  gateway?: McpToolGateway;
  resources: McpResult<"mcp.resources.list">;
  prompts: McpResult<"mcp.prompts.list">;
  closing?: Promise<void>;
  launch?: { request: McpLaunchRequest; requestDigest: string };
  launchTimer?: ReturnType<typeof setTimeout>;
  closed: boolean;
  refreshing?: boolean;
  toolsStale?: boolean;
  known?: ReturnType<McpToolGateway["list"]>;
}
export interface McpHostDeps {
  readonly uow: UnitOfWork;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly safety: Pick<SafetyService, "acquireMcp">;
  readonly getSession: (id: string) => Session;
  readonly emit: (sessionId: string, event: EventPayload) => void;
  /** Test port; production uses the official SDK and the shared egress adapter. */
  readonly openPeer?: (server: McpServerConfig, vault: McpCredentialVault, options: SdkPeerOptions) => Peer;
}
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
function disconnected(id: string): McpServerStatus {
  return { serverId: id, state: "disconnected", protocolVersion: null, serverInfo: null, lastError: null };
}
function budget<T>(items: readonly T[]): T[] {
  const output: T[] = []; let size = 2;
  for (const item of items) {
    size += new TextEncoder().encode(JSON.stringify(item)).byteLength + 1;
    if (size > 56 * 1024) break;
    output.push(item);
  }
  return output;
}

export class McpHost {
  private readonly connections = new Map<string, Connection>();
  private readonly busy = new Set<string>();
  private readonly statuses = new Map<string, McpServerStatus>();
  private readonly vault = new McpCredentialVault();
  private disposed = false;
  private readonly oauthActive = new Set<McpOAuthFlow>();
  private readonly oauth = new Map<string, { flow: McpOAuthFlow; pin: Session; configDigest: string; timer: ReturnType<typeof setTimeout> }>();
  private cancelOAuth(serverId: string): void {
    const pending = this.oauth.get(serverId);
    if (pending) { clearTimeout(pending.timer); pending.flow.cancel(); this.oauthActive.delete(pending.flow); this.oauth.delete(serverId); }
  }


  constructor(private readonly deps: McpHostDeps) {}

  private server(id: string): McpServerConfig {
    const server = this.deps.uow.read(tx => tx.mcp.getServer(id));
    if (!server) throw new DomainError("NOT_FOUND", "MCP server is not configured");
    return server;
  }

  private setStatus(entry: Connection, status: McpServerStatus): void {
    entry.status = McpServerStatus.parse(status);
    this.statuses.set(entry.config.id, entry.status);
    this.deps.emit(entry.pin.id, { kind: "mcp.server_status", serverId: entry.config.id, status: entry.status });
  }

  private async mutate<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(serverId)) throw new DomainError("CONFLICT", "MCP server configuration or connection is already changing");
    this.busy.add(serverId);
    try { return await fn(); } finally { this.busy.delete(serverId); }
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("CANCELLED", "MCP host is stopped");
    if (!Object.hasOwn(McpRuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", "unknown MCP method");
    const key = method as McpRuntimeMethod;
    const input = McpRuntimeMethods[key].params.safeParse(params);
    if (!input.success) throw new DomainError("INVALID_MESSAGE", "invalid MCP method parameters");
    const result = await this.execute(key, input.data);
    const checked = McpRuntimeMethods[key].result.safeParse(result);
    if (!checked.success) throw new DomainError("PROTOCOL_ERROR", "MCP result exceeds its validated contract");
    return checked.data;
  }

  private async execute(method: McpRuntimeMethod, raw: unknown): Promise<unknown> {
    // Parse within each discriminated branch so no unchecked model/MCP input reaches a mutation.
    switch (method) {
      case "mcp.servers.list": {
        McpRuntimeMethods[method].params.parse(raw);
        return budget(this.deps.uow.read(tx => tx.mcp.listServers()));
      }
      case "mcp.servers.upsert": {
        const { server: input } = McpRuntimeMethods[method].params.parse(raw);
        const value = validateMcpServerInput(input);
        return this.mutate(value.id, async () => {
          await this.disconnect(value.id);
          this.cancelOAuth(value.id);
          this.vault.clearServer(value.id);
          const old = this.deps.uow.read(tx => tx.mcp.getServer(value.id));
          const server = { ...value, createdAt: old?.createdAt ?? this.deps.clock.nowIso() };
          this.deps.uow.write(tx => tx.mcp.upsertServer(server));
          return server;
        });
      }
      case "mcp.servers.remove": {
        const { serverId } = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(serverId, async () => {
          await this.disconnect(serverId); this.cancelOAuth(serverId); this.vault.clearServer(serverId);
          this.statuses.delete(serverId);
          return { removed: this.deps.uow.write(tx => tx.mcp.removeServer(serverId)) };
        });
      }
      case "mcp.status.list": {
        McpRuntimeMethods[method].params.parse(raw);
        return this.deps.uow.read(tx => tx.mcp.listServers()).map(s => this.statuses.get(s.id) ?? disconnected(s.id));
      }
      case "mcp.import.preview": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return previewMcpImport(p.sourcePath, p.content, () => this.deps.ids.uuid());
      }
      case "mcp.connect": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, () => this.connect(p.serverId, p.sessionId));
      }
      case "mcp.disconnect": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        this.server(p.serverId); this.cancelOAuth(p.serverId); await this.disconnect(p.serverId); this.statuses.set(p.serverId, disconnected(p.serverId)); return disconnected(p.serverId);
      }
      case "mcp.credentials.provide": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, async () => {
          const server = this.server(p.serverId);
          // Validate before changing a live connection. This vault has no provider-key lookup.
          this.vault.validate(server, p.credentialRef, p.secret);
          await this.disconnect(p.serverId);
          this.cancelOAuth(p.serverId);
          this.deps.uow.write(tx => tx.mcp.clearClassifications(p.serverId));
          this.vault.provide(server, p.credentialRef, p.secret);
          return { accepted: true };
        });
      }
      case "mcp.tools.list": {
        const { serverId } = McpRuntimeMethods[method].params.parse(raw);
        return budget([...this.connections.values()].filter(c => !c.closed && (serverId === null || c.config.id === serverId)).flatMap(c => c.gateway?.list() ?? []));
      }
      case "mcp.resources.list": {
        const { serverId } = McpRuntimeMethods[method].params.parse(raw);
        return budget([...this.connections.values()].filter(c => !c.closed && (serverId === null || c.config.id === serverId)).flatMap(c => c.resources));
      }
      case "mcp.prompts.list": {
        const { serverId } = McpRuntimeMethods[method].params.parse(raw);
        return budget([...this.connections.values()].filter(c => !c.closed && (serverId === null || c.config.id === serverId)).flatMap(c => c.prompts));
      }
      case "mcp.tools.classify": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, async () => {
          const entry = this.connections.get(p.serverId);
          const tool = entry?.gateway?.list().find(t => t.toolName === p.toolName);
          if (!entry || entry.closed || !entry.gateway || !tool || tool.schemaHash !== p.schemaHash) throw new DomainError("STALE_BASE", "MCP tool classification is stale");
          const changed = await entry.gateway.classify(tool.namespacedId, p.schemaHash, p.classification);
          if (entry.closed) throw new DomainError("STALE_BASE", "MCP connection closed while classifying");
          try { this.deps.uow.write(tx => tx.mcp.classifyTool(p.serverId, tool.namespacedId, p.schemaHash, entry.digest, p.classification)); }
          catch (error) { await this.closeEntry(entry).catch(() => {}); throw error; }
          return changed;
        });
      }
      case "mcp.toolcall.decide": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        const entry = this.connections.get(p.request.serverId);
        return { accepted: entry?.gateway && !entry.closed ? await entry.gateway.decide(p.request, p.shownDigest, p.decision) : false };
      }
      case "mcp.launch.decide": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.request.serverId, async () => {
          const entry = this.connections.get(p.request.serverId);
          if (!entry || entry.closed || !entry.lease || !entry.launch || hash(p.request) !== entry.launch.requestDigest
            || p.shownDigest !== entry.launch.requestDigest || !this.matches(entry, this.deps.getSession(entry.pin.id))) {
            throw new DomainError("STALE_BASE", "MCP launch approval is stale");
          }
          clearTimeout(entry.launchTimer);
          const authority = new NativeMcpLaunchAuthority(entry.lease.native);
          try {
            const receipt = await authority.decideLaunch(entry.launch.request, p.shownDigest, p.decision);
            if (!receipt) { await this.disconnect(entry.config.id); return disconnected(entry.config.id); }
            if (entry.closed || !this.matches(entry, this.deps.getSession(entry.pin.id))) throw new DomainError("STALE_BASE", "MCP session changed during launch approval");
            const channel = await authority.launch(entry.launch.request, receipt.token, this.vault.secretEnvironment(entry.config));
            if (entry.closed) { await channel.close(); throw new DomainError("CANCELLED", "MCP launch cancelled"); }
            delete entry.launch;
            await this.establish(entry, channel);
            return entry.status;
          } catch (error) { await this.fail(entry); throw error; }
        });
      }
      case "mcp.oauth.begin": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, async () => {
          const server = this.server(p.serverId); const pin = this.deps.getSession(p.sessionId);
          if (pin.status !== "active") throw new DomainError("POLICY_DENIED", "OAuth requires an active session");
          await this.disconnect(p.serverId); this.cancelOAuth(p.serverId);
          const flow = new McpOAuthFlow(server, p.redirectUrl);
          const timer = setTimeout(() => this.cancelOAuth(p.serverId), 5 * 60_000);
          const pending = { flow, pin, configDigest: hash(server), timer }; this.oauth.set(p.serverId, pending); this.oauthActive.add(flow);
          try {
            const authorizationUrl = await flow.begin();
            if (this.disposed || this.oauth.get(p.serverId) !== pending) throw new DomainError("CANCELLED", "OAuth cancelled");
            const status = { ...disconnected(p.serverId), state: "auth_required" as const };
            this.statuses.set(p.serverId, status); this.deps.emit(pin.id, { kind: "mcp.server_status", serverId: p.serverId, status });
            return { authorizationUrl };
          } catch (error) { this.cancelOAuth(p.serverId); throw error; }
        });
      }
      case "mcp.oauth.complete": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, async () => {
          const pending = this.oauth.get(p.serverId); const server = this.server(p.serverId);
          if (!pending || hash(server) !== pending.configDigest || !this.sessionMatches(pending.pin, this.deps.getSession(pending.pin.id))) throw new DomainError("STALE_BASE", "OAuth session or configuration changed");
          const tokenSet = await pending.flow.complete(p.callbackUrl);
          try {
            if (this.disposed || this.oauth.get(p.serverId) !== pending || !this.sessionMatches(pending.pin, this.deps.getSession(pending.pin.id))) throw new DomainError("STALE_BASE", "OAuth scope changed during exchange");
            return this.acceptOAuth(server, pending.pin, tokenSet);
          }
          finally { this.cancelOAuth(p.serverId); }
        });
      }
      case "mcp.oauth.refresh": {
        const p = McpRuntimeMethods[method].params.parse(raw);
        return this.mutate(p.serverId, async () => {
          const server = this.server(p.serverId); const pin = this.deps.getSession(p.sessionId);
          if (pin.status !== "active") throw new DomainError("POLICY_DENIED", "OAuth requires an active session");
          const stored = this.vault.oauthState(server);
          if (!stored) throw new DomainError("CREDENTIAL_MISSING", "Sign in before refreshing MCP credentials");
          await this.disconnect(p.serverId); this.cancelOAuth(p.serverId);
          const flow = new McpOAuthFlow(server, p.redirectUrl, stored);
          this.oauthActive.add(flow);
          try {
            const tokenSet = await flow.refresh();
            if (this.disposed || !this.sessionMatches(pin, this.deps.getSession(pin.id))) throw new DomainError("STALE_BASE", "OAuth session changed");
            return this.acceptOAuth(server, pin, tokenSet);
          } finally { flow.cancel(); this.oauthActive.delete(flow); }
        });
      }
    }
  }

  private acceptOAuth(server: McpServerConfig, pin: Session, tokenSet: string): McpResult<"mcp.oauth.complete"> {
    if (server.transport.kind !== "http" || server.transport.auth.kind !== "oauth") throw new DomainError("INVALID_MESSAGE", "OAuth server required");
    this.vault.validate(server, server.transport.auth.credentialRef, tokenSet);
    this.deps.uow.write(tx => tx.mcp.clearClassifications(server.id));
    this.vault.provide(server, server.transport.auth.credentialRef, tokenSet);
    const status = disconnected(server.id); this.statuses.set(server.id, status);
    this.deps.emit(pin.id, { kind: "mcp.server_status", serverId: server.id, status });
    return { status, tokenSet };
  }

  private async connect(serverId: string, sessionId: string): Promise<McpResult<"mcp.connect">> {
    const config = this.server(serverId);
    if (!config.enabled) throw new DomainError("POLICY_DENIED", "enable the MCP server explicitly before connecting");
    const pin = this.deps.getSession(sessionId);
    if (pin.status === "closed") throw new DomainError("POLICY_DENIED", "closed sessions cannot connect MCP servers");
    await this.disconnect(serverId);
    this.cancelOAuth(serverId);
    if (this.disposed) throw new DomainError("CANCELLED", "MCP host stopped");
    const entry: Connection = {
      config, pin, controller: new AbortController(), status: disconnected(serverId), digest: "",
      resources: [], prompts: [], closed: false,
    };
    this.connections.set(serverId, entry);
    try {
      this.setStatus(entry, { ...entry.status, state: "connecting" });
      const lease = await this.deps.safety.acquireMcp(sessionId);
      if (entry.closed || this.disposed || this.connections.get(serverId) !== entry) { lease.release(); throw new DomainError("CANCELLED", "MCP connection cancelled"); }
      entry.lease = lease;
      entry.digest = hash({ config, snapshotDigest: lease.snapshotDigest });
      if (config.transport.kind === "stdio") {
        this.vault.secretEnvironment(config); // missing credentials fail before displaying a launch
        const request: McpLaunchRequest = {
          id: this.deps.ids.uuid(), sessionId, serverId, workspaceId: pin.workspaceId, mode: pin.mode, policyVersion: pin.policyVersion,
          argv: config.transport.argv, env: config.transport.env, secretEnvNames: Object.keys(config.transport.secretEnv).sort(),
          mounts: config.transport.mounts, workspaceAccess: config.transport.workspaceAccess, network: "denied", expiresAt: Date.now() + 60_000,
        };
        const assessed = await new NativeMcpLaunchAuthority(lease.native).assessLaunch(request);
        entry.launch = { request, requestDigest: assessed.requestDigest };
        this.setStatus(entry, { ...entry.status, state: "launch_approval_required" });
        entry.launchTimer = setTimeout(() => { void this.fail(entry).catch(() => {}); }, 60_000);
        return { status: entry.status, launch: entry.launch };
      }
      await this.establish(entry);
      return { status: entry.status, launch: null };
    } catch (error) {
      const cancelled = entry.closed || this.disposed;
      try {
        if (!cancelled) this.setStatus(entry, { ...entry.status,
          state: error instanceof DomainError && error.code === "CREDENTIAL_MISSING" ? "auth_required" : "failed",
          lastError: "MCP connection failed; configure credentials or reconnect explicitly" });
      } catch { /* a failed event write must not prevent connection/lease cleanup */ }
      await this.closeEntry(entry).catch(() => {});
      if (cancelled) throw new DomainError("CANCELLED", "MCP connection cancelled");
      // Native/transport details and server payloads are never echoed into error messages.
      if (error instanceof DomainError) throw error;
      if (error && typeof error === "object" && "code" in error && error.code === "UNSUPPORTED_ISOLATION") {
        throw new DomainError("UNSUPPORTED_ISOLATION", "native MCP authorization is unavailable");
      }
      throw new DomainError("PROVIDER_UNAVAILABLE", "MCP connection or discovery failed");
    }
  }

  private async establish(entry: Connection, channel?: StdioChannel): Promise<void> {
    const { config, pin } = entry; const serverId = config.id; const lease = entry.lease;
    if (!lease) { await channel?.close(); throw new DomainError("CANCELLED", "MCP native lease lost"); }

      const callbacks: SdkPeerOptions = {
        onServerRequestDenied: method => { if (!entry.closed) this.deps.emit(pin.id, { kind: "mcp.server_request_denied", serverId, method }); },
        onToolsChanged: () => { if (!entry.closed) void this.refreshTools(entry).catch(() => this.fail(entry)).catch(() => {}); },
        onDisconnect: () => { if (!entry.closed) void this.fail(entry).catch(() => {}); },
      };
      const peer = this.deps.openPeer?.(config, this.vault, callbacks) ?? new SdkMcpPeer(channel ? new BrokerStdioTransport(channel) : createMcpHttpTransport(config, this.vault), callbacks);
      entry.peer = peer;
      entry.gateway = new McpToolGateway({
        serverId, serverName: config.name, scope: entry.digest, peer,
        authority: new NativeMcpDispatchAuthority(lease.native), now: () => Date.now(), uuid: () => this.deps.ids.uuid(),
        emit: this.deps.emit, redact: text => this.vault.redact(text), redactKnown: text => this.vault.redactKnown(text),
      });
      await peer.connect(entry.controller.signal);
      if (entry.closed || this.disposed) throw new DomainError("CANCELLED", "MCP connection cancelled");
      await this.refreshTools(entry);
      const resources = await peer.discoverResources(entry.controller.signal);
      entry.resources = resources.map(r => McpResourceInfo.parse({ serverId, uri: this.vault.redact(r.uri), name: this.vault.redact(r.name), mimeType: r.mimeType ?? null }));
      const prompts = await peer.discoverPrompts(entry.controller.signal);
      entry.prompts = prompts.map(p => McpPromptInfo.parse({ serverId, name: this.vault.redact(p.name), description: this.vault.redact(p.description ?? ""), arguments: (p.arguments ?? []).map(a => ({ name: a.name, required: a.required ?? false })) }));
      if (entry.closed || this.disposed) throw new DomainError("CANCELLED", "MCP connection cancelled");
      const info = peer.info();
      this.setStatus(entry, { ...entry.status, protocolVersion: info.protocolVersion,
        serverInfo: info.serverInfo ? { name: this.vault.redact(info.serverInfo.name).slice(0,256), version: this.vault.redact(info.serverInfo.version).slice(0,64) } : null,
        state: "connected", lastError: null });

  }

  /** Servers may announce several changes at once: keep one discovery in flight and repeat it, bounded. */
  private async refreshTools(entry: Connection): Promise<void> {
    if (entry.refreshing) { entry.toolsStale = true; return; }
    entry.refreshing = true;
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        entry.toolsStale = false;
        try { await this.refresh(entry); if (!entry.toolsStale) return; }
        catch (error) { if (!entry.toolsStale || entry.closed) throw error; }
      }
      throw new DomainError("CONFLICT", "MCP tools keep changing during discovery");
    } catch (error) {
      this.deps.uow.write(tx => tx.mcp.clearClassifications(entry.config.id));
      throw error;
    } finally { entry.refreshing = false; }
  }
  private async refresh(entry: Connection): Promise<void> {
    if (entry.closed || !entry.gateway) return;
    const previous = entry.known ?? entry.gateway.list();
      const tools = await entry.gateway.refresh(entry.controller.signal);
      if (entry.closed) throw new DomainError("CANCELLED", "MCP refresh cancelled");
      entry.known = tools;
      const removed = previous.filter(p => !tools.some(t => t.namespacedId === p.namespacedId)).map(t => t.namespacedId);
      const policies = this.deps.uow.write(tx => {
        if (removed.length > 0) tx.mcp.clearClassifications(entry.config.id);
        return tools.map(t => ({ tool: t, classification: tx.mcp.syncTool(entry.config.id, t.namespacedId, t.schemaHash, entry.digest) }));
      });
      for (const { tool, classification } of policies) {
        if (tool.classification !== classification) await entry.gateway.classify(tool.namespacedId, tool.schemaHash, classification);
      }
      this.deps.emit(entry.pin.id, { kind: "mcp.tools_changed", serverId: entry.config.id,
        added: tools.filter(t => !previous.some(p => p.namespacedId === t.namespacedId)).map(t => t.namespacedId), removed,
        schemaChanged: tools.filter(t => previous.some(p => p.namespacedId === t.namespacedId && p.schemaHash !== t.schemaHash)).map(t => t.namespacedId),
      });
  }

  private async fail(entry: Connection): Promise<void> {
    if (entry.closed) return;
    try { this.setStatus(entry, { ...entry.status, state: "failed", lastError: "MCP connection or schema changed; reconnect explicitly" }); }
    finally { await this.closeEntry(entry).catch(() => {}); }
  }

  private closeEntry(entry: Connection): Promise<void> {
    if (entry.closing) return entry.closing;
    entry.closed = true; clearTimeout(entry.launchTimer); entry.controller.abort(); entry.resources = []; entry.prompts = [];
    entry.closing = (async () => {
      try { if (entry.gateway) await entry.gateway.close(); else await entry.peer?.close(); }
      finally {
        entry.lease?.release();
        if (this.connections.get(entry.config.id) === entry) this.connections.delete(entry.config.id);
      }
    })();
    return entry.closing;
  }

  private async disconnect(serverId: string): Promise<void> {
    const entry = this.connections.get(serverId);
    if (!entry) return;
    try { if (!entry.closed) this.setStatus(entry, disconnected(serverId)); }
    finally { await this.closeEntry(entry); }
  }

  /** Visibility is a conservative preview; every actual call still goes to the authoritative broker. */
  definitions(session: Session): ToolSpec[] {
    const tools: McpToolInfo[] = [...this.connections.values()]
      .filter(e => !e.closed && e.status.state === "connected" && this.matches(e, session))
      .flatMap(e => e.gateway?.list() ?? [])
      .filter(t => (session.mode !== "PLAN" && session.mode !== "REVIEWER") || t.classification === "read_only")
      .sort((a, b) => a.namespacedId.localeCompare(b.namespacedId));
    const result: ToolSpec[] = []; let bytes = 0;
    for (const tool of tools) {
      const spec: ToolSpec = { name: tool.namespacedId, description: tool.description, inputSchema: JSON.parse(tool.inputSchemaJson) as Record<string, unknown> };
      bytes += new TextEncoder().encode(JSON.stringify(spec)).byteLength;
      if (bytes > 16 * 1024 || result.length >= 32) break;
      result.push(spec);
    }
    return result;
  }

  private sessionMatches(pin: Session, session: Session): boolean {
    return session.status !== "closed" && pin.id === session.id && pin.workspaceId === session.workspaceId
      && pin.mode === session.mode && pin.policy === session.policy && pin.policyVersion === session.policyVersion;
  }
  private matches(entry: Connection, session: Session): boolean { return this.sessionMatches(entry.pin, session); }

  async call(session: Session, runId: string, toolCallId: string, name: string, argumentsJson: string, signal: AbortSignal): Promise<McpToolResult> {
    for (const entry of this.connections.values()) {
      if (!entry.closed && entry.status.state === "connected" && this.matches(entry, session)
        && entry.gateway?.list().some(t => t.namespacedId === name)) {
        return entry.gateway.call(session, runId, toolCallId, name, argumentsJson, signal);
      }
    }
    throw new DomainError("STALE_BASE", "MCP tool is unavailable in this pinned session and permission scope");
  }

  dispose(): void { this.disposed = true; for (const flow of this.oauthActive) flow.cancel(); this.oauthActive.clear(); for (const id of this.oauth.keys()) this.cancelOAuth(id); for (const e of this.connections.values()) { e.controller.abort(); void this.closeEntry(e).catch(() => {}); } }
  async close(): Promise<void> { this.disposed = true; for (const flow of this.oauthActive) flow.cancel(); this.oauthActive.clear(); for (const id of this.oauth.keys()) this.cancelOAuth(id); await Promise.allSettled([...this.connections.values()].map(e => this.closeEntry(e))); }
}
