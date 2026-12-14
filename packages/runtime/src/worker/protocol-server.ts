import type { Readable, Writable } from "node:stream";
import { DomainError } from "../domain/errors.js";
import {
  AUTONOMY_PROTOCOL_VERSION, AutonomyRuntimeMethods,
  FrameDecoder,
  FrameError,
  PROJECT_CONTEXT_PROTOCOL_VERSION,
  DIRECT_EDIT_PROTOCOL_VERSION,
  DirectEditRuntimeMethods,
  ProjectEditRuntimeMethods,
  PROJECT_EDIT_PROTOCOL_VERSION,
  HANDSHAKE_TIMEOUT_MS,
  MODEL_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION,
  PATCH_PROTOCOL_VERSION,
  WORKFLOW_PROTOCOL_VERSION,
  REVIEWER_PROTOCOL_VERSION,
  ORCHESTRATOR_PROTOCOL_VERSION,
  CONTEXT_PROTOCOL_VERSION,
  HARNESS_PROTOCOL_VERSION,
  MODEL_CATALOG_PROTOCOL_VERSION,
  ModelCatalogRuntimeMethods,
  MODEL_ASSET_PROTOCOL_VERSION,
  ModelAssetRuntimeMethods,
  ModelRuntimeMethods,
  PROTOCOL_NAME,
  RuntimeNotifications,
  SAFETY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  encodeFrame,
  negotiateVersion,
  parseHandshakeMessage,
  parseSessionMessage,
  type Event,
  type EventKind,
  type HelloAck,
  type HelloReject,
  type Notification,
  type Response,
} from "@agent-studio/contracts";
import { toRpcError, type LogFn, type RuntimeService } from "../application/runtime-service.js";

/** Worker process exit codes (part of the extension <-> worker contract). */
export const ExitCode = Object.freeze({
  /** Peer closed the transport after a successful handshake. */
  OK: 0,
  /** Protocol violation before/at handshake (non-hello first message, invalid hello, closed before hello). */
  HANDSHAKE_PROTOCOL_ERROR: 2,
  /** No common protocol version; hello_reject was sent. */
  VERSION_MISMATCH: 3,
  /** No hello within HANDSHAKE_TIMEOUT_MS. */
  HANDSHAKE_TIMEOUT: 4,
  /** Invalid message after handshake, including reused request IDs and exhausted request-ID tracking. */
  INVALID_MESSAGE: 5,
  /** Framing error: oversize header, invalid UTF-8 or invalid JSON. Transport closed without resync. */
  FRAMING_ERROR: 6,
  /** Bad invocation: missing/invalid --db or fd 3 not open (EX_USAGE). */
  USAGE: 64,
  /** Persistence startup checks failed (PERSISTENCE_UNAVAILABLE). */
  PERSISTENCE_UNAVAILABLE: 69,
  /** Unexpected internal failure. */
  INTERNAL: 70,
  /** The workspace database is exclusively owned by another live runtime (CONFLICT at open; EX_TEMPFAIL). */
  DB_IN_USE: 75,
  /** Queued protocol output reached its byte bound; saved events remain durable. */
  RESOURCE_LIMIT: 76,
});

export interface WorkerOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly service: RuntimeService;
  readonly safety?: { handle(method: string, params: unknown): Promise<unknown>; dispose(): void };
  readonly review?: { handle(method: string, params: unknown): Promise<unknown>; close(): void };
  readonly workflow?: { handle(method: string, params: unknown): Promise<unknown>; close(): Promise<void> };
  readonly harness?: { handle(method: string, params: unknown): Promise<unknown> };
  readonly context?: { handle(method: string, params: unknown): Promise<unknown>; close(): Promise<void> };
  readonly orchestrator?: { handle(method: string, params: unknown): Promise<unknown>; close(): Promise<void> };
  readonly reviewer?: { handle(method: string, params: unknown): Promise<unknown>; close(): Promise<void> };
  readonly mcp?: { handle(method: string, params: unknown): Promise<unknown>; close(): Promise<void> };
  readonly peer?: { readonly name: string; readonly build: string };
  readonly handshakeTimeoutMs?: number;
  readonly supportedVersions?: readonly number[];
  readonly log?: LogFn;
}

export interface WorkerHandle {
  /** Resolves with the exit code once the transport is closed. */
  readonly exited: Promise<number>;
  /** Closes the transport (idempotent). */
  close(code: number): void;
}

/**
 * Versions this worker speaks, highest preferred: v3 = v2 + model gateway methods (ADR 0012),
 * v2 = v1 + safety methods, v1 = sessions/chat/events. Lower versions never reach higher-version methods.
 */
export const WORKER_PROTOCOL_VERSIONS: readonly number[] = Object.freeze([AUTONOMY_PROTOCOL_VERSION, PROJECT_EDIT_PROTOCOL_VERSION, DIRECT_EDIT_PROTOCOL_VERSION, PROJECT_CONTEXT_PROTOCOL_VERSION, MODEL_CATALOG_PROTOCOL_VERSION, MODEL_ASSET_PROTOCOL_VERSION, HARNESS_PROTOCOL_VERSION, CONTEXT_PROTOCOL_VERSION, ORCHESTRATOR_PROTOCOL_VERSION, REVIEWER_PROTOCOL_VERSION, WORKFLOW_PROTOCOL_VERSION, PATCH_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION, MODEL_PROTOCOL_VERSION, SAFETY_PROTOCOL_VERSION, ...SUPPORTED_PROTOCOL_VERSIONS]);

const V1 = 1;
/**
 * Minimum negotiated version that may receive each event payload in full; older peers receive a log
 * summary under the same ID/sequence. Exhaustive by type: a new kind fails typecheck until versioned here.
 */
export const WIRE_EVENT_MIN_VERSION: Readonly<Record<EventKind, number>> = Object.freeze({
  "session.created": V1, "session.mode_changed": V1, "session.policy_changed": V1, "chat.user_message": V1,
  "model.stream_started": V1, "model.text_delta": V1, "model.stream_finished": V1, "model.stream_cancelled": V1, "model.stream_failed": V1,
  "log": V1,
  "session.model_changed": MODEL_PROTOCOL_VERSION, "model.run_bound": MODEL_PROTOCOL_VERSION, "model.tool_request": MODEL_PROTOCOL_VERSION,
  "model.usage": MODEL_PROTOCOL_VERSION, "model.finish_reason": MODEL_PROTOCOL_VERSION, "model.retry": MODEL_PROTOCOL_VERSION,
  "mcp.server_status": MCP_PROTOCOL_VERSION, "mcp.tools_changed": MCP_PROTOCOL_VERSION, "mcp.tool_call_pending": MCP_PROTOCOL_VERSION,
  "mcp.tool_call_decided": MCP_PROTOCOL_VERSION, "mcp.tool_call_result": MCP_PROTOCOL_VERSION, "mcp.server_request_denied": MCP_PROTOCOL_VERSION,
  "mcp.oauth_required": MCP_PROTOCOL_VERSION,
  "patch.review_changed": PATCH_PROTOCOL_VERSION,
  "workflow.changed": WORKFLOW_PROTOCOL_VERSION, "workflow.model_result": WORKFLOW_PROTOCOL_VERSION, "workflow.decision": WORKFLOW_PROTOCOL_VERSION,
  "reviewer.changed": REVIEWER_PROTOCOL_VERSION, "reviewer.disposition": REVIEWER_PROTOCOL_VERSION, "reviewer.model_result": REVIEWER_PROTOCOL_VERSION,
  "reviewer.correction_linked": REVIEWER_PROTOCOL_VERSION,
  "orchestrator.changed": ORCHESTRATOR_PROTOCOL_VERSION, "orchestrator.model_result": ORCHESTRATOR_PROTOCOL_VERSION,
  "context.dispatch_prepared": CONTEXT_PROTOCOL_VERSION, "context.prepared": CONTEXT_PROTOCOL_VERSION, "context.cache_cleared": CONTEXT_PROTOCOL_VERSION,
  "context.packed": CONTEXT_PROTOCOL_VERSION, "context.refused": CONTEXT_PROTOCOL_VERSION, "context.indexed": CONTEXT_PROTOCOL_VERSION,
  "context.queried": CONTEXT_PROTOCOL_VERSION,
  "harness.compatibility_checked": HARNESS_PROTOCOL_VERSION,
  "context.chat_prepared": PROJECT_CONTEXT_PROTOCOL_VERSION, "context.chat_refused": PROJECT_CONTEXT_PROTOCOL_VERSION,
});
/** Fail closed: an unlisted kind is only sent in full at the newest version this worker speaks. */
const NEWEST_WORKER_VERSION = Math.max(...WORKER_PROTOCOL_VERSIONS);

type State = "awaiting_hello" | "ready" | "closed";
const MAX_SPARSE_REQUEST_IDS = 4096;

/**
 * Protocol endpoint (handshake RESPONDER). Transport-agnostic so it can be tested in-process with
 * PassThrough streams; src/worker/main.ts binds it to fd 3.
 */
export function createWorker(opts: WorkerOptions): WorkerHandle {
  const log: LogFn = opts.log ?? (() => {});
  const peer = opts.peer ?? { name: "agent-studio-runtime", build: "dev" };
  const decoder = new FrameDecoder();
  // IDs starting at 1 form a compact prefix. Retain other IDs until they can join it.
  let highestContiguousRequestId = 0;
  const sparseRequestIds = new Set<number>();
  let state: State = "awaiting_hello";
  let negotiatedVersion = 0;
  let unsubscribe: (() => void) | undefined;
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((r) => (resolveExit = r));

  const timer = setTimeout(() => {
    if (state === "awaiting_hello") {
      log("warn", "handshake timeout");
      close(ExitCode.HANDSHAKE_TIMEOUT);
    }
  }, opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);

  function write(msg: unknown): boolean {
    if (state === "closed") return false;
    let frame: Uint8Array;
    try {
      frame = encodeFrame(msg);
    } catch (e) {
      if (e instanceof FrameError) return false;
      throw e;
    }
    if (opts.output.writableLength + frame.byteLength > 1024 * 1024) {
      log("warn", "protocol output reached its one-MiB memory bound; closing the slow connection. Saved events remain available for replay.");
      close(ExitCode.RESOURCE_LIMIT);
      return false;
    }
    opts.output.write(frame);
    return true;
  }

  function sendResponse(res: Response): void {
    if (!write(res)) {
      if (state === "closed") return;
      log("error", `response ${res.id} exceeds frame cap; sending error instead`);
      write({ type: "response", id: res.id, error: { code: "INTERNAL", message: "response exceeds frame size cap" } } satisfies Response);
    }
  }

  /** Versioned wire projection only; durable evidence is never rewritten or dropped. */
  function wireEvent(event: Event): Event {
    const kind = event.payload.kind;
    const required = Object.hasOwn(WIRE_EVENT_MIN_VERSION, kind) ? WIRE_EVENT_MIN_VERSION[kind] : NEWEST_WORKER_VERSION;
    if (negotiatedVersion >= required) return event;
    const family = kind.split(".")[0]!;
    return { ...event, payload: { kind: "log", level: "info", message: `${family.charAt(0).toUpperCase()}${family.slice(1)} activity ${kind}; full metadata requires protocol v${required}. The original event is retained under the same ID and sequence.` } };
  }

  function notifyEvent(event: Event): void {
    if (state !== "ready") return;
    const params = RuntimeNotifications["event.appended"].parse({ event: wireEvent(event) });
    const n: Notification = { type: "notification", method: "event.appended", params };
    if (!write(n) && (state as State) !== "closed") log("error", `event ${event.id} notification exceeds frame cap`);
  }

  function close(code: number): void {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timer);
    unsubscribe?.();
    opts.input.off("data", onData);
    opts.input.off("end", onEnd);
    opts.input.off("close", onEnd);
    opts.input.off("error", onError);
    opts.output.end();
    // The private broker must outlive MCP cancellation/outcome journaling. Resolve process exit only
    // after that cleanup, before the entry point closes the sole runtime database owner.
    void (async () => {
      try { if (opts.context) await opts.context.close(); }
      catch { log("error", "context shutdown failed"); }
      try { if (opts.orchestrator) await opts.orchestrator.close(); }
      catch { log("error", "orchestrator shutdown failed; operations were not retried"); }
      try { if (opts.reviewer) await opts.reviewer.close(); }
      catch { log("error", "reviewer shutdown failed; operations were not retried"); }
      try { if (opts.workflow) await opts.workflow.close(); }
      catch { log("error", "workflow shutdown failed; operations were not retried"); }
      try { if (opts.mcp) await opts.mcp.close(); }
      catch { log("error", "MCP shutdown failed; operations were not retried"); }
      finally { opts.review?.close(); opts.safety?.dispose(); resolveExit(code); }
    })();
  }

  function reject(reason: string, code: number): void {
    write({ type: "hello_reject", protocol: PROTOCOL_NAME, reason: reason.slice(0, 1024) } satisfies HelloReject);
    close(code);
  }

  function onHandshake(raw: unknown): void {
    const parsed = parseHandshakeMessage(raw);
    if (!parsed.ok) {
      log("warn", `handshake: invalid first message: ${parsed.error.message}`);
      return reject(`expected hello: ${parsed.error.message}`, ExitCode.HANDSHAKE_PROTOCOL_ERROR);
    }
    const version = negotiateVersion(parsed.value.versions, opts.supportedVersions ?? WORKER_PROTOCOL_VERSIONS);
    if (version === null) {
      log("warn", `handshake: no common version (offered ${parsed.value.versions.join(",")})`);
      return reject("no common protocol version", ExitCode.VERSION_MISMATCH);
    }
    negotiatedVersion = version;
    clearTimeout(timer);
    write({ type: "hello_ack", protocol: PROTOCOL_NAME, version, peer: { name: peer.name, build: peer.build } } satisfies HelloAck);
    state = "ready";
    unsubscribe = opts.service.subscribe(notifyEvent);
    log("info", `handshake complete: v${version} with ${parsed.value.peer.name}`);
  }

  function onSessionMessage(raw: unknown): void {
    const parsed = parseSessionMessage(raw);
    if (!parsed.ok) {
      log("warn", `invalid message: ${parsed.error.message}`);
      return close(ExitCode.INVALID_MESSAGE);
    }
    const msg = parsed.value;
    if (msg.type !== "request") {
      // The worker never issues requests and accepts no inbound notifications in v1.
      log("warn", `unexpected inbound ${msg.type}`);
      return close(ExitCode.INVALID_MESSAGE);
    }
    const id = msg.id;
    if (id <= highestContiguousRequestId || sparseRequestIds.has(id)) {
      log("warn", `reused request id ${id}`);
      return close(ExitCode.INVALID_MESSAGE);
    }
    if (id === highestContiguousRequestId + 1) {
      highestContiguousRequestId = id;
      while (sparseRequestIds.delete(highestContiguousRequestId + 1)) highestContiguousRequestId++;
    } else {
      if (sparseRequestIds.size >= MAX_SPARSE_REQUEST_IDS) {
        log("warn", "sparse request id limit exceeded");
        return close(ExitCode.INVALID_MESSAGE);
      }
      sparseRequestIds.add(id);
    }
    // Request params are never logged. models.credentials.provide carries a secret: not even an error stack is logged for it.
    const sensitive = msg.method.startsWith("modelAssets.") || msg.method === "models.credentials.provide" || msg.method.startsWith("mcp.") || msg.method.startsWith("patch.") || msg.method.startsWith("workflow.") || msg.method.startsWith("reviewer.") || msg.method.startsWith("orchestrator.") || msg.method.startsWith("context.") || msg.method.startsWith("harness.");
    const operation = Object.hasOwn(AutonomyRuntimeMethods,msg.method)&&negotiatedVersion<AUTONOMY_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Scoped agent automation requires protocol v16."))
      : Object.hasOwn(ProjectEditRuntimeMethods,msg.method)&&negotiatedVersion<PROJECT_EDIT_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Automatic project editing requires protocol v15."))
      : Object.hasOwn(DirectEditRuntimeMethods, msg.method) && negotiatedVersion < DIRECT_EDIT_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Direct-edit methods require protocol v14."))
      : msg.method === "context.chat" && negotiatedVersion < PROJECT_CONTEXT_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Project context chat requires protocol v13."))
      : Object.hasOwn(ModelCatalogRuntimeMethods,msg.method) && negotiatedVersion < MODEL_CATALOG_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Paged catalogs require runtime protocol v12."))
      : Object.hasOwn(ModelAssetRuntimeMethods,msg.method) && negotiatedVersion < MODEL_ASSET_PROTOCOL_VERSION
      ? Promise.reject(new DomainError("VERSION_MISMATCH","Model assets require runtime protocol v11."))
      : msg.method.startsWith("harness.")
      ? negotiatedVersion < HARNESS_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "harness compatibility requires negotiated protocol v10"))
        : opts.harness ? opts.harness.handle(msg.method, msg.params) : Promise.reject(new DomainError("CAPABILITY_UNSUPPORTED", "harness assessment is unavailable"))
      : msg.method.startsWith("context.")
      ? negotiatedVersion < CONTEXT_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "context methods require negotiated protocol v9"))
        : opts.context ? opts.context.handle(msg.method, msg.params) : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "context service is unavailable"))
      : msg.method.startsWith("orchestrator.")
      ? negotiatedVersion < ORCHESTRATOR_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "orchestration methods require negotiated protocol v8"))
        : opts.orchestrator ? opts.orchestrator.handle(msg.method, msg.params) : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "orchestrator is unavailable"))
      : msg.method.startsWith("reviewer.")
      ? negotiatedVersion < REVIEWER_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "reviewer methods require negotiated protocol v7"))
        : opts.reviewer ? opts.reviewer.handle(msg.method, msg.params) : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "reviewer is unavailable"))
      : msg.method.startsWith("workflow.")
      ? negotiatedVersion < WORKFLOW_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "workflow methods require negotiated protocol v6"))
        : opts.workflow ? opts.workflow.handle(msg.method, msg.params) : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "workflow is unavailable"))
      : msg.method.startsWith("patch.")
      ? negotiatedVersion < PATCH_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "patch methods require negotiated protocol v5"))
        : opts.review ? opts.review.handle(msg.method, msg.params) : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "patch gateway is unavailable"))
      : msg.method.startsWith("mcp.")
      ? negotiatedVersion < MCP_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "MCP methods require negotiated protocol v4"))
        : opts.mcp
          ? opts.mcp.handle(msg.method, msg.params)
          : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "MCP host is not configured"))
      : msg.method.startsWith("safety.")
      ? negotiatedVersion < SAFETY_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "safety methods require negotiated protocol v2 or later"))
        : opts.safety
          ? opts.safety.handle(msg.method, msg.params)
          : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "native broker not configured"))
      : Object.hasOwn(ModelRuntimeMethods, msg.method) && negotiatedVersion < MODEL_PROTOCOL_VERSION
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "model methods require negotiated protocol v3"))
        : opts.service.handle(msg.method, msg.params);
    operation.then(
        (result) => sendResponse({ type: "response", id, result: msg.method === "events.replay" && Array.isArray(result) ? (result as Event[]).map(wireEvent) : result }),
        (e: unknown) => {
          const error = toRpcError(e);
          if (error.code === "INTERNAL") {
            log("error", sensitive ? `request ${id} (${msg.method}) failed` : `request ${id} (${msg.method}) failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
          }
          sendResponse({ type: "response", id, error });
        },
      );
  }

  function onData(chunk: Buffer | string): void {
    if (state === "closed") return;
    let messages: unknown[];
    try {
      messages = decoder.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    } catch (e) {
      log("warn", `framing error: ${e instanceof Error ? e.message : String(e)}`);
      return close(ExitCode.FRAMING_ERROR);
    }
    for (const m of messages) {
      if ((state as State) === "closed") return; // may change inside handlers
      if (state === "awaiting_hello") onHandshake(m);
      else onSessionMessage(m);
    }
  }

  function onEnd(): void {
    if (state === "awaiting_hello") {
      log("warn", "transport closed before handshake");
      close(ExitCode.HANDSHAKE_PROTOCOL_ERROR);
    } else {
      close(ExitCode.OK);
    }
  }

  function onError(e: Error): void {
    log("error", `transport error: ${e.message}`);
    close(state === "awaiting_hello" ? ExitCode.HANDSHAKE_PROTOCOL_ERROR : ExitCode.INTERNAL);
  }

  opts.input.on("data", onData);
  opts.input.on("end", onEnd);
  opts.input.on("close", onEnd);
  opts.input.on("error", onError);

  return { exited, close };
}
