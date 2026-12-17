import {projectRecovery} from '../project-recovery.js';
/**
 * Typed messages between the sidebar webview and the extension host. Shared by both bundles.
 * The webview is untrusted UI: every inbound webview message is validated here before it reaches a
 * command, and the webview can only request the same operations the commands expose.
 */
import { z } from "zod";
import { SafetyRunState, BillingClass, DataPolicy, ExecutionPolicy, FinishReason, Mode, ProviderKind, SessionStatus, Usage } from "@agent-studio/contracts";

export const ProjectAction = z.enum(["tools","projectGit","taskContext","smartTask","createAgent","agents","attachContext","codeTask","multiModelTask","taskControls","runCommand","processes","cancelProcess","editFiles","editSelectedFiles","editHistory"]);
export const EditAction = z.enum(['plan','retry','review','verify','apply','rollback','cancel','refresh','fixComments','resolveComments']);
export const EditAnchor = z.strictObject({requestId:z.string().uuid(),sessionId:z.string().uuid(),planRevisionId:z.string().uuid().nullable(),planDigest:z.string().regex(/^[a-f0-9]{64}$/).nullable(),taskId:z.string().uuid().nullable(),patchRevisionId:z.string().uuid().nullable()});
export type EditAnchor=z.infer<typeof EditAnchor>;
export const EditActionRequest = EditAnchor.extend({action:EditAction}).refine(value=>['refresh','plan','retry'].includes(value.action)||value.planRevisionId!==null&&value.planDigest!==null&&value.taskId!==null);
export type EditActionRequest = z.infer<typeof EditActionRequest>;
export const EditView = EditAnchor.extend({instruction:z.string().max(4096),estimate:z.string().max(4096).optional(),paths:z.array(z.string().max(240)).max(8),changeKind:z.enum(["create","update","delete"]).optional(),reviewBlockers:z.number().int().min(0).max(4096).optional(),startedAt:z.string().datetime().optional(),progressStartedAt:z.string().datetime().optional(),progressDetail:z.string().max(512).optional(),model:z.string().max(256),state:z.string().max(64),busy:z.boolean(),stale:z.boolean(),uncertain:z.boolean(),editCount:z.number().int().min(0).max(16),verification:z.enum(['not_run','pending','passed','failed']),testsRequired:z.boolean(),error:z.string().max(1024).nullable()});
export type EditView = z.infer<typeof EditView>;
export const MAX_CHAT_TEXT = 16 * 1024;
export const HISTORY_REPLAY_RECOVERY_MESSAGE="Saved history replay reached its safety budget. Resume Session History to continue from the retained cursor; session actions remain blocked.";

export const WebviewToExtension = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({type:z.literal('edit'),text:z.string().trim().min(1).max(4096)}),
  EditActionRequest.safeExtend({type:z.literal('editAction')}),
  EditAnchor.extend({type:z.literal('collaborateEdit')}),
  EditAnchor.extend({type:z.literal('editFileComment'),path:z.string().min(1).max(240)}),
  z.strictObject({type:z.literal("selectProject")}),
  z.strictObject({type:z.literal("clearContext")}),
  z.strictObject({type:z.literal("projectAction"),action:ProjectAction}),
  z.strictObject({ type: z.literal("send"), text: z.string().trim().min(1).max(MAX_CHAT_TEXT) }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({ type: z.literal("setMode"), mode: Mode }),
  z.strictObject({ type: z.literal("togglePolicy") }),
  z.strictObject({ type: z.literal("restartRuntime") }),
  z.strictObject({ type: z.literal("resumeHistory") }),
  z.strictObject({ type: z.literal("showLogs") }),
  z.strictObject({ type: z.literal("openSavedPlan") }),
  z.strictObject({ type: z.literal("openModelSettings") }),
  z.strictObject({ type: z.literal("newSession") }),
  z.strictObject({ type: z.literal("showSessionHistory") }),
  z.strictObject({ type: z.literal("selectModel") }),
]);
export type WebviewToExtension = z.infer<typeof WebviewToExtension>;

export const RunState = z.enum(["streaming", "finished", "cancelled", "failed"]);
export type RunState = z.infer<typeof RunState>;

const Text = z.string().max(1024 * 1024);

export const TranscriptEntry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), key: z.string().max(64), text: Text }),
  z.strictObject({
    kind: z.literal("assistant"),
    key: z.string().max(64),
    mode: Mode,
    policyVersion: z.number().int().nonnegative(),
    text: Text,
    state: RunState,
    error: z.string().max(4096).optional(),
    /** Stage 03: the model this run actually used (from model.run_bound), usage and finish reason. */
    model: z.string().max(300).optional(),
    billing: BillingClass.optional(),
    usedFallback: z.boolean().optional(),
    usage: Usage.optional(),
    finishReason: FinishReason.optional(),
  }),
  z.strictObject({ kind: z.literal("notice"), key: z.string().max(64), text: z.string().max(4096) }),
  /** A tool call the model asked for. Direct providers never execute tools (DESIGN §5): rendered as "requested, not executed". */
  z.strictObject({
    kind: z.literal("tool_request"),
    key: z.string().max(400),
    name: z.string().max(256),
    argumentsPreview: z.string().max(4096),
    valid: z.boolean(),
    error: z.string().max(1024).nullable(),
  }),
]);
export type TranscriptEntry = z.infer<typeof TranscriptEntry>;

export const RuntimeStatus = z.enum(["starting", "ready", "restricted", "failed", "stopped"]);
export type RuntimeStatus = z.infer<typeof RuntimeStatus>;

export const ActivityItem = z.strictObject({
  id: z.string().max(400), timestamp: z.string().max(40),
  seq: z.number().int().positive().nullable(), eventId: z.string().max(64).nullable(),
  runId: z.string().max(64).nullable(),
  category: z.enum(["request", "context", "tool", "approval", "workflow", "settings", "system"]),
  status: z.enum(["info", "running", "waiting", "success", "warning", "error", "cancelled"]),
  title: z.string().max(160), detail: z.string().max(2048),
});
export type ActivityItem = z.infer<typeof ActivityItem>;

export const ViewState = z.strictObject({
  agent: z.strictObject({processing:z.boolean(),acceptingContext:z.boolean(),stage:z.string().max(512),contextVersion:z.number().int().min(0).max(8),contextVersionUsed:z.number().int().min(0).max(8)}).nullable().optional(),
  taskEstimate:z.string().max(4096).optional(),
  edit: EditView.nullable().optional(),
  editBusy:z.boolean().optional(),
  /** Why chat cannot run now; a file edit alone never blocks it. */
  chatBlocked:z.string().max(256).nullable().optional(),
  project: z.strictObject({name:z.string().max(128),root:z.string().max(4096)}).nullable().optional(),
  process: z.strictObject({uncertain:z.boolean().optional(),sessionId:z.string().max(64),argv:z.array(z.string().max(4096)).max(128),run:SafetyRunState}).nullable().optional(),
  contextAttachment: z.strictObject({valid:z.boolean().optional(),digest:z.string().regex(/^[a-f0-9]{64}$/),paths:z.array(z.string().max(240)).max(8),model:z.string().max(256)}).nullable().optional(),
  runtime: z.strictObject({ status: RuntimeStatus, message: z.string().max(4096).optional() }),
  modelLabel: z.string().max(128),
  /** The session's selected model. Null requires real-provider setup in production. */
  model: z
    .strictObject({ label: z.string().max(128), providerKind: ProviderKind, billing: BillingClass, dataPolicy: DataPolicy, fallback: z.string().max(256).nullable() })
    .nullable(),
  session: z
    .strictObject({ id: z.string().max(64), mode: Mode, policy: ExecutionPolicy, policyVersion: z.number().int().nonnegative(), status: SessionStatus })
    .nullable(),
  transcript: z.array(TranscriptEntry).max(10_000),
  activity: z.array(ActivityItem).max(140).default([]),
  /** True when older durable events are omitted from the bounded in-memory transcript. */
  historyWindowed: z.boolean().default(false),
  /** The active run, pinned to the mode/policy version it started with. */
  activeRun: z.strictObject({ runId: z.string().max(64), mode: Mode, policyVersion: z.number().int().nonnegative() }).nullable(),
});
export type ViewState = z.infer<typeof ViewState>;

/** Active work is described by its committed binding, never the model selected for the next request. */
export function activityStatus(state: Pick<ViewState,"activity"|"transcript"|"activeRun"|"runtime"|"edit">): string {
  const waiting=state.activity.filter(row=>row.status==="waiting").length;
  if(waiting)return `${waiting} operation(s) awaiting approval. Review the native approval prompt or task dashboard.`;
  if(state.activeRun){
    const active=state.transcript.find(entry=>entry.kind==="assistant"&&entry.key===`a-${state.activeRun?.runId}`);
    const model=active?.kind==="assistant"?active.model:undefined;
    return model?`Generating a response with ${model}…`:"Generating a response · waiting for recorded model binding…";
  }
  if(state.edit&&!state.edit.taskId&&!state.edit.uncertain&&projectRecovery(state.edit.error??''))return 'Task retained. Review Project Git or continue planning while setup is resolved.';
  return state.runtime.status!=="ready"?`Runtime ${state.runtime.status}. Inspect the status banner.`:"Ready. Outcomes and failures remain available below.";
}

export const ExtensionToWebview = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("state"), state: ViewState }),
  /** A message that was refused before it was sent goes back into the composer. */
  z.strictObject({ type: z.literal("restore"), text: z.string().max(MAX_CHAT_TEXT) })]);
export type ExtensionToWebview = z.infer<typeof ExtensionToWebview>;

/** True when the session's mode/policy changed after the active run started (the run stays pinned). */
export function isRunPinnedToOlderPolicy(state: Pick<ViewState, "session" | "activeRun">): boolean {
  return !!state.activeRun && !!state.session && state.session.policyVersion !== state.activeRun.policyVersion;
}

/** Integer micro-USD as dollars without float rounding ("$0.00042"). */
export function formatMicroUsd(micro: number): string {
  const whole = Math.floor(micro / 1_000_000);
  const frac = String(micro % 1_000_000).padStart(6, "0").replace(/0+$/, "");
  return `$${whole}${frac ? `.${frac}` : ""}`;
}

/** Unknown cost is "cost unknown", never "$0"; unreported token counts are "unknown". */
export function formatCost(costMicroUsd: number | null | undefined): string {
  return costMicroUsd === null || costMicroUsd === undefined ? "cost unknown" : `cost ${formatMicroUsd(costMicroUsd)}`;
}

export function formatUsage(usage: Usage | undefined): string {
  if (!usage) return "tokens unknown · cost unknown";
  const tok = (n: number | null) => (n === null ? "unknown" : n.toLocaleString("en-US"));
  const tokens = usage.inputTokens === null && usage.outputTokens === null ? "tokens unknown" : `${tok(usage.inputTokens)} in / ${tok(usage.outputTokens)} out tokens`;
  return `${tokens} · ${formatCost(usage.costMicroUsd)} · ${usage.billing}`;
}

/** The sidebar's model line: bound model, billing class, data policy and explicit fallback. */
export function modelLine(state: Pick<ViewState, "modelLabel" | "model">): string {
  const m = state.model;
  if (!m) return `Model: ${state.modelLabel}`;
  return `Model: ${m.label} · ${m.billing} · ${m.dataPolicy} · ${m.fallback ? `fallback ${m.fallback}` : "no fallback"}`;
}

type AssistantEntry = Extract<TranscriptEntry, { kind: "assistant" }>;

/** Header and usage line of one assistant run. Usage is shown once the run ends ("unknown" if never reported). */
export function assistantMeta(entry: AssistantEntry, defaultModel: string): { header: string; usage: string | undefined } {
  const state = entry.state === "streaming" ? "streaming…" : entry.state;
  const model = entry.model ? `${entry.model}${entry.usedFallback ? " — fallback" : ""}` : defaultModel;
  const finish = entry.finishReason && entry.finishReason !== "stop" ? ` · finish: ${entry.finishReason}` : "";
  const header = `${model} · ${entry.mode} · policy v${entry.policyVersion} · ${state}${finish}`;
  const usage = entry.usage ? formatUsage(entry.usage) : entry.state !== "streaming" && entry.model ? `tokens unknown · cost unknown · ${entry.billing ?? "unknown"}` : undefined;
  return { header, usage };
}

export function toolRequestLines(entry: Extract<TranscriptEntry, { kind: "tool_request" }>): { header: string; args: string; problem: string | undefined } {
  return {
    header: `Tool request: ${entry.name} — requested, not executed`,
    args: entry.argumentsPreview,
    problem: entry.valid ? undefined : `Invalid arguments${entry.error ? `: ${entry.error}` : ""}`,
  };
}
