/** The sole runtime tool pipeline: validation -> native policy -> approval -> dispatch -> evidence. */
import { createHash } from "node:crypto";
import {
  canonicalJson, McpServerName, McpToolInfo, type EventPayload, type McpToolCallRequest,
  type Session, type ToolClassification,
} from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { McpDispatchAuthority, McpToolPolicyAuthority, McpToolResult } from "./ports.js";
import type { DiscoveredMcpTool, SdkMcpPeer } from "./sdk-peer.js";
import { BoundedMcpSchemaValidator } from "./schema.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const APPROVAL_MS = 60_000;
export interface McpToolGatewayOptions {
  readonly serverId: string;
  readonly serverName: string;
  /** Trusted config/auth/snapshot identity. A change requires a new connection/gateway. */
  readonly scope: string;
  readonly peer: Pick<SdkMcpPeer, "discoverTools" | "invoke" | "close">;
  readonly authority: McpDispatchAuthority & McpToolPolicyAuthority;
  readonly now: () => number;
  readonly uuid: () => string;
  /** Writes through the existing transactional runtime event owner; must throw on failure. */
  readonly emit: (sessionId: string, event: EventPayload) => void;
  readonly redact: (text: string) => string;
  /** Registered secrets only. Approval text must never hide anything else that would still be dispatched. */
  readonly redactKnown: (text: string) => string;
}
interface ToolView { info: McpToolInfo; definition: DiscoveredMcpTool; validate: (v: unknown) => { valid: boolean } }
interface Pending {
  request: McpToolCallRequest;
  digest: string;
  deciding: boolean;
  toolCallId: string;
  finish: (token: string | null) => void;
}

export class McpToolGateway {
  private tools = new Map<string, ToolView>();
  private readonly pending = new Map<string, Pending>();
  private readonly calls = new Set<string>();
  private readonly cache = new Map<string, { content: string; expiresAt: number }>();
  private readonly active = new Set<Promise<McpToolResult>>();
  private readonly validator = new BoundedMcpSchemaValidator();
  private closed = false;
  private refreshing = false;

  constructor(private readonly deps: McpToolGatewayOptions) { McpServerName.parse(deps.serverName); }

  private namespaced(name: string): string {
    const prefix = `mcp__${this.deps.serverName}__`;
    return `${prefix}${name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64 - prefix.length - 13)}_${hash(name).slice(0, 12)}`;
  }

  list(): McpToolInfo[] { return [...this.tools.values()].map(t => structuredClone(t.info)); }

  async refresh(signal: AbortSignal): Promise<McpToolInfo[]> {
    if (this.closed || this.refreshing) throw new DomainError("CONFLICT", "MCP gateway is closed or already refreshing");
    this.refreshing = true;
    const previous = this.tools;
    this.tools = new Map(); // a failed refresh cannot leave callable stale definitions
    this.cache.clear();
    for (const pending of [...this.pending.values()]) pending.finish(null);
    try {
      const discovered = await this.deps.peer.discoverTools(signal);
      const removed = [...previous.values()].some(p => !discovered.some(t => t.name === p.definition.name));
      if (removed) await this.deps.authority.removeServer(this.deps.serverId);
      const next = new Map<string, ToolView>();
      for (const definition of discovered) {
        const metadata = canonicalJson(definition);
        if (this.deps.redact(metadata) !== metadata) throw new DomainError("INVALID_MESSAGE", "MCP tool metadata contains credential-shaped or known secret material");
        const namespacedId = this.namespaced(definition.name);
        if (next.has(namespacedId)) throw new DomainError("CONFLICT", "MCP namespaced tool identity collision");
        const old = previous.get(namespacedId);
        const info = McpToolInfo.parse({
          serverId: this.deps.serverId, toolName: definition.name, namespacedId,
          title: definition.title ?? null, description: this.deps.redact(definition.description ?? ""),
          inputSchemaJson: canonicalJson(definition.inputSchema), schemaHash: definition.schemaHash,
          annotations: {
            readOnlyHint: definition.annotations?.readOnlyHint ?? null,
            destructiveHint: definition.annotations?.destructiveHint ?? null,
            idempotentHint: definition.annotations?.idempotentHint ?? null,
            openWorldHint: definition.annotations?.openWorldHint ?? null,
          },
          classification: !removed && old?.info.schemaHash === definition.schemaHash ? old.info.classification : "unknown",
        });
        const validate = this.validator.getValidator(definition.inputSchema);
        await this.deps.authority.registerTool(this.deps.serverId, namespacedId, definition.schemaHash);
        next.set(namespacedId, { info, definition, validate });
      }
      if (this.closed || signal.aborted) throw new DomainError("CANCELLED", "MCP refresh cancelled");
      this.tools = next;
      return this.list();
    } catch (e) {
      await this.deps.authority.removeServer(this.deps.serverId).catch(() => {});
      throw e;
    } finally { this.refreshing = false; }
  }

  async classify(namespacedId: string, schemaHash: string, classification: ToolClassification): Promise<McpToolInfo> {
    const tool = this.tools.get(namespacedId);
    if (!tool || tool.info.schemaHash !== schemaHash || this.closed) throw new DomainError("STALE_BASE", "MCP classification is stale");
    await this.deps.authority.classifyTool(this.deps.serverId, namespacedId, schemaHash, classification);
    this.cache.clear();
    if (this.tools.get(namespacedId) !== tool || this.closed) throw new DomainError("STALE_BASE", "MCP tool changed while classifying");
    for (const pending of [...this.pending.values()]) {
      if (pending.request.namespacedToolId === namespacedId) pending.finish(null);
    }
    tool.info = { ...tool.info, classification };
    return structuredClone(tool.info);
  }

  private wait(request: McpToolCallRequest, digest: string, toolCallId: string, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const finish = (token: string | null) => {
        clearTimeout(timer); signal.removeEventListener("abort", abort);
        if (this.pending.get(request.id) === entry) this.pending.delete(request.id);
        resolve(token);
      };
      const abort = () => finish(null);
      const timer = setTimeout(() => {
        try {
          this.deps.emit(request.sessionId, { kind: "mcp.tool_call_decided", runId: request.runId, toolCallId,
            decision: "expired", reason: "MCP approval expired" });
        } catch (error) { reject(error); }
        finally { finish(null); }
      }, APPROVAL_MS);
      const entry: Pending = { request, digest, toolCallId, deciding: false, finish };
      this.pending.set(request.id, entry);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted || this.closed) finish(null);
    });
  }

  async decide(request: McpToolCallRequest, shownDigest: string, decision: "approve" | "deny"): Promise<boolean> {
    const entry = this.pending.get(request.id);
    if (!entry || entry.deciding || entry.digest !== shownDigest || hash(request) !== entry.digest
      || this.deps.now() >= entry.request.expiresAt || this.closed) return false;
    entry.deciding = true;
    try {
      const receipt = await this.deps.authority.decideToolCall(entry.request, shownDigest, decision);
      if (this.pending.get(request.id) !== entry || this.closed) return false;
      this.deps.emit(request.sessionId, { kind: "mcp.tool_call_decided", runId: request.runId, toolCallId: entry.toolCallId,
        decision: decision === "approve" ? "approved" : "denied", reason: null });
      entry.finish(receipt?.token ?? null);
      return true;
    } catch (error) { entry.finish(null); throw error; }
  }

  call(session: Session, runId: string, toolCallId: string, namespacedId: string, argumentsJson: string, signal: AbortSignal): Promise<McpToolResult> {
    const call = this.performCall(session, runId, toolCallId, namespacedId, argumentsJson, signal);
    this.active.add(call);
    // Register both branches directly: an ignored finally() promise would cause an unhandled rejection.
    call.then(() => this.active.delete(call), () => this.active.delete(call));
    return call;
  }

  private async performCall(session: Session, runId: string, toolCallId: string, namespacedId: string, argumentsJson: string, signal: AbortSignal): Promise<McpToolResult> {
    const tool = this.tools.get(namespacedId);
    if (!tool || this.closed || this.refreshing) throw new DomainError("STALE_BASE", "MCP tool is unavailable");
    if (signal.aborted) throw new DomainError("CANCELLED", "MCP tool call cancelled");
    let args: unknown;
    if (new TextEncoder().encode(argumentsJson).byteLength > 8192) throw new DomainError("INVALID_MESSAGE", "MCP arguments exceed budget");
    try { args = JSON.parse(argumentsJson); } catch { throw new DomainError("INVALID_MESSAGE", "MCP arguments are invalid JSON"); }
    if (args === null || typeof args !== "object" || Array.isArray(args) || !tool.validate(args).valid) {
      throw new DomainError("INVALID_MESSAGE", "MCP arguments do not match the approved schema");
    }
    const exactArguments = canonicalJson(args);
    if (this.deps.redactKnown(exactArguments) !== exactArguments) throw new DomainError("POLICY_DENIED", "MCP arguments contain a saved credential; nothing was sent");
    const callKey = canonicalJson([session.id, runId, toolCallId]);
    if (this.calls.has(callKey)) throw new DomainError("CONFLICT", "MCP provider tool call id already handled; no automatic retry");
    if (this.calls.size >= 4096) throw new DomainError("BUDGET_EXCEEDED", "MCP connection call limit reached");
    this.calls.add(callKey);
    const started = this.deps.now();
    const approvedInfo = tool.info;
    const request: McpToolCallRequest = {
      id: this.deps.uuid(), sessionId: session.id, runId, serverId: this.deps.serverId, namespacedToolId: namespacedId,
      schemaHash: tool.info.schemaHash, argumentsDigest: hash(args), classification: tool.info.classification,
      mode: session.mode, policyVersion: session.policyVersion, expiresAt: started + APPROVAL_MS,
    };
    const assessed = await this.deps.authority.assessToolCall(request);
    if (assessed.requestDigest !== hash(request)) throw new DomainError("PROTOCOL_ERROR", "MCP broker scope mismatch");
    const denied = (outcome: "denied" | "cancelled", content: string): McpToolResult => {
      this.deps.emit(session.id, { kind: "mcp.tool_call_result", runId, toolCallId, namespacedToolId: namespacedId,
        outcome, contentText: content, cached: false, durationMs: Math.max(0, this.deps.now() - started) });
      return { content, isError: true, outcome };
    };
    if (assessed.decision === "deny") {
      this.deps.emit(session.id, { kind: "mcp.tool_call_decided", runId, toolCallId, decision: "policy_denied", reason: "broker policy denied the call" });
      return denied("denied", "MCP tool denied by broker policy");
    }
    let token: string | null = null;
    if (assessed.decision === "approval_required") {
      const waiting = this.wait(request, assessed.requestDigest, toolCallId, signal);
      try {
        this.deps.emit(session.id, { kind: "mcp.tool_call_pending", runId, toolCallId, request,
          requestDigest: assessed.requestDigest, argumentsJson: exactArguments });
      } catch (error) { this.pending.get(request.id)?.finish(null); throw error; }
      token = await waiting;
      if (token === null) return denied(signal.aborted ? "cancelled" : "denied", "MCP tool approval denied, expired or invalidated");
    }
    else this.deps.emit(session.id, { kind: "mcp.tool_call_decided", runId, toolCallId, decision: "auto_read_only", reason: null });
    if (this.tools.get(namespacedId) !== tool || signal.aborted || this.closed) return denied("cancelled", "MCP tool scope changed or call cancelled");
    await this.deps.authority.authorizeDispatch(request, token);
    // Recheck after the broker round trip. A disconnect/refresh/reclassification during that await
    // must not spend the already consumed permission on the changed connection or tool.
    if (this.tools.get(namespacedId) !== tool || tool.info !== approvedInfo || signal.aborted || this.closed) {
      await this.deps.authority.recordOutcome(request, "cancelled");
      return denied("cancelled", "MCP tool scope changed before dispatch");
    }
    let outcome: "ok" | "error" | "unknown" = "unknown";
    let content = "MCP tool outcome is unknown; no automatic retry";
    const cacheKey = request.classification === "read_only" ? hash([
      this.deps.scope, session.workspaceId, session.id, session.mode, session.policy, session.policyVersion,
      request.serverId, request.namespacedToolId, request.schemaHash, request.argumentsDigest,
    ]) : null;
    const cache = cacheKey === null ? undefined : this.cache.get(cacheKey);
    const cached = cache !== undefined && cache.expiresAt > this.deps.now();
    try {
      if (cached) { outcome = "ok"; content = cache.content; }
      else {
        const result = await this.deps.peer.invoke(tool.definition.name, tool.info.schemaHash, args as Record<string, unknown>, signal);
        outcome = result.isError ? "error" : "ok";
        // Bounded text only: model-directed HTML, resource links and embedded content have no authority.
        const text = result.content.filter(c => c.type === "text").map(c => c.text).join("\n");
        content = Array.from(this.deps.redact(text)).slice(0, 8192).join("");
      }
    } catch { /* cannot infer whether a lost/invalid remote response followed a side effect */ }
    await this.deps.authority.recordOutcome(request, outcome);
    this.deps.emit(session.id, { kind: "mcp.tool_call_result", runId, toolCallId, namespacedToolId: namespacedId,
      outcome, contentText: content, cached, durationMs: Math.max(0, this.deps.now() - started) });
    if (cacheKey !== null && outcome === "ok" && !cached && this.tools.get(namespacedId) === tool && tool.info === approvedInfo && !this.closed) {
      if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(cacheKey, { content, expiresAt: this.deps.now() + 5000 });
    }
    return { content, isError: outcome !== "ok", outcome };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.tools.clear(); this.cache.clear();
    for (const pending of [...this.pending.values()]) pending.finish(null);
    const revoked = this.deps.authority.removeServer(this.deps.serverId);
    const stopped = this.deps.peer.close();
    // Keep the broker lease until every in-flight call has recorded its observed outcome. Closing
    // the transport settles SDK requests; missing responses remain unknown and are never replayed.
    const cleanup = await Promise.allSettled([revoked, stopped]);
    await Promise.allSettled([...this.active]);
    const failure = cleanup.find(r => r.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
}
