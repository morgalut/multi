/** v10 external harness assessment. Protocol output is data, never proof of native containment. */
import { z } from "zod";
import { Uuid } from "./entities.js";
import { Mode, ExecutionPolicy } from "./modes.js";
import { BillingClass } from "./models.js";
export const HARNESS_PROTOCOL_VERSION = 10 as const;
export const HarnessKind = z.enum(["codex_app_server", "acp", "claude_code"]);
export type HarnessKind = z.infer<typeof HarnessKind>;
export const HarnessReason = z.enum(["HOST_LAUNCH_NOT_IMPLEMENTED", "SCOPED_READS_UNVERIFIED", "TOOL_MEDIATION_UNVERIFIED", "EGRESS_MEDIATION_UNVERIFIED", "CREDENTIAL_ISOLATION_UNVERIFIED", "SUBSCRIPTION_NOT_AUTHORIZED"]);
export type HarnessReason = z.infer<typeof HarnessReason>;
export const HarnessCompatibility = z.strictObject({ kind: HarnessKind, productionEnabled: z.literal(false), referenceProtocol: z.string().min(1).max(128), auth: z.enum(["documented_chatgpt_browser", "agent_defined_unverified", "not_offered"]), reasons: z.array(HarnessReason).min(1).max(6), detail: z.string().min(1).max(2048) });
export type HarnessCompatibility = z.infer<typeof HarnessCompatibility>;
export const HarnessRuntimeMethods = {
  "harness.list": { params: z.strictObject({ sessionId: Uuid }), result: z.strictObject({ items: z.array(HarnessCompatibility).length(3) }) },
  "harness.inspect": { params: z.strictObject({ sessionId: Uuid, kind: HarnessKind }), result: HarnessCompatibility },
} as const;
export type HarnessRuntimeMethod = keyof typeof HarnessRuntimeMethods;

export const HarnessTurnBinding = z.strictObject({ sessionId: Uuid, workspaceId: z.string().min(1).max(256), mode: Mode, policy: ExecutionPolicy, policyVersion: z.number().int().nonnegative(), modelId: z.string().min(1).max(128), modelDigest: z.string().regex(/^[a-f0-9]{64}$/), scopeDigest: z.string().regex(/^[a-f0-9]{64}$/), contextDigest: z.string().regex(/^[a-f0-9]{64}$/), usageBaseline: z.strictObject({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).nullable().default(null), scratchRoot: z.string().min(1).max(4096).refine(s => s.startsWith("/") && !s.includes("\0") && !s.split("/").some(p => p === ".." || p === ".")), threadId: z.string().min(1).max(128), turnId: z.string().min(1).max(128), billing: BillingClass });
export type HarnessTurnBinding = z.infer<typeof HarnessTurnBinding>;
export const CodexReadOnlyThreadResponse = z.object({ thread: z.object({ id: z.string() }), model: z.string(), cwd: z.string(), approvalPolicy: z.literal("on-request"), approvalsReviewer: z.literal("user"), sandbox: z.object({ type: z.literal("readOnly"), networkAccess: z.literal(false) }).strict(), instructionSources: z.array(z.unknown()).max(0).default([]), modelProvider: z.string().max(128).optional(), disabledPluginIds: z.array(z.string()).max(0).optional(), reasoningEffort: z.string().nullable().optional(), serviceTier: z.string().nullable().optional(), runtimeWorkspaceRoots: z.array(z.string()).max(0).optional(), activePermissionProfile: z.null().optional(), multiAgentMode: z.literal("explicitRequestOnly").optional() }).strict();
