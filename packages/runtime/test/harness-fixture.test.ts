import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { HarnessJsonlDecoder } from "../src/models/harnesses/jsonl.js";
import { CodexTranscript, harnessPin } from "../src/models/harnesses/codex.js";
const binding = { sessionId: "00000000-0000-4000-8000-000000000001", workspaceId: "fixture", mode: "PLAN" as const, policy: "MANUAL" as const, policyVersion: 0, modelId: "fixture-model", modelDigest: "a".repeat(64), scopeDigest: "b".repeat(64), contextDigest: "c".repeat(64), scratchRoot: "/scratch/fixture", threadId: "thread-1", turnId: "turn-1", billing: "subscription" as const };
it("replays authored reference wire fragments without launching a harness or claiming unknown per-turn usage", () => {
  const bytes = readFileSync(new URL("../../../fixtures/harnesses/codex-text-turn.jsonl", import.meta.url)), decoder = new HarnessJsonlDecoder(), turn = new CodexTranscript(binding, () => harnessPin(binding));
  const events = [];
  for (let offset = 0; offset < bytes.length; offset += 7) for (const message of decoder.push(bytes.subarray(offset, offset + 7))) events.push(...turn.accept(message).events);
  decoder.end(); turn.end(); expect(events).toContainEqual({ type: "text_delta", text: "Bounded fixture answer." }); expect(events).toContainEqual({ type: "usage", inputTokens: null, outputTokens: null }); expect(turn.summary()).toMatchObject({ state: "completed", costMicroUsd: null, billing: "subscription" });
});
