/** v9 scoped context is evidence/data only; labels and search ranks never grant permissions. */
import { z } from "zod";
import { Uuid, UtcTimestamp } from "./entities.js";
import { Mode, ExecutionPolicy } from "./modes.js";
import { ModelBinding } from "./models.js";
import { PatchPath } from "./patch.js";
export const CONTEXT_PROTOCOL_VERSION = 9 as const;
export const CONTEXT_ENGINE_VERSION = "scoped-fts5-ts6.0.3-v1" as const;
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Text = z.string().refine(s => !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s) && new TextEncoder().encode(s).byteLength <= 16384);
export const ContextSnapshot = z.strictObject({ id: Uuid, sessionId: Uuid, workspaceId: z.string().min(1).max(256), mode: Mode, policy: ExecutionPolicy, policyVersion: z.number().int().nonnegative(), model: ModelBinding, modelDigest: Hash, baseCommit: z.string().regex(/^[a-f0-9]{40}$/), baseManifestHash: Hash, scope: z.array(PatchPath).min(1).max(8), files: z.array(z.strictObject({ path: PatchPath, hash: Hash })).min(1).max(8), snapshotDigest: Hash, engineVersion: z.literal(CONTEXT_ENGINE_VERSION), createdAt: UtcTimestamp });
export type ContextSnapshot = z.infer<typeof ContextSnapshot>;
export const ContextEvidence = z.strictObject({ id: Hash, snapshotId: Uuid, snapshotDigest: Hash, engineVersion: z.literal(CONTEXT_ENGINE_VERSION), kind: z.enum(["file", "chunk"]), path: PatchPath, fileHash: Hash, startLine: z.number().int().nonnegative(), endLine: z.number().int().nonnegative(), text: Text, symbols: z.array(z.string().min(1).max(128)).max(64) });
export type ContextEvidence = z.infer<typeof ContextEvidence>;
export const ContextHit = z.strictObject({ evidence: ContextEvidence, reason: z.enum(["symbol", "lexical"]), rank: z.number() });
export type ContextHit = z.infer<typeof ContextHit>;
export const RequiredContext = z.strictObject({ id: z.string().min(1).max(64), kind: z.enum(["instruction", "plan", "feedback", "test"]), text: Text });
export type RequiredContext = z.infer<typeof RequiredContext>;
export const ContextBudget = z.strictObject({ maxContextTokens: z.number().int().min(512).max(65536), reservedOutputTokens: z.number().int().min(0).max(8192), reservedSystemTokens: z.number().int().min(0).max(8192), maxBytes: z.number().int().min(512).max(49152), maxItems: z.number().int().min(1).max(32) });
export type ContextBudget = z.infer<typeof ContextBudget>;
export const ContextDecision = z.strictObject({ evidenceId: Hash, path: PatchPath, startLine: z.number().int().nonnegative(), endLine: z.number().int().nonnegative(), status: z.enum(["included", "omitted"]), reason: z.enum(["required", "symbol", "lexical", "duplicate", "overlap", "budget"]) });
export type ContextDecision = z.infer<typeof ContextDecision>;
export const ContextPack = z.strictObject({ snapshotId: Uuid, snapshotDigest: Hash, packDigest: Hash, decisions: z.array(ContextDecision).max(64), engineVersion: z.literal(CONTEXT_ENGINE_VERSION), payload: z.strictObject({ query: z.string().min(1).max(512), required: z.array(RequiredContext).max(16), evidence: z.array(ContextEvidence).max(32) }), budget: ContextBudget, inputBytes: z.number().int().nonnegative(), estimatedInputTokens: z.number().int().nonnegative(), tokenEstimator: z.literal("utf8-bytes-upper-bound-v1"), omittedItems: z.number().int().nonnegative() }).refine(p => new TextEncoder().encode(JSON.stringify(p)).byteLength <= 56 * 1024);
export type ContextPack = z.infer<typeof ContextPack>;
const Session = { sessionId: Uuid }, Snapshot = { ...Session, snapshotId: Uuid, snapshotDigest: Hash };
export const ContextRuntimeMethods = {
  "context.model": { params: z.strictObject(Session), result: z.strictObject({ model: ModelBinding, modelDigest: Hash, contextTokens: z.number().int().positive().nullable() }) },
  "context.prepare": { params: z.strictObject({ ...Session, expectedModelDigest: Hash, scope: z.array(PatchPath).min(1).max(8) }), result: ContextSnapshot },
  "context.get": { params: z.strictObject({ ...Session, snapshotId: Uuid }), result: ContextSnapshot },
  "context.search": { params: z.strictObject({ ...Snapshot, query: z.string().min(1).max(512), limit: z.number().int().min(1).max(16) }), result: z.strictObject({ items: z.array(ContextHit).max(16), queryDigest: Hash }) },
  "context.pack": { params: z.strictObject({ ...Snapshot, query: z.string().min(1).max(512), required: z.array(RequiredContext).max(16), requiredPaths: z.array(PatchPath).max(8), budget: ContextBudget }), result: ContextPack },
  "context.clearCache": { params: z.strictObject(Session), result: z.strictObject({ invalidatedReads: z.number().int().nonnegative() }) },
} as const;
export type ContextRuntimeMethod = keyof typeof ContextRuntimeMethods;
/** Actual complete-message preflight, distinct from a local retrieval preview. */
export const ContextDispatch = z.strictObject({
  kind: z.literal("context.dispatch_prepared"), inferenceId: Uuid, purpose: z.enum(["workflow.plan", "workflow.code", "orchestrator.worker", "orchestrator.judge", "reviewer"]), referenceId: z.string().min(1).max(128), model: ModelBinding, modelDigest: Hash,
  packetDigest: Hash, messagesDigest: Hash, inputBytes: z.number().int().nonnegative(), maxInputBytes: z.number().int().positive(), outputTokens: z.number().int().positive(), modelContextTokens: z.number().int().positive().nullable(), status: z.enum(["ready", "blocked"]),
  components: z.array(z.string().min(1).max(64)).max(32), files: z.array(z.strictObject({ path: PatchPath, fileHash: Hash, contentHash: Hash, startLine: z.number().int().nonnegative(), endLine: z.number().int().nonnegative() })).max(16),
});
export type ContextDispatch = z.infer<typeof ContextDispatch>;
