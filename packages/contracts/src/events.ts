import { ProjectContextDispatch } from "./project-context.js";
import { HarnessKind, HarnessReason } from "./harness.js";
import { ContextDecision, ContextBudget, ContextDispatch } from "./context.js";
import { z } from "zod";
import { ExecutionPolicy, Mode } from "./modes.js";
import { Session, Uuid, UtcTimestamp } from "./entities.js";
import { ErrorCode } from "./errors.js";
import { FinishReason, ModelBinding, Usage } from "./models.js";
import { McpNamespacedToolId, McpServerStatus, McpToolCallOutcome, McpToolCallRequest } from "./mcp.js";

const Text = z.string().max(16 * 1024);

/** Event payloads by kind. Append-only; a payload shape change needs a new kind. */
export const EventPayload = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("harness.compatibility_checked"), harness: HarnessKind, productionEnabled: z.literal(false), reasons: z.array(HarnessReason).min(1).max(6), referenceProtocol: z.string().min(1).max(128) }),
  ContextDispatch,
  ProjectContextDispatch,
  z.strictObject({kind:z.literal("context.chat_refused"),code:ErrorCode}),
  z.strictObject({ kind: z.literal("context.prepared"), snapshotId: Uuid, snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/), model: ModelBinding, paths: z.array(z.string().max(240)).min(1).max(8), reusedSnapshot: z.boolean(), coalescedReads: z.number().int().nonnegative(), cacheHits: z.number().int().nonnegative(), sourceLoads: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("context.cache_cleared"), invalidatedReads: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("context.packed"), snapshotId: Uuid, packDigest: z.string().regex(/^[a-f0-9]{64}$/), model: ModelBinding, inputBytes: z.number().int().nonnegative(), estimatedInputTokens: z.number().int().nonnegative(), budget: ContextBudget, requiredIds: z.array(z.string().max(64)).max(16), decisions: z.array(ContextDecision).max(64) }),
  z.strictObject({ kind: z.literal("context.refused"), operation: z.enum(["context.prepare", "context.get", "context.search", "context.pack"]), code: ErrorCode }),
  z.strictObject({ kind: z.literal("context.indexed"), snapshotId: Uuid, snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/), fileCount: z.number().int().min(1).max(8), evidenceCount: z.number().int().min(1).max(256) }),
  z.strictObject({ kind: z.literal("context.queried"), snapshotId: Uuid, queryDigest: z.string().regex(/^[a-f0-9]{64}$/), packDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(), itemCount: z.number().int().min(0).max(32) }),
  z.strictObject({ kind: z.literal("orchestrator.changed"), runId: Uuid, taskId: z.string().max(32).nullable(), change: z.string().max(64) }),
  z.strictObject({ kind: z.literal("orchestrator.model_result"), runId: Uuid, taskId: z.string().max(64), inferenceId: Uuid, phase: z.enum(["worker", "judge"]), model: ModelBinding, usage: Usage, finishReason: FinishReason }),
  z.strictObject({ kind: z.literal("reviewer.changed"), reviewId: Uuid, findingId: Uuid.nullable(), change: z.enum(["running", "completed", "cancelled", "failed", "interrupted", "handoff"]) }),
  z.strictObject({ kind: z.literal("reviewer.disposition"), reviewId: Uuid, findingId: Uuid, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), previousLifecycle: z.string().max(32), lifecycle: z.string().max(32), verification: z.string().max(32), reason: z.string().min(1).max(4096), resolutionReviewId: Uuid.nullable() }),
  z.strictObject({ kind: z.literal("reviewer.model_result"), runId: Uuid, reviewId: Uuid, model: ModelBinding, usage: Usage, finishReason: FinishReason }),
  z.strictObject({ kind: z.literal("reviewer.correction_linked"), reviewId: Uuid, findingId: Uuid, planRevisionId: Uuid, planDigest: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ kind: z.literal("session.created"), session: Session }),
  z.strictObject({ kind: z.literal("session.mode_changed"), from: Mode, to: Mode, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("session.policy_changed"), from: ExecutionPolicy, to: ExecutionPolicy, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("chat.user_message"), runId: Uuid, text: Text }),
  z.strictObject({ kind: z.literal("model.stream_started"), runId: Uuid, providerId: z.string().max(128), modelId: z.string().max(128), mode: Mode, policyVersion: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("model.text_delta"), runId: Uuid, index: z.number().int().nonnegative(), text: Text }),
  z.strictObject({ kind: z.literal("model.stream_finished"), runId: Uuid, outputChars: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("model.stream_cancelled"), runId: Uuid }),
  z.strictObject({ kind: z.literal("model.stream_failed"), runId: Uuid, code: ErrorCode, message: Text }),
  // ---- Stage 03 (model gateway) kinds; additive ----
  z.strictObject({ kind: z.literal("session.model_changed"), from: ModelBinding.nullable(), to: ModelBinding }),
  /** Which binding a run actually used; `usedFallback` is true only for an explicitly configured fallback. */
  z.strictObject({ kind: z.literal("model.run_bound"), runId: Uuid, binding: ModelBinding, usedFallback: z.boolean(), fallbackReason: ErrorCode.nullable() }),
  /** Recorded only: a direct provider never executes tools (DESIGN §5). `valid` = arguments parsed as a JSON object. */
  z.strictObject({ kind: z.literal("model.tool_request"), runId: Uuid, toolCallId: z.string().max(256), name: z.string().max(256), argumentsJson: Text, valid: z.boolean(), error: z.string().max(1024).nullable() }),
  z.strictObject({ kind: z.literal("model.usage"), runId: Uuid, usage: Usage }),
  z.strictObject({ kind: z.literal("model.finish_reason"), runId: Uuid, reason: FinishReason }),
  /** A bounded retry of a safe failure that happened before any output was produced. */
  z.strictObject({ kind: z.literal("model.retry"), runId: Uuid, attempt: z.number().int().positive().max(10), delayMs: z.number().int().nonnegative().max(120_000), code: ErrorCode }),
  // ---- Stage 04 (MCP host) kinds; additive. Server-provided text is untrusted, bounded and redacted. ----
  z.strictObject({ kind: z.literal("mcp.server_status"), serverId: Uuid, status: McpServerStatus }),
  /** Any schemaChanged/removed tool loses its classification and every outstanding approval. */
  z.strictObject({ kind: z.literal("mcp.tools_changed"), serverId: Uuid, added: z.array(McpNamespacedToolId).max(200), removed: z.array(McpNamespacedToolId).max(200), schemaChanged: z.array(McpNamespacedToolId).max(200) }),
  z.strictObject({ kind: z.literal("mcp.tool_call_pending"), runId: Uuid, toolCallId: z.string().max(256), request: McpToolCallRequest, requestDigest: z.string().regex(/^[0-9a-f]{64}$/), argumentsJson: Text }),
  z.strictObject({ kind: z.literal("mcp.tool_call_decided"), runId: Uuid, toolCallId: z.string().max(256), decision: z.enum(["approved", "denied", "auto_read_only", "policy_denied", "expired"]), reason: z.string().max(1024).nullable() }),
  z.strictObject({ kind: z.literal("mcp.tool_call_result"), runId: Uuid, toolCallId: z.string().max(256), namespacedToolId: McpNamespacedToolId, outcome: McpToolCallOutcome, contentText: Text, cached: z.boolean(), durationMs: z.number().int().nonnegative() }),
  z.strictObject({ kind: z.literal("mcp.server_request_denied"), serverId: Uuid, method: z.string().max(256) }),
  z.strictObject({ kind: z.literal("mcp.oauth_required"), serverId: Uuid, authorizationUrl: z.string().max(4096) }),
  z.strictObject({ kind: z.literal("patch.review_changed"), revisionId: Uuid, patchDigest: z.string().regex(/^[a-f0-9]{64}$/), change: z.enum(["captured","state","comment_added","comment_resolved","applied","reconciled"]), commentId: Uuid.nullable() }),
  z.strictObject({ kind: z.literal("workflow.changed"), planRevisionId: Uuid, taskId: Uuid.nullable(), state: z.enum(["proposed","approved","superseded","running","waiting_approval","review_pending","failed","cancelled","interrupted"]), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ kind: z.literal("workflow.model_result"), runId: Uuid, planRevisionId: Uuid.nullable(), taskId: Uuid.nullable(), phase: z.enum(["plan","code"]), model: ModelBinding, usage: Usage, finishReason: FinishReason }),
  z.strictObject({ kind: z.literal("workflow.decision"), planRevisionId: Uuid, taskId: Uuid.nullable(), phase: z.enum(["plan","edits"]), requestDigest: z.string().regex(/^[a-f0-9]{64}$/), editsDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(), decision: z.enum(["approve","deny"]), policyVersion: z.number().int().nonnegative() }),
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
