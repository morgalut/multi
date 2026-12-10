import type { Readable, Writable } from "node:stream";
import { DomainError } from "../domain/errors.js";
import {
  FrameDecoder,
  FrameError,
  HANDSHAKE_TIMEOUT_MS,
  PROTOCOL_NAME,
  RuntimeNotifications,
  SUPPORTED_PROTOCOL_VERSIONS,
  encodeFrame,
  negotiateVersion,
  parseHandshakeMessage,
  parseSessionMessage,
  type Event,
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
});

export interface WorkerOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly service: RuntimeService;
  readonly safety?: { handle(method: string, params: unknown): Promise<unknown>; dispose(): void };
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

  function notifyEvent(event: Event): void {
    if (state !== "ready") return;
    const params = RuntimeNotifications["event.appended"].parse({ event });
    const n: Notification = { type: "notification", method: "event.appended", params };
    if (!write(n)) log("error", `event ${event.id} notification exceeds frame cap`);
  }

  function close(code: number): void {
    if (state === "closed") return;
    state = "closed";
    clearTimeout(timer);
    unsubscribe?.();
    opts.safety?.dispose();
    opts.input.off("data", onData);
    opts.input.off("end", onEnd);
    opts.input.off("close", onEnd);
    opts.input.off("error", onError);
    opts.output.end();
    resolveExit(code);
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
    const version = negotiateVersion(parsed.value.versions, opts.supportedVersions ?? [2, ...SUPPORTED_PROTOCOL_VERSIONS]);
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
    const operation = msg.method.startsWith("safety.")
      ? negotiatedVersion !== 2
        ? Promise.reject(new DomainError("VERSION_MISMATCH", "safety methods require negotiated protocol v2"))
        : opts.safety
          ? opts.safety.handle(msg.method, msg.params)
          : Promise.reject(new DomainError("UNSUPPORTED_ISOLATION", "native broker not configured"))
      : opts.service.handle(msg.method, msg.params);
    operation.then(
        (result) => sendResponse({ type: "response", id, result }),
        (e: unknown) => {
          const error = toRpcError(e);
          if (error.code === "INTERNAL") log("error", `request ${id} (${msg.method}) failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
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
