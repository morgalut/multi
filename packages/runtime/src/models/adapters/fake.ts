import { createHash } from "node:crypto";
import { ErrorCode, FinishReason, OrchestratorModelOutput, PatchPath, ReviewerFile, ReviewerModelOutput, ReviewerScope, WorkflowCodeOutput, WorkflowFile, WorkflowPlanOutput, WorkflowPlanRevision, type ModelCapabilities, type ModelConnection } from "@agent-studio/contracts";
import { FakeModel, type FakeModelOptions } from "../../adapters/fake-model.js";
import { DomainError, isDomainError } from "../../domain/errors.js";
import type { ModelProvider } from "../../ports/index.js";
import { lastUserText, runContextOf } from "../prompt.js";
import type { AdapterContext, ChatRequest, DiscoveredModel, ProviderAdapter, ProviderEvent } from "../types.js";

/**
 * Built-in offline connection. Sessions without an explicit binding run on it, exactly like Stage 01/02.
 * The id is fixed (outside the seqIds test range) and the row is created by migration v3.
 */
export const BUILTIN_FAKE_CONNECTION_ID = "fa4e0000-0000-4000-8000-000000000001";
export const BUILTIN_FAKE_MODEL_ID = "fake-echo-1";
/** Distinct deterministic fixtures, not claims about independent real model quality. */
export const ORCHESTRATION_FAKE_MODEL_IDS = ["fake-orchestrator-a", "fake-orchestrator-b", "fake-orchestrator-judge"] as const;
export const BUILTIN_FAKE_CONNECTION: ModelConnection = Object.freeze({
  id: BUILTIN_FAKE_CONNECTION_ID,
  kind: "fake",
  label: "Built-in fake (offline)",
  baseUrl: null,
  allowedHosts: [],
  billing: "local",
  dataPolicy: "local_only",
  credentialRef: null,
  pricing: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});

/** One step of a scripted fake stream (fixtures/providers/fake/*.json). */
export type FakeScriptStep = ProviderEvent | { readonly type: "delay"; readonly ms: number };

export interface FakeScript {
  readonly modelId: string;
  readonly displayName?: string;
  readonly capabilities?: Partial<ModelCapabilities>;
  readonly steps: readonly FakeScriptStep[];
}

export interface FakeAdapterOptions extends FakeModelOptions {
  /** Text engine for the default model; defaults to FakeModel (Stage 01 output). Test seam. */
  readonly source?: ModelProvider;
  /** Additional scripted models replayed verbatim (tests). */
  readonly scripts?: readonly FakeScript[];
}

export const FAKE_DEFAULT_CAPABILITIES: ModelCapabilities = Object.freeze({
  streaming: "supported",
  toolCalling: "unsupported",
  structuredOutput: "unsupported",
  cancellation: "supported",
  contextTokens: null,
  maxOutputTokens: null,
});

function cancelled(): DomainError {
  return new DomainError("CANCELLED", "model stream cancelled");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 1 << 20): v is string => typeof v === "string" && v.length <= max;
const countOrNull = (v: unknown) => v === null || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);

function parseStep(raw: unknown, i: number): FakeScriptStep {
  const bad = () => new DomainError("INVALID_MESSAGE", `fake script step ${i} is invalid`);
  if (!isObj(raw)) throw bad();
  switch (raw["type"]) {
    case "delay":
      if (typeof raw["ms"] !== "number" || raw["ms"] < 0 || raw["ms"] > 60_000) throw bad();
      return { type: "delay", ms: raw["ms"] };
    case "text_delta":
      if (!str(raw["text"])) throw bad();
      return { type: "text_delta", text: raw["text"] };
    case "tool_request":
      if (!str(raw["id"], 1024) || !str(raw["name"], 1024) || !str(raw["argumentsJson"])) throw bad();
      return { type: "tool_request", id: raw["id"], name: raw["name"], argumentsJson: raw["argumentsJson"], valid: raw["valid"] === true, error: str(raw["error"], 4096) ? raw["error"] : null };
    case "usage":
      if (!countOrNull(raw["inputTokens"]) || !countOrNull(raw["outputTokens"])) throw bad();
      return { type: "usage", inputTokens: raw["inputTokens"] as number | null, outputTokens: raw["outputTokens"] as number | null };
    case "finish": {
      const reason = FinishReason.safeParse(raw["reason"]);
      if (!reason.success) throw bad();
      return { type: "finish", reason: reason.data };
    }
    case "error": {
      const code = ErrorCode.safeParse(raw["code"]);
      const after = raw["retryAfterMs"] ?? null;
      if (!code.success || !str(raw["message"], 64 * 1024) || typeof raw["retryable"] !== "boolean" || !countOrNull(after)) throw bad();
      return { type: "error", code: code.data, message: raw["message"], retryable: raw["retryable"], retryAfterMs: after as number | null };
    }
    default:
      throw bad();
  }
}

/** Validates a parsed fixture JSON document into a FakeScript (no file I/O here: the worker stays bundleable). */
export function parseFakeScript(raw: unknown): FakeScript {
  if (!isObj(raw) || !str(raw["modelId"], 256) || !/^[\x21-\x7e]+$/.test(raw["modelId"]) || !Array.isArray(raw["steps"])) {
    throw new DomainError("INVALID_MESSAGE", "fake script must have modelId and steps");
  }
  const caps = isObj(raw["capabilities"]) ? (raw["capabilities"] as Partial<ModelCapabilities>) : undefined;
  return {
    modelId: raw["modelId"],
    ...(str(raw["displayName"], 128) ? { displayName: raw["displayName"] } : {}),
    ...(caps ? { capabilities: caps } : {}),
    steps: raw["steps"].map(parseStep),
  };
}

/** Explicit workflow-only fixture behavior; ordinary user chat cannot select this branch. */
function reviewerResponse(request:ChatRequest):string|undefined {
  if(!request.messages.some(m=>m.role==="system"&&m.content==="agentstudio.reviewer.v1"))return undefined;
  const bad=()=>new DomainError("INVALID_MESSAGE","invalid offline reviewer fixture packet");
  const raw=lastUserText(request.messages);if(Buffer.byteLength(raw)>48*1024)throw bad();
  let packet:unknown;try{packet=JSON.parse(raw);}catch{throw bad();}
  if(!isObj(packet)||!str(packet["reviewId"],36)||!str(packet["snapshotDigest"],64))throw bad();
  const scope=ReviewerScope.safeParse(packet["scope"]),files=ReviewerFile.array().min(1).max(16).safeParse(packet["files"]);
  if(!scope.success||!files.success||files.data.some(f=>!scope.data.paths.includes(f.path)||createHash("sha256").update(f.text).digest("hex")!==(f.contentHash??f.hash)))throw bad();
  const text=JSON.stringify(ReviewerModelOutput.parse({findings:[]}));
  if(Buffer.byteLength(text)>request.maxOutputTokens)throw new DomainError("BUDGET_EXCEEDED","offline review response exceeds its output allowance");
  return text;
}
function orchestrationResponse(request: ChatRequest): string | undefined {
  const marker = request.messages.find(m => m.role === "system" && m.content.startsWith("agentstudio.orchestration.v1:"))?.content;
  if (!marker) return undefined;
  const bad = () => new DomainError("INVALID_MESSAGE", "invalid offline orchestration fixture packet");
  const raw = lastUserText(request.messages); if (Buffer.byteLength(raw) > 32768) throw bad();
  let packet: unknown; try { packet = JSON.parse(raw); } catch { throw bad(); }
  if (!isObj(packet) || !isObj(packet["task"])) throw bad();
  const task = packet["task"], files = WorkflowFile.array().max(8).safeParse(packet["files"]);
  if (!files.success || files.data.some(f => createHash("sha256").update(f.text).digest("hex") !== f.hash) || typeof task["id"] !== "string" || !/^[a-zA-Z0-9_-]{1,32}$/.test(task["id"]) || !Array.isArray(task["writePaths"]) || task["writePaths"].some(p => !PatchPath.safeParse(p).success)) throw bad();
  const role = task["role"], writePaths = task["writePaths"] as string[];
  if (!["reader", "writer", "judge"].includes(String(role)) || writePaths.some(p => !files.data.some(f => f.path === p))) throw bad();
  const isJudge = marker === "agentstudio.orchestration.v1:judge";
  if (isJudge !== (role === "judge") || (isJudge && request.modelId !== "fake-orchestrator-judge") || (!isJudge && !["fake-orchestrator-a", "fake-orchestrator-b"].includes(request.modelId))) throw bad();
  const edits = role === "writer" ? writePaths.map(path => { const f = files.data.find(f => f.path === path)!; return { path, beforeHash: f.hash, text: `${f.text}${f.text.endsWith("\n") ? "" : "\n"}// Agent Studio orchestration: ${task["id"]}\n` }; }) : [];
  const text = JSON.stringify(OrchestratorModelOutput.parse({ summary: isJudge ? "Offline fixture judge accepts declared comment-only proposal; this is not semantic proof." : "Offline scoped comment-only fixture; no execution authority.", edits, verdict: isJudge ? "accept" : null }));
  if (Buffer.byteLength(text) > request.maxOutputTokens) throw new DomainError("BUDGET_EXCEEDED", "offline orchestration response exceeds allowance");
  return text;
}

function allocationResponse(request:ChatRequest):string|undefined{
 if(!request.messages.some(m=>m.role==='system'&&m.content==='agentstudio.agent-allocation.v1'))return;
 const packet=JSON.parse(request.messages.filter(m=>m.role==='user').at(-1)!.content) as {scope:string[];maxAgents:number;instruction:string};
 const readers=packet.maxAgents>=4&&/hard|complex/i.test(packet.instruction)?['analysis_a','analysis_b']:packet.maxAgents>=3?['analysis']:[];
 return JSON.stringify({summary:'Authored bounded allocation fixture; no quality or optimal-count claim.',agents:[...readers.map(id=>({id,role:'reader',dependsOn:[],readPaths:packet.scope,writePaths:[],instruction:'Inspect the declared source evidence.'})),{id:'implementation',role:'writer',dependsOn:readers,readPaths:packet.scope,writePaths:packet.scope,instruction:'Implement the scoped task.'},{id:'judge',role:'judge',dependsOn:['implementation'],readPaths:packet.scope,writePaths:[],instruction:'Independently judge the complete merged scope.'}]});
}
function workflowResponse(request: ChatRequest): string | undefined {
  const marker = request.messages.find(m => m.role === "system" && (m.content === "agentstudio.workflow.v1:plan" || m.content === "agentstudio.workflow.v1:code"))?.content;
  if (!marker) return undefined;
  const bad = () => new DomainError("INVALID_MESSAGE", "invalid offline workflow fixture packet");
  let packet: unknown;
  const raw = lastUserText(request.messages);
  if (Buffer.byteLength(raw) > 48 * 1024) throw bad();
  try { packet = JSON.parse(raw); } catch { throw bad(); }
  if (!isObj(packet) || !Array.isArray(packet["files"])) throw bad();
  const parsed = WorkflowFile.array().min(1).max(8).safeParse(packet["files"]);
  if (!parsed.success || new Set(parsed.data.map(file => file.path)).size !== parsed.data.length || parsed.data.some(file => createHash("sha256").update(file.text).digest("hex") !== file.hash)) throw bad();
  const files = parsed.data;
  let result: unknown;
  if (marker === "agentstudio.workflow.v1:plan") {
    if (!str(packet["instruction"], 4096) || !packet["instruction"].length || !Array.isArray(packet["scope"]) || !packet["scope"].length || packet["scope"].length > 8 || packet["scope"].some(path => !PatchPath.safeParse(path).success) || !Array.isArray(packet["acceptance"]) || packet["acceptance"].length === 0) throw bad();
    const scope = packet["scope"] as string[];
    if (scope.length !== files.length || files.some(file => !scope.includes(file.path))) throw bad();
    result = WorkflowPlanOutput.parse({ summary: packet["instruction"].slice(0, 2048), steps: [`Inspect ${scope.join(", ")}`, "Make the requested scoped text change in scratch", "Run approved verification and review the immutable patch"] });
  } else {
    const plan = WorkflowPlanRevision.safeParse({ ...(packet["plan"] as object | undefined), contextFiles: packet["files"], feedback: packet["feedback"] });
    if (!plan.success || !Number.isInteger(packet["round"]) || Number(packet["round"]) < 1 || Number(packet["round"]) > 3) throw bad();
    const path = plan.data.scope[0]!;
    const file = files.find(candidate => candidate.path === path);
    if (!file || files.some(candidate => !plan.data.scope.includes(candidate.path))) throw bad();
    const feedback = plan.data.feedback.filter(comment => comment.status !== "resolved").map(comment => comment.body).join("; ");
    const note = `Agent Studio change: ${plan.data.instruction}${feedback ? `\nReview feedback: ${feedback}` : ""}\n`;
    // One authored correction fixture, not an inference-quality claim or general refactoring engine.
    // The trusted workflow marker alone cannot execute it; this returns only a proposed exact batch.
    const knownR004=plan.data.instruction.includes("[reviewer-rule:duplicated_validation]")&&file.hash==="0e89286a1c15fda0d671335125e6f91cb519005c77a2e7aa19b3cd1d3207ba69";
    const text = knownR004 ? 'function validName(value: unknown): boolean {\n  return typeof value === "string" && value.trim().length > 0;\n}\nexport function isPrimaryName(value: unknown): boolean { return validName(value); }\nexport function isSecondaryName(value: unknown): boolean { return validName(value); }\n' : `${file.text}${file.text.endsWith("\n") || !file.text ? "" : "\n"}${note}`;
    result = WorkflowCodeOutput.parse({ edits: [{ path, beforeHash: file.hash, text }], done: true });
  }
  const text = JSON.stringify(result);
  // Conservative byte limit, with no fabricated provider token usage. The gateway charges
  // its existing full reservation when this offline fixture does not report token counts.
  if (Buffer.byteLength(text) > request.maxOutputTokens) throw new DomainError("BUDGET_EXCEEDED", "offline workflow response exceeds its output allowance");
  return text;
}

/**
 * Deterministic offline provider (kind "fake"). Never touches ctx.http. The default model reproduces the
 * Stage 01 fake output (`[fake MODE] text`) for the last user message; scripted models replay fixtures.
 */
export function createFakeAdapter(opts: FakeAdapterOptions = {}): ProviderAdapter {
  const source: ModelProvider = opts.source ?? new FakeModel(opts);
  const scripts = new Map((opts.scripts ?? []).map((s) => [s.modelId, s]));
  return {
    kind: "fake",
    listModels(_ctx: AdapterContext, signal: AbortSignal): Promise<DiscoveredModel[]> {
      if (signal.aborted) return Promise.reject(cancelled());
      return Promise.resolve([
        { modelId: BUILTIN_FAKE_MODEL_ID, displayName: "Fake echo (offline)", capabilities: { ...FAKE_DEFAULT_CAPABILITIES } },
        ...ORCHESTRATION_FAKE_MODEL_IDS.map(modelId => ({ modelId, displayName: `${modelId} (offline fixture)`, capabilities: FAKE_DEFAULT_CAPABILITIES })),
        ...[...scripts.values()].map((s) => ({
          modelId: s.modelId,
          displayName: s.displayName ?? s.modelId,
          capabilities: s.capabilities ?? { ...FAKE_DEFAULT_CAPABILITIES },
        })),
      ]);
    },
    async *stream(_ctx: AdapterContext, request: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent> {
      const script = scripts.get(request.modelId);
      if (script) {
        for (const step of script.steps) {
          if (signal.aborted) throw cancelled();
          if (step.type === "delay") await sleep(step.ms, signal);
          else yield step;
        }
        return;
      }
      if (request.modelId !== BUILTIN_FAKE_MODEL_ID && !(ORCHESTRATION_FAKE_MODEL_IDS as readonly string[]).includes(request.modelId)) {
        yield { type: "error", code: "NOT_FOUND", message: `fake model ${request.modelId.slice(0, 64)} does not exist`, retryable: false, retryAfterMs: null };
        return;
      }
      try {
        const orchestration = orchestrationResponse(request);
        const projectScope = request.messages.some(m=>m.role==='system'&&m.content==='agentstudio.project-edit.v1') ? (()=>{
          const packet=JSON.parse(lastUserText(request.messages)) as {candidates:string[];activePath:string|null;instruction:string};
          const paths=PatchPath.array().max(256).parse(packet.candidates);
          const named=paths.find(path=>packet.instruction.includes(path));
          const path=named??(packet.activePath&&paths.includes(packet.activePath)?packet.activePath:paths[0]);
          if(!path)throw new DomainError('INVALID_MESSAGE','No candidate in project-scope test fixture.');
          return JSON.stringify({paths:[path]});
        })() : undefined;
        const response = allocationResponse(request) ?? projectScope ?? orchestration ?? reviewerResponse(request) ?? workflowResponse(request);
        if (response !== undefined) {
          // Fixed fixture delay makes concurrent provider calls observable; no production speed claim.
          if (orchestration !== undefined) await sleep(25, signal);
          for (let offset = 0; offset < response.length; offset += 128) {
            await sleep(0, signal);
            yield { type: "text_delta", text: response.slice(offset, offset + 128) };
          }
          if (signal.aborted) throw cancelled();
          yield { type: "finish", reason: "stop" };
          return;
        }
      } catch (error) {
        if (!isDomainError(error) || error.code === "CANCELLED") throw error;
        yield { type: "error", code: error.code, message: error.message, retryable: false, retryAfterMs: null };
        return;
      }
      const { mode, policyVersion } = runContextOf(request.messages);
      try {
        for await (const delta of source.stream({ text: lastUserText(request.messages), mode, policyVersion }, signal)) {
          yield { type: "text_delta", text: delta };
        }
      } catch (e) {
        if (!isDomainError(e) || e.code === "CANCELLED") throw e;
        yield { type: "error", code: e.code, message: e.message, retryable: false, retryAfterMs: null };
        return;
      }
      if (signal.aborted) throw cancelled();
      yield { type: "finish", reason: "stop" };
    },
  };
}
