import { z } from "zod";
import { ExecutionPolicy, Mode } from "./modes.js";
import { Session, Uuid, UtcTimestamp } from "./entities.js";
import { ErrorCode } from "./errors.js";

const Text = z.string().max(16 * 1024);

/** Event payloads by kind. Append-only; a payload shape change needs a new kind. */
export const EventPayload = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session.created"), session: Session }),
  z.strictObject({ kind: z.literal("session.mode_changed"), from: Mode, to: Mode, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("session.policy_changed"), from: ExecutionPolicy, to: ExecutionPolicy, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("chat.user_message"), runId: Uuid, text: Text }),
  z.strictObject({ kind: z.literal("model.stream_started"), runId: Uuid, providerId: z.string().max(128), modelId: z.string().max(128), mode: Mode, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("model.text_delta"), runId: Uuid, index: z.number().int().nonnegative(), text: Text }),
  z.strictObject({ kind: z.literal("model.stream_finished"), runId: Uuid, outputChars: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("model.stream_cancelled"), runId: Uuid }),
  z.strictObject({ kind: z.literal("model.stream_failed"), runId: Uuid, code: ErrorCode, message: Text }),
  z.strictObject({ kind: z.literal("log"), level: z.enum(["debug", "info", "warn", "error"]), message: Text }),
]);
export type EventPayload = z.infer<typeof EventPayload>;
export type EventKind = EventPayload["kind"];

export const Event = z.strictObject({
  id: Uuid,
  sessionId: Uuid,
  /** Durable per-session sequence, starting at 1, gap-free. */
  seq: z.number().int().positive(),
  traceId: Uuid,
  parentEventId: Uuid.optional(),
  timestamp: UtcTimestamp,
  payload: EventPayload,
});
export type Event = z.infer<typeof Event>;
