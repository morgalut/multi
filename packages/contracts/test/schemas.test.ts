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
  const valid: EventPayload[] = [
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
