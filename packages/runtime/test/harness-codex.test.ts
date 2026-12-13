import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { CodexTranscript, harnessPin, codexThreadParams, codexTurnParams, verifyCodexThread, classifyCodexFailure, inspectCodexAuxiliary, reconcileCodexTerminal } from "../src/models/harnesses/codex.js";
const binding = { sessionId: "00000000-0000-4000-8000-000000000001", workspaceId: "fixture", mode: "PLAN" as const, policy: "MANUAL" as const, policyVersion: 0, modelId: "fixture-model", modelDigest: "a".repeat(64), scopeDigest: "b".repeat(64), contextDigest: "c".repeat(64), scratchRoot: "/scratch/fixture", threadId: "thread-1", turnId: "turn-1", billing: "subscription" as const };
const item = { type: "agentMessage", id: "answer-1", text: "hello", phase: "final_answer" };
const note = (method: string, params: object) => ({ method, params });
function start() { const t = new CodexTranscript(binding, () => harnessPin(binding)); t.accept(note("turn/started", { threadId: binding.threadId, turn: { id: binding.turnId, status: "inProgress", items: [] } })); return t; }
const scoped = { threadId: binding.threadId, turnId: binding.turnId };
it("requires a complete scoped history page before reconciling a terminal summary", () => {
  const summary = note("turn/completed", { threadId: binding.threadId, turn: { id: binding.turnId, status: "completed", error: null, itemsView: "summary", items: [item] } });
  const full = { id: binding.turnId, status: "completed", error: null, itemsView: "full", items: [item] };
  const page = { data: [full], nextCursor: null };
  const t = start(); t.accept(note("item/started", { ...scoped, item: { ...item, text: "" } })); t.accept(note("item/completed", { ...scoped, item }));
  expect(t.accept(reconcileCodexTerminal(summary, page, binding)).events.at(-1)).toMatchObject({ type: "finish" });
  for (const bad of [{ ...page, nextCursor: "more" }, { data: [{ ...full, id: "another" }], nextCursor: null }, { data: [{ ...full, status: "failed" }], nextCursor: null }, { data: [{ ...full, itemsView: "summary" }], nextCursor: null }, { data: [{ ...full, items: [{ ...item, text: "altered" }] }], nextCursor: null }]) expect(() => reconcileCodexTerminal(summary, bad, binding)).toThrow();
});
it("validates pinned startup metadata without logging host/account identifiers or weakening native isolation", () => {
  expect(inspectCodexAuxiliary({ method: "remoteControl/status/changed", params: { status: "disabled", serverName: "private-host", installationId: "private-id", environmentId: null } }, true)).toEqual({ kind: "remote_control_disabled" });
  expect(() => inspectCodexAuxiliary({ method: "remoteControl/status/changed", params: { status: "enabled" } }, true)).toThrow();
  expect(inspectCodexAuxiliary({ method: "item/commandExecution/started", params: {} }, true)).toBeNull();
  expect(() => inspectCodexAuxiliary({ method: "configWarning", params: { summary: "permission setting ignored", details: null } }, true)).toThrow();
  expect(() => inspectCodexAuxiliary({ method: "warning", params: { threadId: binding.threadId, message: "permission setting ignored" } }, true, binding.threadId)).toThrow();
  expect(inspectCodexAuxiliary({ method: "account/rateLimits/updated", params: { rateLimits: null } }, true)).toEqual({ kind: "reported_limits_unverified" });
});
it("pins per-thread/per-turn safety settings and refuses altered model/cwd/approval settings", () => {
  expect(codexThreadParams(binding)).toMatchObject({ model: binding.modelId, cwd: binding.scratchRoot, sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user", ephemeral: true });
  const response = { thread: { id: binding.threadId }, model: binding.modelId, cwd: binding.scratchRoot, approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, instructionSources: [] };
  expect(verifyCodexThread(response, binding)).toBe(binding.threadId);
  for (const change of [{ model: "fallback" }, { cwd: "/original" }, { approvalsReviewer: "auto_review" }, { sandbox: { type: "dangerFullAccess" } }, { instructionSources: ["/outside/instructions"] }]) expect(() => verifyCodexThread({ ...response, ...change }, binding)).toThrow();
});
it("accepts pinned experimental response defaults but refuses expanded roots, named profiles or proactive agents", () => {
  const response = { thread: { id: binding.threadId }, model: binding.modelId, cwd: binding.scratchRoot, approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "readOnly", networkAccess: false }, instructionSources: [], runtimeWorkspaceRoots: [], activePermissionProfile: null, multiAgentMode: "explicitRequestOnly" };
  expect(verifyCodexThread(response, binding)).toBe(binding.threadId);
  for (const change of [{ runtimeWorkspaceRoots: ["/original"] }, { activePermissionProfile: { id: ":workspace" } }, { multiAgentMode: "proactive" }, { multiAgentMode: { custom: "arbitrary" } }]) expect(() => verifyCodexThread({ ...response, ...change }, binding)).toThrow();
});
it("normalizes public text and per-turn usage without treating subscription usage as free", () => {
  const measured = { ...binding, usageBaseline: { inputTokens: 99979, outputTokens: 99994 } };
  const t = new CodexTranscript(measured, () => harnessPin(measured)); t.accept(note("turn/started", { threadId: binding.threadId, turn: { id: binding.turnId, status: "inProgress", items: [] } })); t.accept(note("item/started", { ...scoped, item: { ...item, text: "" } }));
  expect(t.accept(note("item/agentMessage/delta", { ...scoped, itemId: item.id, delta: "hello" })).events).toEqual([{ type: "text_delta", text: "hello" }]);
  t.accept(note("thread/tokenUsage/updated", { ...scoped, tokenUsage: { last: { inputTokens: 7, outputTokens: 2 }, total: { inputTokens: 99999, outputTokens: 99999 } } }));
  t.accept(note("item/completed", { ...scoped, item }));
  expect(t.accept(note("turn/completed", { threadId: binding.threadId, turn: { id: binding.turnId, status: "completed", items: [item] } })).events).toEqual([{ type: "usage", inputTokens: 20, outputTokens: 5 }, { type: "finish", reason: "stop" }]);
  expect(t.summary()).toMatchObject({ state: "completed", billing: "subscription", costMicroUsd: null }); expect(() => t.accept(note("turn/completed", {}))).toThrow(); expect(t.summary().state).toBe("completed");
});
it.each(["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval", "account/chatgptAuthTokens/refresh"])("denies %s without exposing tokens or granting policy changes", method => {
  const t = start(), result = t.accept({ id: 42, method, params: { ...scoped, reason: "untrusted payload SECRET", command: "change original" } });
  expect(JSON.stringify(result)).not.toContain("SECRET"); expect(result.reply).toMatchObject({ id: 42 }); expect(result.events).toEqual([expect.objectContaining({ type: "error", code: "POLICY_DENIED", retryable: false })]); expect(t.summary().state).toBe("failed");
});
it("rejects hidden actions in final snapshots, unknown events, stale scope and premature EOF", () => {
  for (const method of ["rawResponseItem/completed", "item/unknownFutureEvent", "account/updated"]) { const t = start(); expect(() => t.accept(note(method, method === "account/updated" ? { authMode: null } : scoped))).toThrow(); }
  const hidden = start(); expect(() => hidden.accept(note("turn/completed", { threadId: binding.threadId, turn: { id: binding.turnId, status: "completed", items: [{ id: "hidden", type: "fileChange" }] } }))).toThrow();
  const stale = new CodexTranscript(binding, () => "changed"); expect(() => stale.accept(note("turn/started", {}))).toThrow(expect.objectContaining({ code: "STALE_BASE" }));
  const eof = start(); expect(() => eof.end()).toThrow(expect.objectContaining({ code: "UNKNOWN_OUTCOME" }));
});
it("cancellation sends only a scoped interrupt and waits for terminal evidence", () => {
  const t = start(); expect(t.interrupt()).toEqual({ method: "turn/interrupt", params: scoped }); expect(t.summary().state).toBe("cancelling");
  expect(t.accept(note("turn/completed", { threadId: binding.threadId, turn: { id: binding.turnId, status: "interrupted", items: [] } })).events).toEqual([expect.objectContaining({ type: "error", code: "CANCELLED", retryable: false })]);
});
it("maps expiry, quota, model and rate errors without fallback or raw provider messages", () => {
  expect(classifyCodexFailure("unauthorized")).toBe("CREDENTIAL_MISSING"); expect(classifyCodexFailure("usageLimitExceeded")).toBe("BUDGET_EXCEEDED"); expect(classifyCodexFailure("modelNotFound")).toBe("CAPABILITY_UNSUPPORTED"); expect(classifyCodexFailure("rateLimitExceeded")).toBe("RATE_LIMITED");
});

it("binds the exact complete context bytes before preparing a turn and never trims required input", () => {
  const input = "Complete required instruction, source, plan and unresolved feedback.";
  const pinned = { ...binding, contextDigest: createHash("sha256").update(input).digest("hex") };
  expect(codexTurnParams(pinned, input)).toMatchObject({ input: [{ type: "text", text: input }], sandboxPolicy: { type: "readOnly", networkAccess: false }, approvalsReviewer: "user" });
  expect(() => codexTurnParams(pinned, input + "changed")).toThrow(expect.objectContaining({ code: "STALE_BASE" }));
});
