import { z } from "zod";
import { Uuid, UtcTimestamp } from "./entities.js";
import { Mode } from "./modes.js";
import { ModelBinding, Usage } from "./models.js";
import { ErrorCode } from "./errors.js";
import { PatchPath } from "./patch.js";

export const WORKFLOW_PROTOCOL_VERSION = 6 as const;
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Text = z.string().refine(s => !s.includes("\0") && !/[\uD800-\uDFFF]/u.test(s) && new TextEncoder().encode(s).byteLength <= 16384);
export const WorkflowBudget = z.strictObject({ maxOutputTokens: z.number().int().min(256).max(8192), maxContextBytes: z.number().int().min(1024).max(49152), timeoutMs: z.number().int().min(1000).max(120000), maxEdits: z.number().int().min(1).max(16), maxRounds: z.number().int().min(1).max(3) });
export type WorkflowBudget = z.infer<typeof WorkflowBudget>;
export const WorkflowFile = z.strictObject({ path: PatchPath, hash: Hash, text: Text });
export const WorkflowFeedback = z.strictObject({ commentId: Uuid, path: PatchPath, side: z.enum(["old", "new"]), selectedText: Text, body: z.string().min(1).max(4096), status: z.enum(["open", "addressed", "resolved", "outdated"]) });
export const WorkflowPlanOutput = z.strictObject({ summary: z.string().min(1).max(2048), steps: z.array(z.string().min(1).max(2048)).min(1).max(12) });
export const WorkflowEdit = z.strictObject({ path: PatchPath, beforeHash: Hash, text: Text.nullable() });
export type WorkflowEdit = z.infer<typeof WorkflowEdit>;
export const WorkflowCodeOutput = z.strictObject({ edits: z.array(WorkflowEdit).max(16), done: z.boolean() });
export const WorkflowCodeOutputJsonSchema = /* @__PURE__ */ z.toJSONSchema(WorkflowCodeOutput);
/** Additive (V2) model code output: an existing file may be edited by exact search/replace instead of full text.
 *  Untrusted proposal only; the runtime applies it deterministically (each oldText must match exactly once) and
 *  persists the result as a full-text WorkflowEdit, so WorkflowTask.proposedEdits and approval are unchanged. */
export const WorkflowReplacement = z.strictObject({ oldText: Text.min(1), newText: Text });
export type WorkflowReplacement = z.infer<typeof WorkflowReplacement>;
export const WorkflowReplacementEdit = z.strictObject({ path: PatchPath, beforeHash: Hash, replacements: z.array(WorkflowReplacement).min(1).max(32) });
export type WorkflowReplacementEdit = z.infer<typeof WorkflowReplacementEdit>;
export const WorkflowCodeOutputV2 = z.strictObject({ edits: z.array(z.union([WorkflowEdit, WorkflowReplacementEdit])).max(16), done: z.boolean() });
export type WorkflowCodeOutputV2 = z.infer<typeof WorkflowCodeOutputV2>;
export const WorkflowCodeOutputV2JsonSchema = /* @__PURE__ */ z.toJSONSchema(WorkflowCodeOutputV2);
export const WorkflowPlanRevision = z.strictObject({
  id: Uuid, planId: Uuid, sessionId: Uuid, workspaceId: z.string().min(1).max(256), revision: z.number().int().min(1).max(128),
  baseCommit: z.string().regex(/^[a-f0-9]{40}$/), baseManifestHash: Hash,
  instruction: z.string().min(1).max(4096), summary: z.string().min(1).max(2048), steps: z.array(z.string().min(1).max(2048)).min(1).max(12),
  scope: z.array(PatchPath).min(1).max(8), acceptance: z.array(z.string().min(1).max(1024)).min(1).max(12),
  model: ModelBinding, modelDigest: Hash, budget: WorkflowBudget, contextFiles: z.array(WorkflowFile).min(1).max(8), feedback: z.array(WorkflowFeedback).max(32),
  parentPlanId: Uuid.nullable(), parentRevisionId: Uuid.nullable(), createdAt: UtcTimestamp,
}).refine(p => p.model.fallback === null && new Set(p.scope).size === p.scope.length && new Set(p.contextFiles.map(f => f.path)).size === p.contextFiles.length && p.scope.length === p.contextFiles.length && p.contextFiles.every(f => p.scope.includes(f.path)) && new TextEncoder().encode(JSON.stringify(p)).byteLength <= 48 * 1024);
export type WorkflowPlanRevision = z.infer<typeof WorkflowPlanRevision>;
export const WorkflowPlanView = z.strictObject({ revision: WorkflowPlanRevision, planDigest: Hash, state: z.enum(["proposed", "approved", "superseded"]) });
export type WorkflowPlanView = z.infer<typeof WorkflowPlanView>;
const ApprovalFields = { id: Uuid, sessionId: Uuid, workspaceId: z.string().min(1).max(256), planRevisionId: Uuid, planDigest: Hash, mode: Mode, policyVersion: z.number().int().nonnegative(), modelDigest: Hash, baseManifestHash: Hash, expiresAt: z.number().int().positive() };
export const WorkflowApprovalRequest = z.strictObject(ApprovalFields);
export type WorkflowApprovalRequest = z.infer<typeof WorkflowApprovalRequest>;
export const WorkflowApprovalRecord = z.strictObject({ request: WorkflowApprovalRequest, requestDigest: Hash, approvedAt: UtcTimestamp, consumedAt: UtcTimestamp.nullable() });
export type WorkflowApprovalRecord = z.infer<typeof WorkflowApprovalRecord>;
export const WorkflowEditApprovalRequest = z.strictObject({ ...ApprovalFields, taskId: Uuid, editsDigest: Hash });
export type WorkflowEditApprovalRequest = z.infer<typeof WorkflowEditApprovalRequest>;
export const WorkflowTask = z.strictObject({
  id: Uuid, sessionId: Uuid, planRevisionId: Uuid, planDigest: Hash, approvalId: Uuid, mode: Mode, policyVersion: z.number().int().nonnegative(), model: ModelBinding, modelDigest: Hash,
  patchId: Uuid, patchRevisionId: Uuid.nullable(), state: z.enum(["running", "waiting_approval", "review_pending", "failed", "cancelled", "interrupted"]),
  contextDigest: Hash, startedAt: UtcTimestamp, finishedAt: UtcTimestamp.nullable(), error: z.strictObject({ code: ErrorCode, message: z.string().max(1024) }).nullable(), usage: Usage.nullable(), editCount: z.number().int().min(0).max(16),
  proposedEdits: z.array(WorkflowEdit).max(16), editsDigest: Hash.nullable(),
}).refine(t => new Set(t.proposedEdits.map(e => e.path)).size === t.proposedEdits.length && new TextEncoder().encode(JSON.stringify(t.proposedEdits)).byteLength <= 24 * 1024);
export type WorkflowTask = z.infer<typeof WorkflowTask>;
const Session = { sessionId: Uuid };
export const WorkflowRuntimeMethods = {
  "workflow.model": { params: z.strictObject(Session), result: z.strictObject({ model: ModelBinding, modelDigest: Hash }) },
  "workflow.plan.create": { params: z.strictObject({ ...Session, expectedModelDigest: Hash, instruction: z.string().min(1).max(4096), scope: z.array(PatchPath).min(1).max(8), acceptance: z.array(z.string().min(1).max(1024)).min(1).max(12), budget: WorkflowBudget, parentPlanId: Uuid.nullable(), parentRevisionId: Uuid.nullable() }), result: WorkflowPlanView },
  "workflow.plan.list": { params: z.strictObject({ ...Session, afterId: Uuid.nullable(), limit: z.number().int().min(1).max(16) }), result: z.strictObject({ items: z.array(WorkflowPlanView).max(16), nextCursor: Uuid.nullable() }) },
  "workflow.plan.get": { params: z.strictObject({ ...Session, planRevisionId: Uuid }), result: WorkflowPlanView },
  "workflow.plan.assess": { params: z.strictObject({ ...Session, planRevisionId: Uuid }), result: z.strictObject({ request: WorkflowApprovalRequest, requestDigest: Hash, view: WorkflowPlanView }) },
  "workflow.plan.decide": { params: z.strictObject({ ...Session, request: WorkflowApprovalRequest, shownDigest: Hash, decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ accepted: z.boolean() }) },
  "workflow.task.start": { params: z.strictObject({ ...Session, planRevisionId: Uuid, planDigest: Hash }), result: WorkflowTask },
  "workflow.task.list": { params: z.strictObject({ ...Session, afterId: Uuid.nullable(), limit: z.number().int().min(1).max(16) }), result: z.strictObject({ items: z.array(WorkflowTask).max(16), nextCursor: Uuid.nullable() }) },
  "workflow.task.get": { params: z.strictObject({ ...Session, taskId: Uuid }), result: WorkflowTask },
  "workflow.task.cancel": { params: z.strictObject({ ...Session, taskId: Uuid }), result: WorkflowTask },
  "workflow.task.resume": { params: z.strictObject({ ...Session, taskId: Uuid }), result: WorkflowTask },
  "workflow.task.assess": { params: z.strictObject({ ...Session, taskId: Uuid }), result: z.strictObject({ request: WorkflowEditApprovalRequest, requestDigest: Hash, task: WorkflowTask }) },
  "workflow.task.decide": { params: z.strictObject({ ...Session, request: WorkflowEditApprovalRequest, shownDigest: Hash, decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ accepted: z.boolean(), task: WorkflowTask }) },
} as const;
export type WorkflowRuntimeMethod = keyof typeof WorkflowRuntimeMethods;
