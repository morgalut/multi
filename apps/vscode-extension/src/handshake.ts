import {
  AUTONOMY_PROTOCOL_VERSION,
  DIRECT_EDIT_PROTOCOL_VERSION,
  PROJECT_EDIT_PROTOCOL_VERSION,
  PROJECT_CONTEXT_PROTOCOL_VERSION,
  HANDSHAKE_TIMEOUT_MS,
  ORCHESTRATOR_PROTOCOL_VERSION,
  CONTEXT_PROTOCOL_VERSION,
  HARNESS_PROTOCOL_VERSION,
  MODEL_CATALOG_PROTOCOL_VERSION,
  MODEL_ASSET_PROTOCOL_VERSION,
  HelloAck,
  HelloReject,
  PATCH_PROTOCOL_VERSION,
  WORKFLOW_PROTOCOL_VERSION,
  REVIEWER_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION,
  MODEL_PROTOCOL_VERSION,
  PROTOCOL_NAME,
  SAFETY_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type Hello,
} from "@agent-studio/contracts";
import type { MessageTransport } from "./transport.js";

export type HandshakeFailure =
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "unoffered_version"; readonly version: number }
  | { readonly kind: "invalid_reply"; readonly detail: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "closed"; readonly detail: string };

export class HandshakeError extends Error {
  constructor(public readonly failure: HandshakeFailure) {
    super(describeHandshakeFailure(failure));
    this.name = "HandshakeError";
  }
}

export function describeHandshakeFailure(f: HandshakeFailure): string {
  switch (f.kind) {
    case "rejected":
      return `runtime rejected the handshake: ${f.reason}`;
    case "unoffered_version":
      return `runtime acknowledged protocol version ${f.version}, which was not offered`;
    case "invalid_reply":
      return `invalid handshake reply: ${f.detail}`;
    case "timeout":
      return "runtime did not answer the handshake in time";
    case "closed":
      return `runtime closed the connection during the handshake (${f.detail})`;
  }
}

/** v3 (model gateway) supersedes v2 (safety) which supersedes v1; an older worker picks the newest it knows. */
export const DEFAULT_OFFERED_VERSIONS: readonly number[] = [AUTONOMY_PROTOCOL_VERSION, PROJECT_EDIT_PROTOCOL_VERSION, DIRECT_EDIT_PROTOCOL_VERSION, PROJECT_CONTEXT_PROTOCOL_VERSION, MODEL_CATALOG_PROTOCOL_VERSION, MODEL_ASSET_PROTOCOL_VERSION, HARNESS_PROTOCOL_VERSION, CONTEXT_PROTOCOL_VERSION, ORCHESTRATOR_PROTOCOL_VERSION, REVIEWER_PROTOCOL_VERSION, WORKFLOW_PROTOCOL_VERSION, PATCH_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION, MODEL_PROTOCOL_VERSION, SAFETY_PROTOCOL_VERSION, ...SUPPORTED_PROTOCOL_VERSIONS];

/**
 * Versions the extension offers a worker: v3 first, then the pre-Stage-03 list. Without a trusted native
 * safety configuration the pre-v3 fallback is v1 only (the extension never claims safety it cannot use).
 */
export function offeredVersions(nativeSafety: boolean): readonly number[] {
  return [AUTONOMY_PROTOCOL_VERSION, PROJECT_EDIT_PROTOCOL_VERSION, DIRECT_EDIT_PROTOCOL_VERSION, PROJECT_CONTEXT_PROTOCOL_VERSION, MODEL_CATALOG_PROTOCOL_VERSION, MODEL_ASSET_PROTOCOL_VERSION, HARNESS_PROTOCOL_VERSION, CONTEXT_PROTOCOL_VERSION, ORCHESTRATOR_PROTOCOL_VERSION, REVIEWER_PROTOCOL_VERSION, WORKFLOW_PROTOCOL_VERSION, PATCH_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION, MODEL_PROTOCOL_VERSION, ...(nativeSafety ? [SAFETY_PROTOCOL_VERSION] : SUPPORTED_PROTOCOL_VERSIONS)];
}

export interface HandshakeOptions {
  readonly versions?: readonly number[];
  readonly peer: { readonly name: string; readonly build: string };
  readonly timeoutMs?: number;
}

/**
 * Initiator side of the ADR 0003 handshake. Sends `hello`, accepts only `hello_ack` (with a version we
 * offered) or `hello_reject`. Any failure closes the transport (fail closed). On success the transport
 * handler is cleared so later messages are buffered until the RPC client attaches.
 */
export function performHandshake(transport: MessageTransport, opts: HandshakeOptions): Promise<HelloAck> {
  const versions = [...(opts.versions ?? DEFAULT_OFFERED_VERSIONS)];
  return new Promise<HelloAck>((resolve, reject) => {
    let done = false;
    const finish = (result: { ok: true; ack: HelloAck } | { ok: false; failure: HandshakeFailure }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      offClose();
      transport.setHandler(null);
      if (result.ok) {
        resolve(result.ack);
      } else {
        transport.close({ kind: "protocol", message: describeHandshakeFailure(result.failure) });
        reject(new HandshakeError(result.failure));
      }
    };
    const timer = setTimeout(() => finish({ ok: false, failure: { kind: "timeout" } }), opts.timeoutMs ?? HANDSHAKE_TIMEOUT_MS);
    const offClose = transport.onClose((r) => finish({ ok: false, failure: { kind: "closed", detail: r.message } }));
    transport.setHandler((raw) => {
      const ack = HelloAck.safeParse(raw);
      if (ack.success) {
        if (!versions.includes(ack.data.version)) return finish({ ok: false, failure: { kind: "unoffered_version", version: ack.data.version } });
        return finish({ ok: true, ack: ack.data });
      }
      const rej = HelloReject.safeParse(raw);
      if (rej.success) return finish({ ok: false, failure: { kind: "rejected", reason: rej.data.reason } });
      return finish({ ok: false, failure: { kind: "invalid_reply", detail: ack.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`).join("; ") } });
    });
    const hello: Hello = { type: "hello", protocol: PROTOCOL_NAME, versions, peer: { name: opts.peer.name, build: opts.peer.build } };
    try {
      transport.send(hello);
    } catch (e) {
      finish({ ok: false, failure: { kind: "closed", detail: e instanceof Error ? e.message : String(e) } });
    }
  });
}
