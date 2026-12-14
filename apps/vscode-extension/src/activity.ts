/** Read-only metadata projection of existing committed evidence, never a command or approval surface. */
import { TASK_CONTEXT_PREFIX, AgentContextUpdate, type Event, type ErrorCode } from "@agent-studio/contracts";
import { contextNotice } from "./context/format.js";
import { Redactor } from "./redaction.js";
import { formatUsage, type ActivityItem } from "./webview/messages.js";
export const MAX_ACTIVITY_ITEMS = 120;
const patterns = new Redactor();
function reconcileEndedRun(rows: ActivityItem[], event: Event): void {
  const p=event.payload;
  if(p.kind!=="model.stream_finished"&&p.kind!=="model.stream_failed"&&p.kind!=="model.stream_cancelled")return;
  for(const row of rows)if(row.id.startsWith("tool:")&&row.runId===p.runId&&(row.status==="waiting"||row.status==="running")){
    row.status="warning";row.title="Tool outcome unconfirmed";
    row.detail="The parent response ended without a completed tool result in the retained evidence. No success, denial or remote rollback is inferred. Inspect saved events before retrying.";
    row.eventId=event.id;row.seq=event.seq;row.timestamp=event.timestamp;
  }
}
/** Incremental display cache; token deltas return the same bounded cache without copying tool/source data. */
export function updateActivity(current: ActivityItem[], event: Event, redact?: (text:string)=>string): ActivityItem[] {
  const incoming=buildActivity([event],redact);
  if(!incoming.length)return current;
  const ids=new Set(incoming.map(row=>row.id));
  const rows=current.filter(row=>!ids.has(row.id)).map(row=>({...row}));rows.push(...incoming);
  reconcileEndedRun(rows,event);
  return rows.sort((a,b)=>(a.seq??0)-(b.seq??0)).slice(-MAX_ACTIVITY_ITEMS);
}
function recovery(code: ErrorCode): string {
  if (code === "CREDENTIAL_MISSING") return "Open Settings to configure or update the provider API key, then try again explicitly.";
  if (code === "RATE_LIMITED") return "Wait for the provider limit to reset before explicitly retrying.";
  if (code === "BUDGET_EXCEEDED") return "Review the context/output/cost budget before creating a new approved request.";
  if (code === "POLICY_DENIED" || code === "STALE_BASE") return "Inspect the scope and current revision; obtain a fresh approval where required.";
  return "Open Show Logs for evidence. Inspect the provider and current state before retrying; no automatic provider switch.";
}
export function buildActivity(events: readonly Event[], redact: (s: string) => string = s => patterns.redact(s)): ActivityItem[] {
  const rows: ActivityItem[] = [], positions = new Map<string, number>();
  for (const event of events) {
    const p = event.payload;
    let title: string, detail: string;
    let category: ActivityItem["category"] = "system", status: ActivityItem["status"] = "info", key = event.id;
    let runId = "runId" in p ? p.runId : null;
    const context = contextNotice(p, redact);
    if (context !== undefined) {
      category = p.kind.startsWith("harness.") ? "settings" : "context";
      title = (p.kind === "context.dispatch_prepared" || p.kind === "context.chat_prepared") ? p.status === "ready" ? "Context ready for request" : "Context blocked" : (p.kind === "context.refused" || p.kind === "context.chat_refused") ? "Context request refused" : p.kind === "harness.compatibility_checked" ? "Account integration unavailable" : "Context updated";
      status = (p.kind === "context.refused" || p.kind === "context.chat_refused") || ((p.kind === "context.dispatch_prepared" || p.kind === "context.chat_prepared") && p.status !== "ready") ? "error" : p.kind === "harness.compatibility_checked" ? "warning" : "info";
      detail = context;
    } else switch (p.kind) {
      case "chat.user_message": category="request";title="Request received";detail="User message saved. Model execution has its own outcome below.";break;
      case "model.stream_started": category="request";title="Response started";detail=`${p.modelId} via ${p.providerId}; ${p.mode}, policy v${p.policyVersion}.`;break;
      case "model.run_bound": category="request";title=`Model: ${p.binding.modelId}`;detail=`${p.binding.providerKind}; ${p.binding.billing}; ${p.binding.dataPolicy}. ${p.usedFallback ? "Explicit configured fallback selected." : "Primary model selected."}`;break;
      case "model.stream_finished": category="request";status="success";title="Response completed";detail=`${p.outputChars} output characters. Completion is a model outcome, not approval to apply source changes.`;break;
      case "model.stream_failed": category="request";status="error";title="Response failed";detail=`${p.code}: ${p.message}\n${recovery(p.code)}`;break;
      case "model.stream_cancelled": category="request";status="cancelled";title="Response cancelled";detail="Cancellation recorded. Prior evidence and any partial output remain in history.";break;
      case "model.retry": category="request";status="warning";title=`Retry scheduled: attempt ${p.attempt}`;detail=`${p.code}; waiting ${p.delayMs} ms. The gateway permits retry only before output; existing bounds apply.`;break;
      case "model.usage": category="request";title="Provider usage";detail=formatUsage(p.usage);break;
      case "model.finish_reason": category="request";title="Provider finish reason";detail=p.reason;break;
      case "model.tool_request": category="tool";status=p.valid?"info":"warning";title=`Tool requested: ${p.name}`;detail=p.valid?"A model request is not execution or approval. See broker decision and result separately.":"Invalid request; inspect the structured error in the retained evidence.";break;
      case "mcp.tool_call_pending": category="approval";status="waiting";key=`tool:${p.runId}:${p.toolCallId}`;title="Tool awaiting approval";detail="Review the exact scoped operation in the native approval prompt. This log cannot approve it.";break;
      case "mcp.tool_call_decided": category="approval";key=`tool:${p.runId}:${p.toolCallId}`;status=p.decision==="approved"||p.decision==="auto_read_only"?"running":"warning";title=`Tool decision: ${p.decision}`;detail=p.reason??"The existing broker owns authorization. A decision is not a completed tool result.";break;
      case "mcp.tool_call_result": category="tool";key=`tool:${p.runId}:${p.toolCallId}`;status=p.outcome==="ok"?"success":"error";title=`Tool result: ${p.outcome}`;detail=`${p.namespacedToolId}; ${p.durationMs} ms${p.cached?"; cached":""}. Tool content and arguments are omitted from this log.`;break;
      case "workflow.changed": category="workflow";key=`workflow:${p.planRevisionId}:${p.taskId??"plan"}`;title=`Workflow: ${p.state}`;status=p.state==="waiting_approval"?"waiting":p.state==="failed"||p.state==="interrupted"?"error":p.state==="running"?"running":p.state==="cancelled"?"cancelled":"info";if(status==="waiting")category="approval";detail=`Plan ${p.planRevisionId}${p.taskId?`; task ${p.taskId}`:""}. Review the plan/task dashboard for scope, budgets and exact approval.`;break;
      case "workflow.decision": category="approval";key=`workflow:${p.planRevisionId}:${p.taskId??"plan"}`;status=p.decision==="approve"?"success":"warning";title=`${p.phase} decision: ${p.decision}`;detail=`Policy v${p.policyVersion}; request ${p.requestDigest.slice(0,12)}. This records a decision, not execution success.`;break;
      case "orchestrator.changed": category="workflow";title="Orchestrator updated";detail=`${p.change}; run ${p.runId}${p.taskId?`; task ${p.taskId}`:""}.`;break;
      case "reviewer.changed": category="workflow";title=`Review: ${p.change}`;status=p.change==="failed"||p.change==="interrupted"?"error":p.change==="completed"?"success":"info";detail=`Review ${p.reviewId}; see the findings dashboard for evidence and human dispositions.`;break;
      case "workflow.model_result": case "reviewer.model_result": case "orchestrator.model_result": category="workflow";title=`Model result: ${p.model.modelId}`;detail=`${p.model.providerKind}; ${formatUsage(p.usage)}; finish ${p.finishReason}.`;break;
      case "patch.review_changed": category="workflow";title=`Patch review: ${p.change}`;detail=`Revision ${p.revisionId}; digest ${p.patchDigest.slice(0,12)}. Exact revision approval remains in the review gateway.`;break;
      case "session.model_changed": category="settings";title=`Next model: ${p.to.modelId}`;detail=`${p.to.providerKind}; ${p.to.billing}; ${p.to.dataPolicy}. Existing runs keep their pinned model.`;break;
      case "session.mode_changed": category="settings";title=`Mode: ${p.from} → ${p.to}`;detail=`Policy v${p.policyVersion}; future actions only.`;break;
      case "session.policy_changed": category="settings";title=`Policy: ${p.from} → ${p.to}`;detail=`Policy v${p.policyVersion}; mode and source-apply restrictions remain in force.`;break;
      case "log":
        if(p.message.startsWith(TASK_CONTEXT_PREFIX)){
          try{
            const value=JSON.parse(p.message.slice(TASK_CONTEXT_PREFIX.length)) as {runId?:unknown;note?:unknown};
            const note=AgentContextUpdate.parse(value.note);
            if(typeof value.runId!=='string'||!/^[a-f0-9-]{36}$/.test(value.runId))throw Error('Invalid context run');
            runId=value.runId;category='context';title=`Task context v${note.version} queued`;
            detail='Saved in the session log for the next model request. An in-flight request is unchanged. Completion must account for this version; scope, permissions and budgets remain pinned.';
          }catch{category='context';status='error';title='Task context record unreadable';detail='Inspect retained runtime evidence. No context or completion was inferred.';}
          break;
        }
        if(p.level==="debug")continue;title=p.level==="error"?"Runtime error":p.level==="warn"?"Runtime warning":"Runtime activity";detail=p.message;status=p.level==="error"?"error":p.level==="warn"?"warning":"info";break;
      default: continue;
    }
    const row: ActivityItem={id:key,timestamp:event.timestamp,seq:event.seq,eventId:event.id,runId,category,status,title:redact(title).slice(0,160),detail:redact(detail).slice(0,2048)};
    const index=positions.get(key);if(index===undefined){positions.set(key,rows.length);rows.push(row);}else rows[index]=row;
    reconcileEndedRun(rows,event);
  }
  return rows.sort((a,b)=>(a.seq??0)-(b.seq??0)).slice(-MAX_ACTIVITY_ITEMS);
}
