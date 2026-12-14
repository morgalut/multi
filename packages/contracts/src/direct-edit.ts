/** v14 adds deterministic, user-authored direct editing; the v6 workflow map stays frozen. */
import { z } from "zod";
import { Uuid } from "./entities.js";
import { WorkflowBudget, WorkflowPlanView, WorkflowRuntimeMethods, WorkflowTask } from "./workflow.js";
export const DIRECT_EDIT_PROTOCOL_VERSION = 14 as const;
const PrepareParams = WorkflowRuntimeMethods["workflow.plan.create"].params
  .omit({ parentPlanId: true, parentRevisionId: true })
  .extend({ budget: WorkflowBudget.extend({ maxRounds: z.literal(1) }) });
/** The direct request's existing plan and task; the original stays unapplied until the exact diff is approved. */
export const DirectEditRecord = z.strictObject({ plan: WorkflowPlanView, task: WorkflowTask });
export type DirectEditRecord = z.infer<typeof DirectEditRecord>;
export const DirectEditRuntimeMethods = {
  /** Prepares a single-round plan from the user's own request: no model call, approval, scratch or original write. */
  "workflow.edit.prepare": { params: PrepareParams, result: WorkflowPlanView },
  /**
   * The user's explicit request authorizes bounded private generation and scratch staging only. requestId is a caller
   * idempotency key, never a plan/task id. Verification is fixed to "required" (>= 1 captured test).
   */
  "workflow.edit.request": { params: PrepareParams.extend({ requestId: Uuid, verification: z.literal("required") }), result: DirectEditRecord },
  /** Read-only reconciliation after a lost response; null means nothing was recorded for that id (no retry is implied). */
  "workflow.edit.get": { params: z.strictObject({ sessionId: Uuid, requestId: Uuid }), result: DirectEditRecord.nullable() },
} as const;
export type DirectEditRuntimeMethod = keyof typeof DirectEditRuntimeMethods;
