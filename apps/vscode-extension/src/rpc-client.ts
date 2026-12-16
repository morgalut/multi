/**
 * Typed RPC client for the runtime worker (protocol agentstudio.rpc v1–v3, initiator side, post-handshake).
 * v2 adds the safety methods, v3 adds the model gateway methods (ADR 0012); each is refused locally when the
 * negotiated version does not carry it.
 * Pure: no vscode import; the transport is injected. Every inbound message is validated with the frozen
 * contracts; any protocol violation closes the transport (fail closed) and rejects all pending requests.
 */
import {
  AUTONOMY_PROTOCOL_VERSION, AutonomyRuntimeMethods,
  DirectEditRuntimeMethods,
  ProjectEditRuntimeMethods,
  PROJECT_EDIT_PROTOCOL_VERSION,
  DIRECT_EDIT_PROTOCOL_VERSION,
  ProjectContextRuntimeMethods,
  PROJECT_CONTEXT_PROTOCOL_VERSION,
  FrameError,
  ORCHESTRATOR_PROTOCOL_VERSION,
  CONTEXT_PROTOCOL_VERSION,
  HARNESS_PROTOCOL_VERSION,
  MODEL_CATALOG_PROTOCOL_VERSION,
  ModelCatalogRuntimeMethods,
  MODEL_ASSET_PROTOCOL_VERSION,
  ModelAssetRuntimeMethods,
  HarnessRuntimeMethods,
  ContextRuntimeMethods,
  OrchestratorRuntimeMethods,
  PATCH_PROTOCOL_VERSION,
  PatchRuntimeMethods,
  WORKFLOW_PROTOCOL_VERSION,
  WorkflowRuntimeMethods,
  REVIEWER_PROTOCOL_VERSION,
  ReviewerRuntimeMethods,
  MCP_PROTOCOL_VERSION,
  McpRuntimeMethods,
  MODEL_PROTOCOL_VERSION,
  ModelRuntimeMethods,
  RuntimeMethods,
  RuntimeNotifications,
  SAFETY_PROTOCOL_VERSION,
  SafetyRuntimeMethods,
  encodeFrame,
  parseSessionMessage,
  type ErrorCode,
  type Event,
  type Request,
} from "@agent-studio/contracts";
import type { z } from "zod";
import type { CloseReason, MessageTransport } from "./transport.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const MAX_PENDING_REQUESTS = 64;
const RESERVED_CONTROL_REQUESTS = 8;
const MAX_PENDING_FRAME_BYTES = 1024 * 1024;
const RESERVED_CONTROL_BYTES = 64 * 1024;

export type RpcFailureKind = "remote" | "timeout" | "closed" | "invalid_params" | "invalid_result" | "capacity";

/**
 * Methods that change runtime state. If a sent request has no usable response, the client cannot know
 * whether it executed. It fails with UNKNOWN_OUTCOME and is never re-sent. Callers
 * reconcile by reading state (session.list / events.replay). v1 has no cross-connection idempotency keys
 * (review R-03; protocols/README.md).
 */
const methods = { ...AutonomyRuntimeMethods, ...ProjectEditRuntimeMethods, ...DirectEditRuntimeMethods, ...ProjectContextRuntimeMethods, ...ModelCatalogRuntimeMethods, ...ModelAssetRuntimeMethods, ...RuntimeMethods, ...SafetyRuntimeMethods, ...ModelRuntimeMethods, ...McpRuntimeMethods, ...PatchRuntimeMethods, ...WorkflowRuntimeMethods, ...ReviewerRuntimeMethods, ...OrchestratorRuntimeMethods, ...ContextRuntimeMethods, ...HarnessRuntimeMethods };
export type ClientMethod = keyof typeof methods;
export type ClientParams<M extends ClientMethod> = z.infer<(typeof methods)[M]["params"]>;
export type ClientResult<M extends ClientMethod> = z.infer<(typeof methods)[M]["result"]>;

/** The request half of RpcClient, for modules that only issue typed requests (tests inject fakes). */
export interface RuntimeRequester {
  readonly version?: number;
  request<M extends ClientMethod>(method: M, params: ClientParams<M>, timeoutMs?: number): Promise<ClientResult<M>>;
}

export const MUTATING_METHODS: ReadonlySet<ClientMethod> = new Set<ClientMethod>([
  ...(Object.keys(AutonomyRuntimeMethods) as (keyof typeof AutonomyRuntimeMethods)[]),
  "modelAssets.prepare", "modelAssets.start", "modelAssets.cancel",
  "workflow.edit.locate", "workflow.edit.prepare", "workflow.edit.request", "context.chat", "context.prepare", "context.clearCache",
  ...(Object.keys(OrchestratorRuntimeMethods).filter(m => !["orchestrator.models", "orchestrator.get", "orchestrator.list"].includes(m)) as (keyof typeof OrchestratorRuntimeMethods)[]),
  "session.create", "session.setMode", "session.setPolicy", "chat.send", "chat.cancel",
  "safety.prepare", "safety.decide", "safety.start", "safety.cancel",
  ...(Object.keys(ReviewerRuntimeMethods).filter(m => !["reviewer.model", "reviewer.get", "reviewer.list", "reviewer.findings", "reviewer.finding.get", "reviewer.memoryPolicy"].includes(m)) as (keyof typeof ReviewerRuntimeMethods)[]),
  ...(Object.keys(WorkflowRuntimeMethods).filter(m => !["workflow.model", "workflow.plan.list", "workflow.plan.get", "workflow.task.list", "workflow.task.get"].includes(m)) as (keyof typeof WorkflowRuntimeMethods)[]),
  ...(Object.keys(PatchRuntimeMethods).filter(m => !["patch.list", "patch.get", "patch.content", "patch.comments.list", "patch.status"].includes(m)) as (keyof typeof PatchRuntimeMethods)[]),
  ...(Object.keys(McpRuntimeMethods).filter(m => !["mcp.servers.list", "mcp.status.list", "mcp.tools.list", "mcp.resources.list", "mcp.prompts.list", "mcp.import.preview"].includes(m)) as (keyof typeof McpRuntimeMethods)[]),
  // Stage 03 (protocol v3): connection, credential and binding changes.
  "models.connections.upsert", "models.connections.remove", "models.credentials.provide", "models.credentials.clear", "session.setModel",
]);
const lostOutcomeCode = (method: ClientMethod, fallback: ErrorCode): ErrorCode =>
  MUTATING_METHODS.has(method) ? "UNKNOWN_OUTCOME" : fallback;

/** A failed request. `code` is the runtime's ErrorCode for remote errors, or a local classification. */
export class RpcRequestError extends Error {
  constructor(
    public readonly kind: RpcFailureKind,
    public readonly code: ErrorCode,
    message: string,
    public readonly method: string,
  ) {
    super(code === "UNKNOWN_OUTCOME" ? `The operation may have completed. Check the session history and current state before trying again. ${message}` : message);
    this.name = "RpcRequestError";
  }
}

export interface EventAppended {
  readonly method: "event.appended";
  readonly event: Event;
}
export type RuntimeNotification = EventAppended;

interface Pending {
  readonly frameBytes: number;
  readonly method: ClientMethod;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: RpcRequestError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface RpcClientOptions {
  readonly timeoutMs?: number;
  readonly protocolVersion?: number;
  readonly log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

function issues(err: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> }): string {
  return err.issues
    .slice(0, 4)
    .map((i) => `${i.path.map(String).join(".") || "<root>"}: ${i.message}`)
    .join("; ");
}

export class RpcClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Ids whose caller already timed out; a late response is dropped instead of treated as unsolicited. */
  private readonly abandoned = new Set<number>();
  private readonly listeners = new Set<(n: RuntimeNotification) => void>();
  private readonly closeListeners = new Set<(r: CloseReason) => void>();
  private readonly timeoutMs: number;
  private readonly protocolVersion: number;
  private readonly log: NonNullable<RpcClientOptions["log"]>;
  private closedReason: CloseReason | null = null;

  constructor(
    private readonly transport: MessageTransport,
    opts: RpcClientOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.protocolVersion = opts.protocolVersion ?? 1;
    this.log = opts.log ?? (() => {});
    transport.onClose((r) => this.onTransportClose(r));
    transport.setHandler((m) => this.onMessage(m));
  }

  get closed(): boolean {
    return this.closedReason !== null;
  }

  /** The negotiated protocol version (1, 2 or 3). */
  get version(): number {
    return this.protocolVersion;
  }

  request<M extends ClientMethod>(method: M, params: ClientParams<M>, timeoutMs: number = this.timeoutMs): Promise<ClientResult<M>> {
    if (this.closedReason) {
      return Promise.reject(new RpcRequestError("closed", "INTERNAL", `runtime connection closed: ${this.closedReason.message}`, method));
    }
    const control = method.endsWith(".cancel") || method.endsWith(".disconnect") || method.endsWith(".close");
    const limit = control ? MAX_PENDING_REQUESTS : MAX_PENDING_REQUESTS - RESERVED_CONTROL_REQUESTS;
    if (this.pending.size >= limit) return Promise.reject(new RpcRequestError("capacity", "BUDGET_EXCEEDED", "Runtime request capacity reached. Cancellation remains available; wait for pending operations before retrying. This request was not sent.", method));
    if (Object.hasOwn(SafetyRuntimeMethods, method) && this.protocolVersion < SAFETY_PROTOCOL_VERSION) {
      return Promise.reject(new RpcRequestError("remote", "UNSUPPORTED_ISOLATION", "The runtime connection does not support isolated commands.", method));
    }
    if (Object.hasOwn(ModelRuntimeMethods, method) && this.protocolVersion < MODEL_PROTOCOL_VERSION) {
      return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "The runtime does not support model connections (protocol v3 required). Restart the runtime after updating the extension.", method));
    }
    if (Object.hasOwn(McpRuntimeMethods, method) && this.protocolVersion < MCP_PROTOCOL_VERSION) {
      return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "MCP requires runtime protocol v4. Restart after updating the extension.", method));
    }
    if (Object.hasOwn(PatchRuntimeMethods, method) && this.protocolVersion < PATCH_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Patch review requires runtime protocol v5.", method));
    if (Object.hasOwn(WorkflowRuntimeMethods, method) && this.protocolVersion < WORKFLOW_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Plan and code workflows require runtime protocol v6.", method));
    if (Object.hasOwn(ReviewerRuntimeMethods, method) && this.protocolVersion < REVIEWER_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Standalone review requires runtime protocol v7.", method));
    if(Object.hasOwn(AutonomyRuntimeMethods,method)&&this.protocolVersion<AUTONOMY_PROTOCOL_VERSION)return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Scoped agent automation requires protocol v16.",method));
    if(Object.hasOwn(ProjectEditRuntimeMethods,method)&&this.protocolVersion<PROJECT_EDIT_PROTOCOL_VERSION)return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Automatic project editing requires protocol v15.",method));
    if(Object.hasOwn(DirectEditRuntimeMethods,method)&&this.protocolVersion<DIRECT_EDIT_PROTOCOL_VERSION)return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Direct file editing requires protocol v14.",method));
    if(Object.hasOwn(ProjectContextRuntimeMethods,method)&&this.protocolVersion<PROJECT_CONTEXT_PROTOCOL_VERSION)return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Project context chat requires protocol v13.",method));
    if(Object.hasOwn(ModelCatalogRuntimeMethods,method)&&this.protocolVersion<MODEL_CATALOG_PROTOCOL_VERSION)return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Paged catalogs require runtime protocol v12.",method));
    if (Object.hasOwn(ModelAssetRuntimeMethods,method) && this.protocolVersion < MODEL_ASSET_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote","VERSION_MISMATCH","Model downloads/imports require runtime protocol v11.",method));
    if (Object.hasOwn(HarnessRuntimeMethods, method) && this.protocolVersion < HARNESS_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Harness compatibility requires runtime protocol v10.", method));
    if (Object.hasOwn(ContextRuntimeMethods, method) && this.protocolVersion < CONTEXT_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Scoped context requires runtime protocol v9.", method));
    if (Object.hasOwn(OrchestratorRuntimeMethods, method) && this.protocolVersion < ORCHESTRATOR_PROTOCOL_VERSION) return Promise.reject(new RpcRequestError("remote", "VERSION_MISMATCH", "Multi-model orchestration requires runtime protocol v8.", method));
    const spec = methods[method];
    const checked = spec.params.safeParse(params);
    if (!checked.success) {
      return Promise.reject(new RpcRequestError("invalid_params", "INVALID_MESSAGE", `invalid params for ${method}: ${issues(checked.error)}`, method));
    }
    if (this.nextId >= Number.MAX_SAFE_INTEGER) {
      this.close("request id space exhausted");
      return Promise.reject(new RpcRequestError("closed", "INTERNAL", "request id space exhausted", method));
    }
    const id = this.nextId;
    const msg: Request = { type: "request", id, method, params: checked.data };
    let frameBytes: number;
    try {
      // Validate the exact frame before reserving its ID. A local rejection must leave no gap.
      frameBytes = encodeFrame(msg).byteLength;
    } catch (e) {
      if (e instanceof FrameError && e.reason === "OVERSIZE") {
        return Promise.reject(new RpcRequestError("invalid_params", "INVALID_MESSAGE", `${method} request exceeds the frame size limit.`, method));
      }
      return Promise.reject(e);
    }
    const pendingBytes = [...this.pending.values()].reduce((total, request) => total + request.frameBytes, 0);
    if (pendingBytes + frameBytes > MAX_PENDING_FRAME_BYTES - (control ? 0 : RESERVED_CONTROL_BYTES)) return Promise.reject(new RpcRequestError("capacity", "BUDGET_EXCEEDED", "Runtime request byte budget reached. This request was not sent; wait for pending operations before retrying.", method));
    this.nextId++;
    return new Promise<ClientResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        this.abandoned.add(id);
        if (this.abandoned.size > 1024) {
          const oldest = this.abandoned.values().next();
          if (!oldest.done) this.abandoned.delete(oldest.value);
        }
        reject(new RpcRequestError("timeout", lostOutcomeCode(method, "INTERNAL"), `${method} timed out after ${timeoutMs} ms`, method));
      }, timeoutMs);
      this.pending.set(id, { frameBytes, method, resolve: resolve as (v: unknown) => void, reject, timer });
      try {
        this.transport.send(msg);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        const message = `could not send ${method}: ${e instanceof Error ? e.message : String(e)}`;
        reject(new RpcRequestError("closed", lostOutcomeCode(method, "INTERNAL"), message, method));
        // A transport failure can occur after bytes reach the peer. Do not reuse the ID.
        this.close(message);
      }
    });
  }

  onNotification(listener: (n: RuntimeNotification) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(listener: (r: CloseReason) => void): () => void {
    if (this.closedReason) {
      const r = this.closedReason;
      queueMicrotask(() => listener(r));
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(message = "closed by client"): void {
    this.transport.close({ kind: "local", message });
  }

  private violation(message: string): void {
    this.log("error", `protocol violation from runtime: ${message}`);
    this.transport.close({ kind: "protocol", message });
  }

  private onMessage(raw: unknown): void {
    const parsed = parseSessionMessage(raw);
    if (!parsed.ok) return this.violation(`invalid message: ${parsed.error.message}`);
    const msg = parsed.value;
    switch (msg.type) {
      case "request":
        return this.violation(`unexpected request ${msg.method} from runtime`);
      case "notification": {
        if (msg.method !== "event.appended") return this.violation(`unknown notification ${msg.method.slice(0, 64)}`);
        const params = RuntimeNotifications["event.appended"].safeParse(msg.params);
        if (!params.success) return this.violation(`invalid event.appended params: ${issues(params.error)}`);
        const n: EventAppended = { method: "event.appended", event: params.data.event };
        for (const l of [...this.listeners]) {
          try {
            l(n);
          } catch (e) {
            this.log("warn", `notification listener threw: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        return;
      }
      case "response": {
        const p = this.pending.get(msg.id);
        if (!p) {
          if (this.abandoned.delete(msg.id)) return;
          return this.violation(`response for unknown request id ${msg.id}`);
        }
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if ("error" in msg) {
          p.reject(new RpcRequestError("remote", msg.error.code, msg.error.message, p.method));
          return;
        }
        const result = methods[p.method].result.safeParse(msg.result);
        if (!result.success) {
          p.reject(new RpcRequestError("invalid_result", lostOutcomeCode(p.method, "INVALID_MESSAGE"), `invalid result for ${p.method}: ${issues(result.error)}`, p.method));
          return this.violation(`result of ${p.method} does not match the contract`);
        }
        p.resolve(result.data);
        return;
      }
    }
  }

  private onTransportClose(reason: CloseReason): void {
    if (this.closedReason) return;
    this.closedReason = reason;
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.abandoned.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(new RpcRequestError("closed", lostOutcomeCode(p.method, "INTERNAL"), `runtime connection closed: ${reason.message}`, p.method));
    }
    for (const l of [...this.closeListeners]) l(reason);
    this.closeListeners.clear();
    this.listeners.clear();
  }
}
