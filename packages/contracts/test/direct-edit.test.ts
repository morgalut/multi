import { describe, expect, it } from "vitest";
import { DIRECT_EDIT_PROTOCOL_VERSION, DirectEditRuntimeMethods, PROJECT_CONTEXT_PROTOCOL_VERSION, WorkflowPlanView, WorkflowRuntimeMethods, WorkflowTask } from "../src/index.js";

const params = {
  sessionId: "00000000-0000-4000-8000-000000000001",
  expectedModelDigest: "a".repeat(64),
  instruction: "Rename greet to welcome in src/a.ts",
  scope: ["src/a.ts"],
  acceptance: ["Only src/a.ts changes"],
  budget: { maxOutputTokens: 1024, maxContextBytes: 8192, timeoutMs: 30000, maxEdits: 4, maxRounds: 1 },
};
const prepare = DirectEditRuntimeMethods["workflow.edit.prepare"];

describe("v14 direct-edit preparation contract", () => {
  it("is an additive v14 method; the frozen v6 workflow map is unchanged", () => {
    expect(DIRECT_EDIT_PROTOCOL_VERSION).toBe(14);
    expect(DIRECT_EDIT_PROTOCOL_VERSION).toBeGreaterThan(PROJECT_CONTEXT_PROTOCOL_VERSION);
    expect(Object.keys(DirectEditRuntimeMethods)).toEqual(["workflow.edit.prepare", "workflow.edit.request", "workflow.edit.get"]);
    for (const name of Object.keys(DirectEditRuntimeMethods)) expect(Object.hasOwn(WorkflowRuntimeMethods, name)).toBe(false);
    expect(prepare.result).toBe(WorkflowPlanView);
  });
  it("accepts a bounded single-round user-authored request", () => {
    expect(prepare.params.parse(params)).toEqual(params);
  });
  it("refuses parents, extra fields, multi-round budgets and out-of-bounds scope", () => {
    for (const bad of [
      { ...params, parentPlanId: null },
      { ...params, parentRevisionId: null },
      { ...params, trusted: true },
      { ...params, budget: { ...params.budget, maxRounds: 2 } },
      { ...params, budget: { ...params.budget, extra: 1 } },
      { ...params, scope: [] },
      { ...params, scope: Array.from({ length: 9 }, (_, i) => `f${i}.ts`) },
      { ...params, scope: ["../escape.ts"] },
      { ...params, instruction: "" },
      { ...params, acceptance: [] },
    ]) expect(prepare.params.safeParse(bad).success).toBe(false);
  });
});

const request = DirectEditRuntimeMethods["workflow.edit.request"], get = DirectEditRuntimeMethods["workflow.edit.get"];
const requestParams = { ...params, requestId: "00000000-0000-4000-8000-0000000000e1", verification: "required" };
describe("v14 direct-edit request/get contract (required verification only)", () => {
  it("accepts only an explicit required verification and a caller idempotency key", () => {
    expect(request.params.parse(requestParams)).toEqual(requestParams);
    for (const bad of [
      { ...requestParams, verification: "optional" }, { ...requestParams, verification: "none" }, { ...requestParams, verification: undefined },
      { ...requestParams, requestId: "not-a-uuid" }, { ...requestParams, planRevisionId: requestParams.requestId }, { ...requestParams, taskId: requestParams.requestId },
      { ...requestParams, budget: { ...params.budget, maxRounds: 2 } }, { ...requestParams, mode: "CODE" }, { ...requestParams, parentPlanId: null },
    ]) expect(request.params.safeParse(bad).success).toBe(false);
  });
  it("returns the existing plan/task shapes; get is read-only by request id and may report nothing", () => {
    expect(request.result.shape.plan).toBe(WorkflowPlanView);
    expect(request.result.shape.task).toBe(WorkflowTask);
    expect(get.params.parse({ sessionId: params.sessionId, requestId: requestParams.requestId })).toEqual({ sessionId: params.sessionId, requestId: requestParams.requestId });
    expect(get.params.safeParse({ sessionId: params.sessionId, requestId: requestParams.requestId, taskId: requestParams.requestId }).success).toBe(false);
    expect(get.result.safeParse(null).success).toBe(true);
  });
});
