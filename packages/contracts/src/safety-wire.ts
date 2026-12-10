import { z } from "zod";
import { ActionRequestV2, ApprovalReceiptV2 } from "./safety.js";
import { Uuid } from "./entities.js";

export const SafetyIdentity = z.strictObject({ target: z.string().max(128), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
export type SafetyIdentity = z.infer<typeof SafetyIdentity>;
export const NativeSafetyConfig = z.strictObject({
  workspaceRoot: z.string().min(1).max(4096), scratchParent: z.string().min(1).max(4096),
  corePath: z.string().min(1).max(4096), shimPath: z.string().min(1).max(4096),
  coreDigest: z.string().regex(/^[0-9a-f]{64}$/), shimDigest: z.string().regex(/^[0-9a-f]{64}$/),
  workspaceTrusted: z.literal(true),
});
export type NativeSafetyConfig = z.infer<typeof NativeSafetyConfig>;
export const SafetyHelloAck = z.strictObject({ type: z.literal("hello_ack"), protocol: z.literal("agentstudio.rpc"), version: z.literal(2), identity: SafetyIdentity });
export const SafetyPrepared = z.strictObject({
  snapshotDigest: z.string().regex(/^[0-9a-f]{64}$/),
  workspaceId: z.string().min(1).max(256),
  baseCommit: z.string().regex(/^[0-9a-f]{40,64}$/),
  strictExecution: z.boolean(),
  reason: z.string().max(2048),
  identity: SafetyIdentity,
});
export const SafetyRunState = z.strictObject({
  state: z.enum(["idle", "running", "finished", "failed"]),
  stdout: z.string().max(24 * 1024),
  stderr: z.string().max(24 * 1024),
  exitCode: z.number().int().nullable(),
  cancelled: z.boolean(),
  timedOut: z.boolean(),
  outputExceeded: z.boolean(),
  error: z.string().max(2048).nullable(),
});
export type SafetyRunState = z.infer<typeof SafetyRunState>;
/** Additive v2 methods. v1 envelopes and method schemas remain frozen. */
export const SafetyRuntimeMethods = {
  "safety.prepare": { params: z.strictObject({ sessionId: Uuid }), result: SafetyPrepared },
  "safety.assess": { params: z.strictObject({ sessionId: Uuid, request: ActionRequestV2 }), result: z.strictObject({ requestDigest: z.string().regex(/^[0-9a-f]{64}$/), requiresApproval: z.literal(true) }) },
  "safety.decide": { params: z.strictObject({ sessionId: Uuid, request: ActionRequestV2, shownDigest: z.string().regex(/^[0-9a-f]{64}$/), decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ receipt: ApprovalReceiptV2.nullable() }) },
  "safety.start": { params: z.strictObject({ sessionId: Uuid, request: ActionRequestV2, token: z.string().regex(/^[0-9a-f]{64}$/) }), result: z.strictObject({ state: z.literal("running") }) },
  "safety.poll": { params: z.strictObject({ sessionId: Uuid }), result: SafetyRunState },
  "safety.cancel": { params: z.strictObject({ sessionId: Uuid }), result: z.strictObject({ cancelled: z.boolean() }) },
} as const;
export type SafetyRuntimeMethod = keyof typeof SafetyRuntimeMethods;
export type SafetyParams<M extends SafetyRuntimeMethod> = z.infer<(typeof SafetyRuntimeMethods)[M]["params"]>;
export type SafetyResult<M extends SafetyRuntimeMethod> = z.infer<(typeof SafetyRuntimeMethods)[M]["result"]>;
