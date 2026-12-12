/** Private broker v2 additions. Typed exact-purpose authorization; never a model tool or public enable flag. */
import { z } from "zod";
import { Uuid } from "./entities.js";
import { McpApprovalReceipt, McpLaunchRequest } from "./mcp.js";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const absolute = z.string().min(1).max(4096).refine(p => p.startsWith("/") && !p.includes("\0") && !p.split("/").some(c => c === "." || c === ".."));
export const HarnessNativeLaunchRequest = z.strictObject({
  agentId: z.string().min(1).max(128), taskId: Uuid, modelId: z.string().min(1).max(256), providerId: z.string().min(1).max(128),
  harnessVersion: z.literal("0.175.0"), schemaDigest: digest, baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), snapshotDigest: digest,
  contextDigest: digest, executableDigest: digest, profileVersion: z.literal(1), timeoutMs: z.number().int().min(1).max(60000), maxOutputBytes: z.number().int().min(1).max(1048576), launch: McpLaunchRequest,
});
export const HarnessRelayLaunchRequest = z.strictObject({ harness: HarnessNativeLaunchRequest, relaySocketPath: absolute, syntheticTokenDigest: digest, turnInputDigest: digest, addressSpaceBytes: z.union([z.literal(536870912), z.literal(1073741824)]) });
export type HarnessRelayLaunchRequest = z.infer<typeof HarnessRelayLaunchRequest>;
const context = z.strictObject({ contextId: Uuid, bundleDigest: digest, baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/), snapshotDigest: digest, input: z.string().max(49152), contextBytes: z.number().int().min(1).max(49152), aggregateLimits: z.boolean() });
const boundRequest = { contextId: Uuid, request: HarnessRelayLaunchRequest };
const channel = z.strictObject({ channelId: Uuid });
const hex = z.string().max(32768).regex(/^(?:[a-f0-9]{2})*$/);
export const HarnessFailureKind = z.enum(["ADDRESS_LIMIT", "THREAD_LIMIT", "CONFIG_INVALID", "EXECUTION_FAILED", "TIMEOUT", "OUTPUT_LIMIT", "UNKNOWN"]);
export const HarnessNativeMethods = {
  "harness.context.prepare": { params: z.strictObject({ scope: z.array(z.strictObject({ path: z.string().min(1).max(240), sha256: digest })).min(1).max(8) }), result: context },
  "harness.context.close": { params: z.strictObject({ contextId: Uuid }), result: z.strictObject({ closed: z.literal(true) }) },
  "harness.launch.assess": { params: z.strictObject(boundRequest), result: z.strictObject({ requestDigest: digest }) },
  "harness.launch.decide": { params: z.strictObject({ ...boundRequest, shownDigest: digest, decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ receipt: McpApprovalReceipt.nullable() }) },
  "harness.launch.start": { params: z.strictObject({ ...boundRequest, token: digest, relayToken: z.string().regex(/^[a-f0-9]{64}$/) }), result: channel },
  "harness.stdio.write": { params: z.strictObject({ channelId: Uuid, hex }), result: z.strictObject({ written: z.literal(true) }) },
  "harness.stdio.poll": { params: channel, result: z.strictObject({ hex, done: z.boolean(), code: z.number().int().nullable(), stderrTail: z.literal(""), failureKind: HarnessFailureKind.nullable().optional() }) },
  "harness.stdio.close": { params: channel, result: z.strictObject({ closed: z.literal(true) }) },
} as const;
export type HarnessNativeMethod = keyof typeof HarnessNativeMethods;
export type HarnessNativeParams<M extends HarnessNativeMethod> = z.infer<(typeof HarnessNativeMethods)[M]["params"]>;
export type HarnessNativeResult<M extends HarnessNativeMethod> = z.infer<(typeof HarnessNativeMethods)[M]["result"]>;
