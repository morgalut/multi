/** Pure human controls. Model output and retained dashboard rows never grant authority. */
import { createHash } from "node:crypto";
import {UserNotice} from "../user-notice.js";
import { canonicalJson, type OrchestratorLedger } from "@agent-studio/contracts";
import type { WorkflowActionContext } from "../workflow/controls.js";
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function requireOrchestrator(session: { readonly mode: string; readonly status: string }): void {
  if (session.mode !== "ORCHESTRATOR" || session.status !== "active") throw new Error("Switch to active ORCHESTRATOR mode before planning or running orchestration.");
}
const EXISTING_RUN=new Set(["autonomous","approvePlan","approveEdits","start","resume","integrate"]);
/** Offer the required mode instead of failing. Declining changes nothing; plan and run approvals still follow. */
export async function offerOrchestrator(name:string,session:{readonly mode:string;readonly status:string},ui:{confirm(message:string,detail:string,action:string):Promise<boolean>},switchMode:()=>Promise<unknown>):Promise<boolean>{
  if(session.mode==="ORCHESTRATOR"||session.status!=="active"||name!=="create"&&!EXISTING_RUN.has(name))return true;
  // Every mode change ends the policy version a saved run was pinned to; switching back cannot revive it.
  if(name!=="create")throw new UserNotice("This multi-model task ended when the session left Orchestrator mode. Create a new multi-model task to continue.");
  if(!await ui.confirm("Switch to Orchestrator mode?",`Multi-model tasks run in Orchestrator mode. This session is in ${session.mode} mode. Switching starts no model request and changes no files.`,"Switch mode"))return false;
  await switchMode();return true;
}
/** Pin before the first prompt; never reacquire and silently adopt a changed context. */
export async function promptOrchestrationConfig<C extends WorkflowActionContext, T>(context: C, prompt: () => Promise<string | undefined>, create: (value: string, pinned: C) => Promise<T>): Promise<T | undefined> {
  context.assertCurrent(); const editors = context.editorDigest();
  const value = await prompt();
  context.assertCurrent();
  if (context.editorDigest() !== editors) throw new Error("Source editor versions changed while configuring orchestration.");
  if (value === undefined) return undefined;
  const pinned = { ...context, assertCurrent: () => {
    context.assertCurrent();
    if (context.editorDigest() !== editors) throw new Error("Source editor versions changed while configuring orchestration.");
  } };
  return create(value, pinned);
}
interface ApprovalSession { readonly id: string; readonly workspaceId: string; readonly mode: string; readonly policyVersion: number }
interface ApprovalRun { readonly plan: { readonly id: string; readonly sessionId: string; readonly workspaceId: string }; readonly planDigest: string; readonly editsDigest: string | null }
interface ApprovalRequest { readonly sessionId: string; readonly workspaceId: string; readonly runId: string; readonly planDigest: string; readonly editsDigest: string | null; readonly phase: string; readonly mode: string; readonly policyVersion: number; readonly expiresAt: number }
export function assertOrchestrationApproval(session: ApprovalSession, run: ApprovalRun, request: ApprovalRequest, requestDigest: string, phase: "plan" | "edits"): void {
  if (session.mode !== "ORCHESTRATOR" || run.plan.sessionId !== session.id || run.plan.workspaceId !== session.workspaceId || request.sessionId !== session.id || request.workspaceId !== session.workspaceId || request.runId !== run.plan.id || request.phase !== phase || request.planDigest !== run.planDigest || hash(run.plan) !== run.planDigest || request.mode !== session.mode || request.policyVersion !== session.policyVersion || request.expiresAt <= Date.now() || requestDigest !== hash(request) || (phase === "plan" ? request.editsDigest !== null : request.editsDigest !== run.editsDigest || run.editsDigest === null)) throw new Error("Orchestration approval does not match the displayed run, phase or current context.");
}
export function formatOrchestrationCost(value: number | null): string { return value === null ? "unknown" : `${value} microUSD`; }

/** Charged allowance includes conservative unknown estimates; it is not necessarily actual billed spend. */
export function formatOrchestrationLedger(ledger: OrchestratorLedger, maxCalls: number): string {
  return `Calls ${ledger.calls}/${maxCalls}; unknown usage calls ${ledger.unknownCalls}; token allowance reserved ${ledger.reservedTokens}, charged ${ledger.chargedTokens}. Actual cost ${formatOrchestrationCost(ledger.unknownCalls > 0 ? null : ledger.chargedCostMicroUsd)}; charged allowance ${formatOrchestrationCost(ledger.chargedCostMicroUsd)}${ledger.unknownCalls > 0 ? " (includes retained unknown estimates)" : ""}; active cost reservations ${formatOrchestrationCost(ledger.reservedCostMicroUsd)}.`;
}
