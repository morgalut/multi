/** SDK integration, pinned 2.4.0. See https://github.com/modelcontextprotocol/typescript-sdk
 * and ADR 0013. Explicit tool definitions and disabled input fulfilment prevent hidden call retries.
 * Only the trusted MCP gateway receives this peer; models receive names and JSON schemas.
 */
import { createHash } from "node:crypto";
import { Client, isJSONRPCRequest, type Transport, type Tool, type Resource, type Prompt, type JsonSchemaValidator, type CallToolResult } from "@modelcontextprotocol/client";
import { canonicalJson } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { BoundedMcpSchemaValidator } from "./schema.js";

const MAX_MESSAGE_BYTES = 256 * 1024;
const TIMEOUT_MS = 10_000;
export interface SdkPeerOptions {
  readonly onServerRequestDenied?: (method: string) => void;
  readonly onToolsChanged?: () => void;
  readonly onDisconnect?: () => void;
}
export interface DiscoveredMcpTool extends Tool { readonly schemaHash: string }

/** Rejects inbound requests before SDK handlers (including built-in handlers) can act on them. */
class GuardedTransport implements Transport {
  protocolVersion: string | null = null;
  onmessage: Transport["onmessage"];
  onerror: Transport["onerror"];
  onclose: Transport["onclose"];
  readonly hasPerRequestStream: boolean;
  constructor(private readonly inner: Transport, private readonly denied: (method: string) => void) {
    this.hasPerRequestStream = inner.hasPerRequestStream ?? false;
  }
  get sessionId(): string | undefined { return this.inner.sessionId; }
  setProtocolVersion(version: string): void { this.protocolVersion = version; this.inner.setProtocolVersion?.(version); }
  setSupportedProtocolVersions(versions: string[]): void { this.inner.setSupportedProtocolVersions?.(versions); }
  async start(): Promise<void> {
    this.inner.onclose = () => this.onclose?.();
    this.inner.onerror = () => this.onerror?.(new Error("MCP transport failed"));
    this.inner.onmessage = (message, extra) => {
      if (new TextEncoder().encode(JSON.stringify(message)).byteLength > MAX_MESSAGE_BYTES) {
        this.onerror?.(new Error("MCP message exceeds transport cap"));
        void this.close(); return;
      }
      if (isJSONRPCRequest(message)) {
        this.denied(message.method.slice(0, 256));
        void this.inner.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Server-initiated requests are disabled" } })
          .catch(() => { this.onerror?.(new Error("MCP request refusal failed")); void this.close(); });
        return;
      }
      this.onmessage?.(message, extra);
    };
    await this.inner.start();
  }
  async send(message: Parameters<Transport["send"]>[0], options?: Parameters<Transport["send"]>[1]): Promise<void> {
    if (new TextEncoder().encode(JSON.stringify(message)).byteLength > MAX_MESSAGE_BYTES) throw new DomainError("INVALID_MESSAGE", "MCP request exceeds transport cap");
    await this.inner.send(message, options);
  }
  async close(): Promise<void> { await this.inner.close(); }
}

export class SdkMcpPeer {
  private readonly client: Client;
  private readonly transport: GuardedTransport;
  private readonly validator = new BoundedMcpSchemaValidator();
  private tools = new Map<string, { definition: DiscoveredMcpTool; validate: JsonSchemaValidator<unknown> }>();
  private connected = false;
  private connecting = false;
  private closed = false;
  private generation = 0;

  constructor(transport: Transport, private readonly options: SdkPeerOptions = {}) {
    this.transport = new GuardedTransport(transport, method => options.onServerRequestDenied?.(method));
    this.client = new Client({ name: "agent-studio", version: "0.4.0" }, {
      capabilities: {}, jsonSchemaValidator: this.validator, inputRequired: { autoFulfill: false },
      // No SDK stdio sibling process probe and no modern-era interactive replay. Unsupported
      // negotiated features remain disabled until their own approval-aware implementation exists.
      versionNegotiation: { mode: "legacy", probe: { maxRetries: 0 } },
    });
    this.client.onclose = () => {
      this.closed = true; this.connected = false; this.tools.clear(); this.generation++;
      options.onDisconnect?.();
    };
    this.client.onerror = () => {}; // never forward untrusted diagnostics or credential-bearing payloads
    this.client.setNotificationHandler("notifications/tools/list_changed", () => {
      this.tools.clear(); this.generation++;
      options.onToolsChanged?.();
    });
  }

  async connect(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new DomainError("CANCELLED", "MCP connection cancelled");
    if (this.closed || this.connected || this.connecting) throw new DomainError("CONFLICT", "MCP connection cannot be started twice");
    this.connecting = true;
    try { await this.client.connect(this.transport, { signal, timeout: TIMEOUT_MS }); this.connected = true; }
    catch { await this.close(); throw new DomainError(signal.aborted ? "CANCELLED" : "PROVIDER_UNAVAILABLE", "MCP connection failed"); }
    finally { this.connecting = false; }
  }

  private check(signal: AbortSignal): void {
    if (signal.aborted) throw new DomainError("CANCELLED", "MCP request cancelled");
    if (!this.connected || this.closed) throw new DomainError("PROVIDER_UNAVAILABLE", "MCP server is disconnected");
  }

  info(): { protocolVersion: string | null; serverInfo: { name: string; version: string } | null } {
    const info = this.client.getServerVersion();
    return { protocolVersion: this.transport.protocolVersion, serverInfo: info ? { name: info.name, version: info.version } : null };
  }

  async discoverResources(signal: AbortSignal): Promise<Resource[]> {
    this.check(signal);
    if (!this.client.getServerCapabilities()?.resources) return [];
    const output: Resource[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const result = await this.client.request({ method: "resources/list", params: cursor === undefined ? {} : { cursor } }, { signal, timeout: TIMEOUT_MS });
      output.push(...result.resources);
      if (output.length > 200) throw new DomainError("BUDGET_EXCEEDED", "MCP resource limit reached");
      if (!result.nextCursor) return output;
      if (seen.has(result.nextCursor)) throw new DomainError("INVALID_MESSAGE", "MCP resource cursor repeated");
      seen.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw new DomainError("BUDGET_EXCEEDED", "MCP resource page limit reached");
  }

  async discoverPrompts(signal: AbortSignal): Promise<Prompt[]> {
    this.check(signal);
    if (!this.client.getServerCapabilities()?.prompts) return [];
    const output: Prompt[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      const result = await this.client.request({ method: "prompts/list", params: cursor === undefined ? {} : { cursor } }, { signal, timeout: TIMEOUT_MS });
      output.push(...result.prompts);
      if (output.length > 200) throw new DomainError("BUDGET_EXCEEDED", "MCP prompt limit reached");
      if (!result.nextCursor) return output;
      if (seen.has(result.nextCursor)) throw new DomainError("INVALID_MESSAGE", "MCP prompt cursor repeated");
      seen.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw new DomainError("BUDGET_EXCEEDED", "MCP prompt page limit reached");
  }

  async discoverTools(signal: AbortSignal): Promise<DiscoveredMcpTool[]> {
    this.check(signal);
    this.tools.clear();
    const generation = ++this.generation;
    if (!this.client.getServerCapabilities()?.tools) return [];
    const next = new Map<string, { definition: DiscoveredMcpTool; validate: JsonSchemaValidator<unknown> }>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 8; page++) {
      // Direct typed SDK request: no implicit list cache, automatic aggregation, or refetch.
      const result = await this.client.request({ method: "tools/list", params: cursor === undefined ? {} : { cursor } }, { signal, timeout: TIMEOUT_MS });
      for (const tool of result.tools) {
        if (next.size >= 200 || next.has(tool.name) || tool.name.length > 256 || tool.name.length === 0) {
          throw new DomainError("INVALID_MESSAGE", "MCP discovery exceeded limits or repeated a tool name");
        }
        const validate = this.validator.getValidator(tool.inputSchema);
        if (tool.outputSchema) this.validator.getValidator(tool.outputSchema);
        const schemaHash = createHash("sha256").update(canonicalJson({
          name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema,
          annotations: tool.annotations ?? {}, outputSchema: tool.outputSchema ?? null,
        })).digest("hex");
        next.set(tool.name, { definition: { ...structuredClone(tool), schemaHash }, validate });
      }
      if (!result.nextCursor) {
        if (generation !== this.generation || this.closed) throw new DomainError("STALE_BASE", "MCP discovery changed while refreshing");
        this.tools = next;
        return [...next.values()].map(t => structuredClone(t.definition));
      }
      if (seen.has(result.nextCursor)) throw new DomainError("INVALID_MESSAGE", "MCP discovery repeated its cursor");
      seen.add(result.nextCursor); cursor = result.nextCursor;
    }
    throw new DomainError("BUDGET_EXCEEDED", "MCP discovery page limit reached");
  }

  /** Gateway must obtain and consume broker authorization BEFORE calling this method. */
  async invoke(name: string, schemaHash: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult> {
    this.check(signal);
    const tool = this.tools.get(name);
    if (!tool || tool.definition.schemaHash !== schemaHash) throw new DomainError("STALE_BASE", "MCP tool changed since approval");
    let bytes: number;
    try { bytes = new TextEncoder().encode(JSON.stringify(args)).byteLength; }
    catch { throw new DomainError("INVALID_MESSAGE", "MCP arguments are not bounded JSON"); }
    if (bytes > 8192) throw new DomainError("INVALID_MESSAGE", "MCP arguments exceed the call budget");
    if (!tool.validate(args).valid) throw new DomainError("INVALID_MESSAGE", "MCP arguments do not match the approved schema");
    try {
      // Passing the exact definition disables the SDK's HEADER_MISMATCH refetch/retry path.
      // autoFulfill:false also prevents replay with server-requested input responses.
      return await this.client.callTool({ name, arguments: args }, {
        signal, timeout: TIMEOUT_MS, toolDefinition: tool.definition,
      });
    } catch {
      // Even an abort cannot prove a remote mutation was retracted. Never retry tools/call.
      throw new DomainError("UNKNOWN_OUTCOME", "MCP tool response was lost or invalid; call was not retried");
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.connected = false; this.tools.clear(); this.generation++;
    await this.client.close();
  }
}
