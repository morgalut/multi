import { describe, expect, it } from "vitest";
import { ReviewerScope, ReviewerRuntimeMethods, ReviewerModelOutput } from "../src/reviewer.js";
const id = "00000000-0000-4000-8000-000000000001";
const files = { kind: "files", paths: ["a.ts"], patchRevisionId: null, selection: null };
describe("read-only reviewer contracts", () => {
  it("rejects ambiguous scope, duplicate paths and selection escape", () => {
    expect(ReviewerScope.safeParse(files).success).toBe(true);
    for (const scope of [{ ...files, paths: ["a.ts", "a.ts"] }, { ...files, kind: "patch" }, { ...files, kind: "selection" }, { ...files, kind: "selection", selection: { path: "other.ts", startLine: 1, endLine: 2 } }, { ...files, kind: "selection", selection: { path: "a.ts", startLine: 2, endLine: 1 } }]) expect(ReviewerScope.safeParse(scope).success).toBe(false);
  });
  it("requires expected model identity, explicit scope and bounded review budgets", () => {
    const input = { sessionId: id, expectedModelDigest: "a".repeat(64), scope: files, includeModel: false, budget: { maxContextBytes: 32768, maxOutputTokens: 4096, timeoutMs: 30000 }, parentReviewId: null };
    expect(ReviewerRuntimeMethods["reviewer.start"].params.safeParse(input).success).toBe(true);
    expect(ReviewerRuntimeMethods["reviewer.start"].params.safeParse({ ...input, expectedModelDigest: undefined }).success).toBe(false);
    expect(ReviewerRuntimeMethods["reviewer.start"].params.safeParse({ ...input, budget: { ...input.budget, maxContextBytes: 100000 } }).success).toBe(false);
    expect(ReviewerModelOutput.safeParse({ findings: [], execute: "untrusted command" }).success).toBe(false);
  });
  it("human dispositions cannot inject verification, authority or automatic memory promotion", () => {
    const input = { sessionId: id, findingId: id, expectedFingerprint: "b".repeat(64), disposition: "accepted", reason: "Human assessed the evidence", resolutionReviewId: null };
    expect(ReviewerRuntimeMethods["reviewer.disposition"].params.safeParse(input).success).toBe(true);
    expect(ReviewerRuntimeMethods["reviewer.disposition"].params.safeParse({ ...input, verification: "reproduced" }).success).toBe(false);
    expect(ReviewerRuntimeMethods["reviewer.memoryPolicy"].result.safeParse({ automaticPromotion: true, promotionSupported: true, eligibleVerification: ["reproduced"], reason: "model requested" }).success).toBe(false);
  });
});
