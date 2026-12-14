import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  Event,
  EventPayload,
  ExecutionPolicy,
  MODE_CAPABILITIES,
  Mode,
  NativeMethods,
  RpcError,
  RuntimeMethods,
  RuntimeNotifications,
  Session,
} from "../src/index.js";

const SID = "3f1c2b4a-8d9e-4f00-a123-456789abcdef";
const RUN = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f12345678";
const TRACE = "0b1c2d3e-4f50-4617-8899-aabbccddeeff";
const EID = "11111111-2222-4333-8444-555555555555";
const TS = "2026-12-08T10:15:30.123Z";

const session: Session = {
  id: SID,
  workspaceId: "ws-1",
  mode: "PLAN",
  policy: "MANUAL",
  policyVersion: 0,
  status: "active",
  createdAt: TS,
};

const event = { id: EID, sessionId: SID, seq: 1, traceId: TRACE, timestamp: TS, payload: { kind: "chat.user_message", runId: RUN, text: "hi" } };

describe("Session", () => {
  it("accepts a valid session", () => expect(Session.safeParse(session).success).toBe(true));
  it.each([
    ["unknown field", { ...session, admin: true }],
    ["non-uuid id", { ...session, id: "abc" }],
    ["empty workspaceId", { ...session, workspaceId: "" }],
    ["workspaceId too long", { ...session, workspaceId: "w".repeat(257) }],
    ["unknown mode", { ...session, mode: "ADMIN" }],
    ["unknown policy", { ...session, policy: "YOLO" }],
    ["negative policyVersion", { ...session, policyVersion: -1 }],
    ["fractional policyVersion", { ...session, policyVersion: 1.5 }],
    ["unknown status", { ...session, status: "deleted" }],
    ["timestamp with offset", { ...session, createdAt: "2026-12-08T10:15:30+02:00" }],
    ["timestamp without zone", { ...session, createdAt: "2026-12-08T10:15:30" }],
    ["date only", { ...session, createdAt: "2026-12-08" }],
    ["missing createdAt", Object.fromEntries(Object.entries(session).filter(([k]) => k !== "createdAt"))],
  ])("rejects %s", (_n, input) => expect(Session.safeParse(input).success).toBe(false));
});

describe("Event", () => {
  it("accepts a valid event, with and without parentEventId", () => {
    expect(Event.safeParse(event).success).toBe(true);
    expect(Event.safeParse({ ...event, parentEventId: EID }).success).toBe(true);
  });
  it.each([
    ["unknown top-level field", { ...event, extra: 1 }],
    ["unknown payload field", { ...event, payload: { ...event.payload, extra: 1 } }],
    ["seq 0", { ...event, seq: 0 }],
    ["negative seq", { ...event, seq: -3 }],
    ["fractional seq", { ...event, seq: 1.5 }],
    ["string seq", { ...event, seq: "1" }],
    ["non-UTC timestamp", { ...event, timestamp: "2026-12-08T10:15:30-05:00" }],
    ["non-ISO timestamp", { ...event, timestamp: "Tue, 08 Dec 2026 10:15:30 GMT" }],
    ["bad parentEventId", { ...event, parentEventId: "nope" }],
    ["unknown payload kind", { ...event, payload: { kind: "shell.exec", cmd: "ls" } }],
  ])("rejects %s", (_n, input) => expect(Event.safeParse(input).success).toBe(false));
});

describe("EventPayload", () => {
  const BINDING = {
    connectionId: "6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f", modelId: "fake-1", providerKind: "fake" as const,
    capabilityVersion: "a".repeat(64), billing: "local" as const, dataPolicy: "local_only" as const, fallback: null,
  };
  const TOOLCALL = {
    id: RUN, sessionId: RUN, runId: RUN, serverId: RUN, namespacedToolId: "mcp__fake__echo", schemaHash: "c".repeat(64),
    argumentsDigest: "d".repeat(64), classification: "unknown" as const, mode: "CODE" as const, policyVersion: 0, expiresAt: 1,
  };
  const valid: EventPayload[] = [
    { kind: "harness.compatibility_checked", harness: "codex_app_server", productionEnabled: false, reasons: ["HOST_LAUNCH_NOT_IMPLEMENTED"], referenceProtocol: "codex-cli 0.175.0 / app-server v2" },
    { kind: "context.indexed", snapshotId: RUN, snapshotDigest: "a".repeat(64), fileCount: 1, evidenceCount: 2 },
    { kind: "context.prepared", snapshotId: RUN, snapshotDigest: "a".repeat(64), model: BINDING, paths: ["src/a.ts"], reusedSnapshot: false, coalescedReads: 0, cacheHits: 0, sourceLoads: 1 },
    { kind: "context.cache_cleared", invalidatedReads: 1 },
    { kind: "context.refused", operation: "context.pack", code: "BUDGET_EXCEEDED" },
    { kind: "context.chat_refused", code: "STALE_BASE" },
    { kind: "context.chat_prepared", inferenceId: RUN, purpose: "chat", referenceId: RUN, model: BINDING, modelDigest: "a".repeat(64), packetDigest: "b".repeat(64), messagesDigest: "c".repeat(64), inputBytes: 100, maxInputBytes: 1024, outputTokens: 32, modelContextTokens: null, status: "ready", components: ["files"], files: [] },
    { kind: "context.queried", snapshotId: RUN, queryDigest: "a".repeat(64), packDigest: null, itemCount: 1 },
    { kind: "context.packed", snapshotId: RUN, packDigest: "a".repeat(64), model: BINDING, inputBytes: 10, estimatedInputTokens: 10, budget: { maxContextTokens: 8192, reservedOutputTokens: 1024, reservedSystemTokens: 1024, maxBytes: 4096, maxItems: 4 }, requiredIds: ["feedback"], decisions: [] },
    { kind: "context.dispatch_prepared", inferenceId: RUN, purpose: "workflow.plan", referenceId: RUN, model: BINDING, modelDigest: "a".repeat(64), packetDigest: "b".repeat(64), messagesDigest: "c".repeat(64), inputBytes: 100, maxInputBytes: 1024, outputTokens: 32, modelContextTokens: null, status: "ready", components: ["files"], files: [] },
    { kind: "orchestrator.changed", runId: RUN, taskId: null, change: "running" },
    { kind: "orchestrator.model_result", runId: RUN, taskId: "writer-a", inferenceId: RUN, phase: "worker", model: BINDING, usage: { inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "local" }, finishReason: "stop" },
    { kind: "reviewer.changed", reviewId: RUN, findingId: null, change: "completed" },
    { kind: "reviewer.disposition", reviewId: RUN, findingId: RUN, fingerprint: "a".repeat(64), previousLifecycle: "open", lifecycle: "accepted", verification: "supported", reason: "Human retained the evidence", resolutionReviewId: null },
    { kind: "reviewer.model_result", runId: RUN, reviewId: RUN, model: BINDING, usage: { inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "local" }, finishReason: "stop" },
    { kind: "reviewer.correction_linked", reviewId: RUN, findingId: RUN, planRevisionId: RUN, planDigest: "a".repeat(64) },
    { kind: "session.created", session },
    { kind: "session.mode_changed", from: "PLAN", to: "CODE", policyVersion: 1 },
    { kind: "session.policy_changed", from: "MANUAL", to: "AUTO", policyVersion: 2 },
    { kind: "chat.user_message", runId: RUN, text: "hello" },
    { kind: "model.stream_started", runId: RUN, providerId: "fake", modelId: "fake-1", mode: "CODE", policyVersion: 0 },
    { kind: "model.text_delta", runId: RUN, index: 0, text: "x" },
    { kind: "model.stream_finished", runId: RUN, outputChars: 10 },
    { kind: "model.stream_cancelled", runId: RUN },
    { kind: "model.stream_failed", runId: RUN, code: "PROVIDER_UNAVAILABLE", message: "down" },
    { kind: "log", level: "info", message: "m" },
    { kind: "patch.review_changed", revisionId: RUN, patchDigest: "a".repeat(64), change: "captured", commentId: null },
    { kind: "workflow.changed", planRevisionId: RUN, taskId: null, state: "proposed", digest: "a".repeat(64) },
    { kind: "workflow.model_result", runId: RUN, planRevisionId: RUN, taskId: RUN, phase: "code", model: BINDING, usage: { inputTokens: null, outputTokens: null, costMicroUsd: null, billing: "local" }, finishReason: "stop" },
    { kind: "workflow.decision", planRevisionId: RUN, taskId: RUN, phase: "edits", requestDigest: "a".repeat(64), editsDigest: "b".repeat(64), decision: "approve", policyVersion: 1 },
    { kind: "mcp.server_status", serverId: RUN, status: { serverId: RUN, state: "connected", protocolVersion: "2025-11-25", serverInfo: { name: "fake", version: "1" }, lastError: null } },
    { kind: "mcp.tools_changed", serverId: RUN, added: ["mcp__fake__echo"], removed: [], schemaChanged: [] },
    { kind: "mcp.tool_call_pending", runId: RUN, toolCallId: "c1", request: TOOLCALL, requestDigest: "b".repeat(64), argumentsJson: "{}" },
    { kind: "mcp.tool_call_decided", runId: RUN, toolCallId: "c1", decision: "approved", reason: null },
    { kind: "mcp.tool_call_result", runId: RUN, toolCallId: "c1", namespacedToolId: "mcp__fake__echo", outcome: "ok", contentText: "hi", cached: false, durationMs: 3 },
    { kind: "mcp.server_request_denied", serverId: RUN, method: "sampling/createMessage" },
    { kind: "mcp.oauth_required", serverId: RUN, authorizationUrl: "https://auth.example/authorize" },
    { kind: "session.model_changed", from: null, to: BINDING },
    { kind: "model.run_bound", runId: RUN, binding: BINDING, usedFallback: false, fallbackReason: null },
    { kind: "model.tool_request", runId: RUN, toolCallId: "call_1", name: "read_file", argumentsJson: "{\"path\":", valid: false, error: "unterminated JSON" },
    { kind: "model.usage", runId: RUN, usage: { inputTokens: 12, outputTokens: null, costMicroUsd: null, billing: "unknown" } },
    { kind: "model.finish_reason", runId: RUN, reason: "stop" },
    { kind: "model.retry", runId: RUN, attempt: 1, delayMs: 500, code: "RATE_LIMITED" },
  ];
  it.each(valid.map((p) => [p.kind, p] as const))("accepts %s", (_k, p) => expect(EventPayload.safeParse(p).success).toBe(true));

  it("covers every payload kind", () => {
    expect(new Set(valid.map((p) => p.kind)).size).toBe(EventPayload.options.length);
  });

  it("rejects an unknown field on every kind", () => {
    for (const p of valid) expect(EventPayload.safeParse({ ...p, extra: true }).success).toBe(false);
  });

  it.each([
    ["missing kind", { runId: RUN, text: "x" }],
    ["nested invalid session", { kind: "session.created", session: { ...session, extra: 1 } }],
    ["bad mode", { kind: "session.mode_changed", from: "PLAN", to: "ROOT", policyVersion: 1 }],
    ["negative text_delta index", { kind: "model.text_delta", runId: RUN, index: -1, text: "x" }],
    ["text over 16 KiB", { kind: "chat.user_message", runId: RUN, text: "a".repeat(16 * 1024 + 1) }],
    ["unknown error code", { kind: "model.stream_failed", runId: RUN, code: "OOPS", message: "m" }],
    ["unknown log level", { kind: "log", level: "trace", message: "m" }],
    ["providerId too long", { kind: "model.stream_started", runId: RUN, providerId: "p".repeat(129), modelId: "m", mode: "CODE", policyVersion: 0 }],
  ])("rejects %s", (_n, input) => expect(EventPayload.safeParse(input).success).toBe(false));
});

describe("MODE_CAPABILITIES", () => {
  it("defines exactly the four modes", () => {
    expect(Object.keys(MODE_CAPABILITIES).sort()).toEqual([...Mode.options].sort());
  });
  it("never allows writing original source", () => {
    for (const m of Mode.options) expect(MODE_CAPABILITIES[m].writeOriginal).toBe(false);
  });
  it("PLAN and REVIEWER cannot write scratch; CODE and ORCHESTRATOR can", () => {
    expect(MODE_CAPABILITIES.PLAN.writeScratch).toBe(false);
    expect(MODE_CAPABILITIES.REVIEWER.writeScratch).toBe(false);
    expect(MODE_CAPABILITIES.CODE.writeScratch).toBe(true);
    expect(MODE_CAPABILITIES.ORCHESTRATOR.writeScratch).toBe(true);
  });
  it("only ORCHESTRATOR delegates", () => {
    for (const m of Mode.options) expect(MODE_CAPABILITIES[m].delegateTasks).toBe(m === "ORCHESTRATOR");
  });
  it("is deeply frozen and cannot be mutated at runtime", () => {
    expect(Object.isFrozen(MODE_CAPABILITIES)).toBe(true);
    for (const m of Mode.options) expect(Object.isFrozen(MODE_CAPABILITIES[m])).toBe(true);
    // ES modules run in strict mode: assignment to a frozen property throws.
    expect(() => {
      (MODE_CAPABILITIES.PLAN as { writeScratch: boolean }).writeScratch = true;
    }).toThrow(TypeError);
    expect(() => {
      (MODE_CAPABILITIES as Record<string, unknown>).ROOT = {};
    }).toThrow(TypeError);
    expect(MODE_CAPABILITIES.PLAN.writeScratch).toBe(false);
  });
  it("execution policy is a separate enum", () => {
    expect([...ExecutionPolicy.options].sort()).toEqual(["AUTO", "MANUAL"]);
    for (const p of ExecutionPolicy.options) expect(Mode.safeParse(p).success).toBe(false);
  });
});

describe("RuntimeMethods params", () => {
  const valid: { [M in keyof typeof RuntimeMethods]: unknown } = {
    "session.create": { workspaceId: "ws", mode: "CODE", policy: "AUTO" },
    "session.get": { sessionId: SID },
    "session.list": { workspaceId: "ws" },
    "session.setMode": { sessionId: SID, mode: "REVIEWER", expectedPolicyVersion: 3 },
    "session.setPolicy": { sessionId: SID, policy: "MANUAL", expectedPolicyVersion: 0 },
    "chat.send": { sessionId: SID, text: "hi" },
    "chat.cancel": { sessionId: SID, runId: RUN },
    "events.replay": { sessionId: SID, afterSeq: 0, limit: 100 },
  };
  const invalid: [keyof typeof RuntimeMethods, unknown][] = [
    ["session.create", { workspaceId: "", mode: "CODE", policy: "AUTO" }],
    ["session.create", { workspaceId: "ws", mode: "CODE", policy: "AUTO", writeOriginal: true }],
    ["session.get", { sessionId: "x" }],
    ["session.list", {}],
    ["session.setMode", { sessionId: SID, mode: "REVIEWER" }],
    ["session.setPolicy", { sessionId: SID, policy: "MANUAL", expectedPolicyVersion: -1 }],
    ["chat.send", { sessionId: SID, text: "" }],
    ["chat.send", { sessionId: SID, text: "a".repeat(16 * 1024 + 1) }],
    ["chat.cancel", { sessionId: SID }],
    ["events.replay", { sessionId: SID, afterSeq: 0, limit: 0 }],
    ["events.replay", { sessionId: SID, afterSeq: 0, limit: 1001 }],
    ["events.replay", { sessionId: SID, afterSeq: -1, limit: 1 }],
  ];

  it("has a valid sample for every method", () => {
    expect(Object.keys(valid).sort()).toEqual(Object.keys(RuntimeMethods).sort());
  });
  it.each(Object.entries(valid))("accepts %s", (m, p) => {
    expect(RuntimeMethods[m as keyof typeof RuntimeMethods].params.safeParse(p).success).toBe(true);
  });
  it.each(invalid.map(([m, p], i) => [`${m} #${i}`, m, p] as const))("rejects %s", (_n, m, p) => {
    expect(RuntimeMethods[m].params.safeParse(p).success).toBe(false);
  });
  it("results validate representative values", () => {
    expect(RuntimeMethods["session.get"].result.safeParse(session).success).toBe(true);
    expect(RuntimeMethods["chat.send"].result.safeParse({ runId: RUN }).success).toBe(true);
    expect(RuntimeMethods["events.replay"].result.safeParse([event]).success).toBe(true);
    expect(RuntimeNotifications["event.appended"].safeParse({ event }).success).toBe(true);
    expect(RuntimeNotifications["event.appended"].safeParse({ event, extra: 1 }).success).toBe(false);
  });
});

describe("NativeMethods", () => {
  it("Stage 01 broker exposes only capabilities and is never a strict executor", () => {
    expect(Object.keys(NativeMethods)).toEqual(["broker.capabilities"]);
    const m = NativeMethods["broker.capabilities"];
    expect(m.params.safeParse({}).success).toBe(true);
    expect(m.params.safeParse({ cmd: "ls" }).success).toBe(false);
    expect(m.result.safeParse({ fake: true, strictExecution: false, reason: "fake broker" }).success).toBe(true);
    expect(m.result.safeParse({ fake: true, strictExecution: true, reason: "x" }).success).toBe(false);
  });
});

describe("ErrorCode", () => {
  const DESIGN_3_1 = [
    "POLICY_DENIED",
    "APPROVAL_REQUIRED",
    "STALE_BASE",
    "CONFLICT",
    "UNSUPPORTED_ISOLATION",
    "BUDGET_EXCEEDED",
    "UNKNOWN_OUTCOME",
    "PROVIDER_UNAVAILABLE",
    "CANCELLED",
  ];
  it("contains all nine DESIGN §3.1 codes", () => {
    expect(DESIGN_3_1).toHaveLength(9);
    for (const c of DESIGN_3_1) expect(ErrorCode.options).toContain(c);
  });
  it("has no duplicates", () => {
    expect(new Set(ErrorCode.options).size).toBe(ErrorCode.options.length);
  });
  it("RpcError is strict and bounded", () => {
    expect(RpcError.safeParse({ code: "CANCELLED", message: "x" }).success).toBe(true);
    expect(RpcError.safeParse({ code: "CANCELLED", message: "x", stack: "..." }).success).toBe(false);
    expect(RpcError.safeParse({ code: "CANCELLED", message: "x".repeat(4097) }).success).toBe(false);
  });
});
