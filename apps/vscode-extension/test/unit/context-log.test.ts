import { expect, it } from "vitest";
import { contextNotice } from "../../src/context/format.js";
import { buildTranscript } from "../../src/session-controller.js";
import type { Event, EventPayload } from "@agent-studio/contracts";
it("renders durable context decisions as bounded, plain metadata notices without source or query bodies", () => {
  const model = { connectionId: "00000000-0000-4000-8000-000000000001", modelId: "fake", providerKind: "fake", capabilityVersion: "a".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null } as const;
  const payload: EventPayload = { kind: "context.packed", snapshotId: model.connectionId, model, packDigest: "b".repeat(64), inputBytes: 1234, estimatedInputTokens: 1234, budget: { maxContextTokens: 16384, reservedOutputTokens: 4096, reservedSystemTokens: 2048, maxBytes: 8192, maxItems: 8 }, requiredIds: ["feedback-7"], decisions: [{ evidenceId: "c".repeat(64), path: "src/a.ts", startLine: 0, endLine: 3, status: "included", reason: "required" }, { evidenceId: "d".repeat(64), path: "src/b.ts", startLine: 4, endLine: 9, status: "omitted", reason: "budget" }] };
  const event: Event = { id: model.connectionId, sessionId: model.connectionId, traceId: model.connectionId, seq: 4, timestamp: "2026-12-10T00:00:00.000Z", payload };
  expect(buildTranscript([event])).toEqual([{ kind: "notice", key: "n-4", text: contextNotice(payload) }]);
  const text = contextNotice(payload)!; expect(text).toContain("Included src/a.ts:1–4 (required)"); expect(text).toContain("Omitted src/b.ts:5–10 (budget)"); expect(text).toContain("feedback-7"); expect(text).toContain("Preview only");
  const many = { ...payload, decisions: Array.from({ length: 64 }, () => ({ ...payload.decisions[0]!, path: "a".repeat(240) })) };
  expect(contextNotice(many)!.length).toBeLessThanOrEqual(4096); expect(contextNotice(many)).toContain("58 more decisions");
  const dispatch: EventPayload = { kind: "context.dispatch_prepared", inferenceId: model.connectionId, purpose: "workflow.code", referenceId: model.connectionId, model: { ...model, modelId: "m".repeat(128) }, modelDigest: "a".repeat(64), packetDigest: "b".repeat(64), messagesDigest: "c".repeat(64), inputBytes: 3000, maxInputBytes: 4000, outputTokens: 1000, modelContextTokens: null, status: "ready", components: Array.from({ length: 32 }, () => "k".repeat(64)), files: Array.from({ length: 16 }, () => ({ path: "p".repeat(240), fileHash: "a".repeat(64), contentHash: "b".repeat(64), startLine: 0, endLine: 10 })) };
  expect(contextNotice(dispatch)!.length).toBeLessThanOrEqual(4096);
  expect(contextNotice({ kind: "context.refused", operation: "context.pack", code: "BUDGET_EXCEEDED" })).toContain("cannot be silently truncated");
});
