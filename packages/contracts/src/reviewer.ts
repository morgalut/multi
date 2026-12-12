import { z } from "zod";
import { Uuid, UtcTimestamp } from "./entities.js";
import { ModelBinding, Usage } from "./models.js";
import { ErrorCode } from "./errors.js";
import { PatchPath } from "./patch.js";
import { WorkflowPlanView } from "./workflow.js";

export const REVIEWER_PROTOCOL_VERSION = 7 as const;
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Text = z.string().refine(s => !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s) && new TextEncoder().encode(s).byteLength <= 16384);
export const ReviewSide = z.enum(["base", "old", "new"]);
export const ReviewerFile = z.strictObject({ path: PatchPath, side: ReviewSide, hash: Hash, text: Text, contentHash: Hash.optional(), startLineOffset: z.number().int().nonnegative().optional() });
export type ReviewerFile = z.infer<typeof ReviewerFile>;
export const ReviewerScope = z.strictObject({ kind: z.enum(["files", "selection", "patch"]), paths: z.array(PatchPath).min(1).max(8), patchRevisionId: Uuid.nullable(), selection: z.strictObject({ path: PatchPath, startLine: z.number().int().nonnegative(), endLine: z.number().int().nonnegative() }).nullable() }).refine(s => new Set(s.paths).size === s.paths.length && (s.kind === "patch" ? s.patchRevisionId !== null && s.selection === null : s.patchRevisionId === null && (s.kind === "selection" ? s.selection !== null && s.paths.length === 1 && s.paths[0] === s.selection.path && s.selection.endLine >= s.selection.startLine : s.selection === null)));
export type ReviewerScope = z.infer<typeof ReviewerScope>;
export const ReviewerBudget = z.strictObject({ maxContextBytes: z.number().int().min(1024).max(49152), maxOutputTokens: z.number().int().min(256).max(8192), timeoutMs: z.number().int().min(1000).max(120000) });
export const ReviewerRecord = z.strictObject({ id: Uuid, sessionId: Uuid, workspaceId: z.string().min(1).max(256), baseCommit: z.string().regex(/^[a-f0-9]{40}$/), baseManifestHash: Hash, scope: ReviewerScope, files: z.array(ReviewerFile).min(1).max(16), snapshotDigest: Hash, model: ModelBinding, modelDigest: Hash, includeModel: z.boolean(), budget: ReviewerBudget, parentReviewId: Uuid.nullable(), state: z.enum(["running", "completed", "cancelled", "failed", "interrupted"]), createdAt: UtcTimestamp, finishedAt: UtcTimestamp.nullable(), usage: Usage.nullable(), error: z.strictObject({ code: ErrorCode, message: z.string().max(1024) }).nullable() }).refine(r => r.model.fallback === null && new TextEncoder().encode(JSON.stringify(r)).byteLength <= 48 * 1024 && new Set(r.files.map(f => `${f.side}:${f.path}`)).size === r.files.length && r.files.every(f => r.scope.paths.includes(f.path)));
export type ReviewerRecord = z.infer<typeof ReviewerRecord>;
export const FindingCitation = z.strictObject({ path: PatchPath, side: ReviewSide, startLine: z.number().int().nonnegative(), endLine: z.number().int().nonnegative(), fileHash: Hash, excerpt: Text }).refine(c => c.endLine >= c.startLine);
export const FindingCandidate = z.strictObject({ ruleId: z.string().min(1).max(128), symbol: z.string().max(256), category: z.enum(["token_expiration", "lost_update", "repeated_embedding", "duplicated_validation", "other"]), title: z.string().min(1).max(512), severity: z.enum(["P0", "P1", "P2", "P3"]), confidence: z.enum(["low", "medium", "high"]), citation: FindingCitation, trigger: z.string().min(1).max(2048), impact: z.string().min(1).max(2048), rootCause: z.string().min(1).max(2048), reproduction: z.string().min(1).max(4096), correction: z.string().min(1).max(4096), acceptance: z.array(z.string().min(1).max(1024)).min(1).max(8), source: z.enum(["deterministic", "model"]), verification: z.enum(["unverified", "supported", "reproduced", "disputed", "false_positive"]), introduced: z.enum(["pre_existing", "introduced", "unknown"]) });
export type FindingCandidate = z.infer<typeof FindingCandidate>;
export const ReviewerFinding = z.strictObject({ ...FindingCandidate.shape, id: Uuid, reviewId: Uuid, sessionId: Uuid, workspaceId: z.string().min(1).max(256), snapshotDigest: Hash, fingerprint: Hash, lifecycle: z.enum(["open", "accepted", "rejected", "fixing", "resolved", "reopened"]), evidenceState: z.enum(["current", "stale", "not_observed"]), dispositionReason: z.string().max(4096).nullable(), supersedes: Uuid.nullable(), correctionPlanId: Uuid.nullable(), resolutionReviewId: Uuid.nullable() });
export type ReviewerFinding = z.infer<typeof ReviewerFinding>;
export const ReviewerModelOutput = z.strictObject({ findings: z.array(FindingCandidate).max(16) });
/** Provider guidance only; authoritative validation still uses the runtime schemas and scoped bytes. */
export const ReviewerModelOutputJsonSchema = /* @__PURE__ */ z.toJSONSchema(ReviewerModelOutput);
export const ReviewerMemoryPolicy = z.strictObject({ automaticPromotion: z.literal(false), promotionSupported: z.literal(false), eligibleVerification: z.tuple([z.literal("reproduced")]), reason: z.string().min(1).max(1024) });
const Session = { sessionId: Uuid };
const Page = { afterId: Uuid.nullable(), limit: z.number().int().min(1).max(16) };
export const ReviewerRuntimeMethods = {
  "reviewer.model": { params: z.strictObject(Session), result: z.strictObject({ model: ModelBinding, modelDigest: Hash }) },
  "reviewer.start": { params: z.strictObject({ ...Session, expectedModelDigest: Hash, scope: ReviewerScope, includeModel: z.boolean(), budget: ReviewerBudget, parentReviewId: Uuid.nullable() }), result: ReviewerRecord },
  "reviewer.get": { params: z.strictObject({ ...Session, reviewId: Uuid }), result: ReviewerRecord },
  "reviewer.list": { params: z.strictObject({ ...Session, ...Page }), result: z.strictObject({ items: z.array(ReviewerRecord).max(16), nextCursor: Uuid.nullable() }) },
  "reviewer.findings": { params: z.strictObject({ ...Session, reviewId: Uuid, ...Page }), result: z.strictObject({ items: z.array(ReviewerFinding).max(16), nextCursor: Uuid.nullable() }) },
  "reviewer.finding.get": { params: z.strictObject({ ...Session, findingId: Uuid }), result: ReviewerFinding },
  "reviewer.cancel": { params: z.strictObject({ ...Session, reviewId: Uuid }), result: ReviewerRecord },
  "reviewer.disposition": { params: z.strictObject({ ...Session, findingId: Uuid, expectedFingerprint: Hash, disposition: z.enum(["accepted", "rejected", "disputed", "resolved"]), reason: z.string().min(1).max(4096), resolutionReviewId: Uuid.nullable() }), result: ReviewerFinding },
  "reviewer.handoff": { params: z.strictObject({ ...Session, findingId: Uuid, expectedFingerprint: Hash, expectedModelDigest: Hash }), result: WorkflowPlanView },
  "reviewer.memoryPolicy": { params: z.strictObject(Session), result: ReviewerMemoryPolicy },
} as const;
export type ReviewerRuntimeMethod = keyof typeof ReviewerRuntimeMethods;
