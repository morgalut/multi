import { createHash, randomUUID } from "node:crypto";
import {posix} from "node:path";
import {tokenizeCommand} from "./chat-command.js";
import { setTimeout as delay } from "node:timers/promises";
import {performance} from "node:perf_hooks";
import { ActionRequestV2, canonicalActionRequestV2, type SafetyParams, type SafetyResult, type SafetyRunState, type SafetyRuntimeMethod, type Session } from "@agent-studio/contracts";
import { RpcRequestError } from "./rpc-client.js";

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8192;
const APPROVAL_WINDOW_MS = 120_000;

/** One finite observer for an already approved native command; it grants no authority. */
export async function pollApprovedSafetyRun(options: {
  assertCurrent(): void; cancelled(): boolean; poll(): Promise<SafetyRunState>; cancel(): Promise<unknown>;
  timeoutMs: number; intervalMs: number; onState?(state:SafetyRunState):void;
}): Promise<SafetyRunState> {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 120000 || !Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1 || options.intervalMs > 1000) throw new Error("Invalid native polling bounds.");
  const deadline=performance.now()+options.timeoutMs+5000,maxPolls=Math.ceil((options.timeoutMs+5000)/options.intervalMs)+1;
  let cancellationSent=false;
  const cancelOnce=async()=>{if(cancellationSent)return;cancellationSent=true;options.assertCurrent();await options.cancel();options.assertCurrent();};
  for(let polls=0;polls<maxPolls;polls++) {
    options.assertCurrent();
    if(performance.now()>=deadline) {await cancelOnce();throw new RpcRequestError("timeout","UNKNOWN_OUTCOME","Native command observation exceeded its deadline; inspect persisted state before another action.","safety.poll");}
    if(options.cancelled()) await cancelOnce();
    const state=await options.poll();options.assertCurrent();options.onState?.(state);
    if(performance.now()>=deadline){await cancelOnce();throw new RpcRequestError("timeout","UNKNOWN_OUTCOME","Native command terminal response arrived after its observation deadline; inspect persisted state.","safety.poll");}
    if(state.state==="idle") throw new RpcRequestError("remote","UNKNOWN_OUTCOME","The broker returned no command state; reconcile before retrying.","safety.poll");
    if(state.state!=="running") return state;
    await delay(options.intervalMs);options.assertCurrent();
  }
  await cancelOnce();
  throw new RpcRequestError("timeout","UNKNOWN_OUTCOME","Native command polling budget exhausted; inspect persisted state before another action.","safety.poll");
}

export interface SafetyCommandContext {
  readonly session: Session;
  readonly workspaceRoot: string;
  request<M extends SafetyRuntimeMethod>(method: M, params: SafetyParams<M>): Promise<SafetyResult<M>>;
  assertCurrent(): void;
  assertControl?():void;
}

export interface SafetyCommandUi {
  promptArgv(): Promise<string | undefined>;
  confirm(details: string): Promise<"approve" | "deny" | undefined>;
  recordDecision(trace: SafetyCommandTrace, decision: "approve" | "deny"): void;
  progress(run: (cancellation: { readonly isCancellationRequested: boolean }) => Promise<SafetyRunState | undefined>): Promise<SafetyRunState | undefined>;
  showResult(result: SafetyRunState, trace: SafetyCommandTrace): void;
  onState?(state:SafetyRunState,trace:SafetyCommandTrace,argv:readonly string[]):void;
}

interface SafetyCommandTrace {
  readonly actionId: string;
  readonly sessionId: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly modelId: string;
  readonly workspaceId: string;
  readonly policyVersion: number;
  readonly requestDigest: string;
}

/** Inline input feedback, so a typo is corrected in the box rather than failing after submission. */
export function commandInputError(text:string):string|undefined{
  try{parseCommandArgv(text);return undefined;}catch(error){return error instanceof Error?error.message:'Enter a valid command.';}
}
export function parseCommandArgv(text: string,workspaceRoot?:string): string[] {
  let input: unknown;
  try { input=JSON.parse(text); }
  catch {
    if(text.trimStart().startsWith('['))throw Error('Enter a valid JSON argv array, or one command with quoted arguments.');
    input=tokenizeCommand(text.trim());
  }
  const parsed=ActionRequestV2.shape.argv.safeParse(input);
  if(!parsed.success)throw Error('Enter one executable with arguments, or a JSON argv array of valid strings.');
  if(!workspaceRoot||!posix.isAbsolute(workspaceRoot)||posix.normalize(workspaceRoot)==='/')return parsed.data;
  const root=posix.normalize(workspaceRoot);
  return ActionRequestV2.shape.argv.parse(parsed.data.map(arg=>{
    if(!posix.isAbsolute(arg))return arg;
    const relative=posix.relative(root,arg);
    return relative==='..'||relative.startsWith('../')?arg:posix.join('/work',relative);
  }));
}

/** Reviewing, checking and applying proposed files may continue while a chat reply streams in the same session. */
export function requireWriterSession(session: Session | null, refusal = "Switch to CODE or ORCHESTRATOR before changing project files."): Session {
  if (!session || session.status === "closed" || session.mode !== "CODE" && session.mode !== "ORCHESTRATOR") throw new Error(refusal);
  return session;
}

export function requireCommandSession(session: Session | null): Session {
  if (!session) throw new Error("Open an Agent Studio session before running an isolated command.");
  if (session.mode !== "CODE" && session.mode !== "ORCHESTRATOR") {
    throw new Error("Isolated commands require CODE or ORCHESTRATOR mode.");
  }
  if (session.status !== "active") throw new Error("Isolated commands require an active session with no model run in progress.");
  return session;
}

export function displayApprovalJson(value: unknown, spaces?:number): string {
  // Escape invisible and bidirectional characters so the approval text shows the exact token values.
  return JSON.stringify(value,null,spaces).replace(/[^\x20-\x7e\n]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export async function runIsolatedCommand(context: SafetyCommandContext, ui: SafetyCommandUi): Promise<void> {
  const session = requireCommandSession(context.session);
  const text = await ui.promptArgv();
  if (text === undefined) return;
  const argv = parseCommandArgv(text,context.workspaceRoot);
  context.assertCurrent();
  const sessionId = session.id;
  const prepared = await context.request("safety.prepare", { sessionId });
  if (!prepared.strictExecution || prepared.workspaceId !== session.workspaceId) {
    throw new RpcRequestError("remote", "UNSUPPORTED_ISOLATION", prepared.strictExecution ? "The prepared snapshot is outside this workspace." : prepared.reason, "safety.prepare");
  }

  const request = ActionRequestV2.parse({
    id: randomUUID(), sessionId, taskId: randomUUID(), agentId: "command-palette", modelId: "human",
    mode: session.mode, policyVersion: session.policyVersion, workspaceId: session.workspaceId,
    snapshotDigest: prepared.snapshotDigest, argv, cwd: ".", network: "denied",
    timeoutMs: TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES, expiresAt: Date.now() + APPROVAL_WINDOW_MS,
  });
  const shownDigest = createHash("sha256").update(canonicalActionRequestV2(request)).digest("hex");
  context.assertCurrent();
  const assessment = await context.request("safety.assess", { sessionId, request });
  if (assessment.requestDigest !== shownDigest) throw new Error("The native broker reported a different command digest. Execution was blocked.");
  context.assertCurrent();
  const decision = await ui.confirm([
    `Exact argv: ${displayApprovalJson(request.argv)}`,
    `Working directory: ${displayApprovalJson(request.cwd)} (scratch workspace root)`,
    `Original workspace: ${displayApprovalJson(context.workspaceRoot)} (outside the sandbox)`,
    `Base commit: ${prepared.baseCommit}\nScratch snapshot: ${request.snapshotDigest}`,
    `Sandbox capability status: ${prepared.reason || "No additional sandbox degradation reported."}`,
    `Network: denied. Time limit: ${request.timeoutMs / 1000} s. Combined output limit: ${request.maxOutputBytes} bytes.`,
    `Session: ${sessionId}\nMode: ${request.mode}. Policy: ${session.policy} (version ${request.policyVersion}).`,
    `Source: ${request.agentId}. Model: ${request.modelId} (manually entered).`,
    `Approval expires: ${new Date(request.expiresAt).toISOString()}\nCommand digest: ${shownDigest}`,
  ].join("\n\n"));
  if (decision === undefined) return;
  context.assertCurrent();
  const { receipt } = await context.request("safety.decide", { sessionId, request, shownDigest, decision });
  const trace = {
    actionId: request.id, sessionId, taskId: request.taskId, agentId: request.agentId,
    modelId: request.modelId, workspaceId: request.workspaceId, policyVersion: request.policyVersion, requestDigest: shownDigest,
  };
  if (decision === "deny") {
    ui.recordDecision(trace, decision);
    return;
  }
  if (!receipt || receipt.requestDigest !== shownDigest || receipt.expiresAt !== request.expiresAt || Date.now() >= receipt.expiresAt) {
    throw new Error("The approval receipt is missing, mismatched, or expired. Execution was blocked.");
  }
  ui.recordDecision(trace, decision);

  const result = await ui.progress(async (cancellation) => {
    if (cancellation.isCancellationRequested) return undefined;
    context.assertCurrent();
    await context.request("safety.start", { sessionId, request, token: receipt.token });
    (context.assertControl ?? context.assertCurrent)();
    return pollApprovedSafetyRun({onState:state=>ui.onState?.(state,trace,argv),assertCurrent:()=> (context.assertControl ?? context.assertCurrent)(),cancelled:()=>cancellation.isCancellationRequested,poll:()=>context.request("safety.poll",{sessionId}),cancel:()=>context.request("safety.cancel",{sessionId}),timeoutMs:request.timeoutMs,intervalMs:300});
  });
  if (result) ui.showResult(result, trace);
}
