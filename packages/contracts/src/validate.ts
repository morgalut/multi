import { z } from "zod";
import type { RpcError } from "./errors.js";
import { Hello, Notification, Request, Response } from "./rpc.js";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: RpcError };

const SessionMessage = z.union([Request, Response, Notification]);

function fail(err: z.ZodError): { ok: false; error: RpcError } {
  const msg = err.issues
    .slice(0, 8)
    .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
    .join("; ");
  return { ok: false, error: { code: "INVALID_MESSAGE", message: msg.slice(0, 4096) } };
}

/** The only message valid before a completed handshake (responder side). Never throws. */
export function parseHandshakeMessage(input: unknown): ParseResult<Hello> {
  const r = Hello.safeParse(input);
  return r.success ? { ok: true, value: r.data } : fail(r.error);
}

/** Messages valid after a completed handshake. hello* is invalid here. Never throws. */
export function parseSessionMessage(input: unknown): ParseResult<Request | Response | Notification> {
  const r = SessionMessage.safeParse(input);
  return r.success ? { ok: true, value: r.data } : fail(r.error);
}

/** Highest version present in both lists (positive safe integers only), else null. */
export function negotiateVersion(offered: readonly number[], supported: readonly number[]): number | null {
  const ok = (v: number) => Number.isSafeInteger(v) && v > 0;
  const s = new Set(supported.filter(ok));
  let best: number | null = null;
  for (const v of offered) if (ok(v) && s.has(v) && (best === null || v > best)) best = v;
  return best;
}
