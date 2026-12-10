import { z } from "zod";
import { ExecutionPolicy, Mode } from "./modes.js";
import { Session, Uuid } from "./entities.js";
import { Event } from "./events.js";
import { RpcError } from "./errors.js";
import { PROTOCOL_NAME } from "./protocol.js";

const RequestId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const MethodName = z.string().regex(/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$/).max(64);

// ---- Handshake (ADR 0003) ----
export const Hello = z.strictObject({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_NAME),
  versions: z.array(z.number().int().positive()).min(1).max(16),
  peer: z.strictObject({ name: z.string().max(64), build: z.string().max(128) }),
});
export const HelloAck = z.strictObject({
  type: z.literal("hello_ack"),
  protocol: z.literal(PROTOCOL_NAME),
  version: z.number().int().positive(),
  peer: z.strictObject({ name: z.string().max(64), build: z.string().max(128) }),
});
export const HelloReject = z.strictObject({
  type: z.literal("hello_reject"),
  protocol: z.literal(PROTOCOL_NAME),
  reason: z.string().max(1024),
});

// ---- Post-handshake messages ----
export const Request = z.strictObject({ type: z.literal("request"), id: RequestId, method: MethodName, params: z.unknown() });
export const Response = z.union([
  z.strictObject({ type: z.literal("response"), id: RequestId, result: z.unknown() }),
  z.strictObject({ type: z.literal("response"), id: RequestId, error: RpcError }),
]);
/** Notifications never carry an id and never receive a response. */
export const Notification = z.strictObject({ type: z.literal("notification"), method: MethodName, params: z.unknown() });

export const Message = z.union([Hello, HelloAck, HelloReject, Request, Response, Notification]);
export type Message = z.infer<typeof Message>;
export type Hello = z.infer<typeof Hello>;
export type HelloAck = z.infer<typeof HelloAck>;
export type HelloReject = z.infer<typeof HelloReject>;
export type Request = z.infer<typeof Request>;
export type Response = z.infer<typeof Response>;
export type Notification = z.infer<typeof Notification>;

// ---- Extension <-> runtime worker methods (v1) ----
export const RuntimeMethods = {
  "session.create": { params: z.strictObject({ workspaceId: z.string().min(1).max(256), mode: Mode, policy: ExecutionPolicy }), result: Session },
  "session.get": { params: z.strictObject({ sessionId: Uuid }), result: Session },
  "session.list": { params: z.strictObject({ workspaceId: z.string().min(1).max(256) }), result: z.array(Session).max(1000) },
  "session.setMode": { params: z.strictObject({ sessionId: Uuid, mode: Mode, expectedPolicyVersion: z.number().int().nonnegative() }), result: Session },
  "session.setPolicy": { params: z.strictObject({ sessionId: Uuid, policy: ExecutionPolicy, expectedPolicyVersion: z.number().int().nonnegative() }), result: Session },
  /** Starts a fake-model streaming run; deltas arrive as event.appended notifications. */
  "chat.send": { params: z.strictObject({ sessionId: Uuid, text: z.string().min(1).max(16 * 1024) }), result: z.strictObject({ runId: Uuid }) },
  "chat.cancel": { params: z.strictObject({ sessionId: Uuid, runId: Uuid }), result: z.strictObject({ cancelled: z.boolean() }) },
  /** Replay committed events with seq > afterSeq (reconnect without duplicates). */
  "events.replay": { params: z.strictObject({ sessionId: Uuid, afterSeq: z.number().int().nonnegative(), limit: z.number().int().positive().max(1000) }), result: z.array(Event) },
} as const;
export type RuntimeMethod = keyof typeof RuntimeMethods;
export type RuntimeParams<M extends RuntimeMethod> = z.infer<(typeof RuntimeMethods)[M]["params"]>;
export type RuntimeResult<M extends RuntimeMethod> = z.infer<(typeof RuntimeMethods)[M]["result"]>;

export const RuntimeNotifications = {
  /** Published only after the event's transaction commits. */
  "event.appended": z.strictObject({ event: Event }),
} as const;
