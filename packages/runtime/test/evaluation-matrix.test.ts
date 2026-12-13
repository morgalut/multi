import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { runEvaluation, deterministicProjection, STRATEGIES } from "../../../workers/eval/runner.mjs";
it("runs the actual scheduler/cache/retrieval/reviewer primitives under matched seeded strategy budgets", async () => {
  const before = readFileSync(new URL("../../../fixtures/evaluation/matrix-cases.json", import.meta.url), "utf8");
  const report = await runEvaluation({ seed: 1101, repeats: 2 });
  expect(report.strategies.map(s => s.strategy)).toEqual(STRATEGIES);
  expect(report.rows).toHaveLength(5 * 6 * 2);
  expect(new Set(report.rows.map(r => JSON.stringify(r.budget))).size).toBe(1);
  expect(report.rows.every(r => r.calls <= r.budget.maxCalls && r.inputTokens === null && r.costMicroUsd === null)).toBe(true);
  expect(report.rows.filter(r => !r.primaryUnavailable).every(r => r.exactProposalCorrect)).toBe(true);
  expect(report.rows.filter(r => r.primaryUnavailable && r.strategy === "escalation").every(r => r.exactProposalCorrect)).toBe(true);
  expect(report.rows.filter(r => r.primaryUnavailable && r.strategy !== "escalation").every(r => !r.exactProposalCorrect)).toBe(true);
  expect(report.rows.filter(r => r.strategy === "shared-context").every(r => r.sourceReads === 2 && r.workspaceChecks === 4)).toBe(true);
  expect(report.rows.filter(r => r.strategy !== "shared-context").every(r => r.sourceReads === 8 && r.workspaceChecks === 4)).toBe(true);
  expect(report.rows.filter(r => r.strategy === "parallel" && !r.primaryUnavailable).every(r => r.peakConcurrency === 2)).toBe(true);
  expect(report.reviewer).toMatchObject({ cases: 8, truePositives: 4, falsePositives: 0, falseNegatives: 0, trueNegatives: 4 });
  expect(report.retrieval.splits.every(s => s.meanExpectedPathRecall === 1)).toBe(true);
  expect(report.liveCalls).toBe(0); expect(report.recommendedProductionModel).toBeNull(); expect(report.sourceLabelsPassedToInference).toBe(false);
  expect(readFileSync(new URL("../../../fixtures/evaluation/matrix-cases.json", import.meta.url), "utf8")).toBe(before);
  writeFileSync("/tmp/agentstudio-stage11-evaluation.json", JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
});
it("repeats seeded observable outputs without claiming deterministic wall-clock or memory readings", async () => {
  const a = await runEvaluation({ seed: 1102, repeats: 1 }), b = await runEvaluation({ seed: 1102, repeats: 1 });
  expect(deterministicProjection(a)).toEqual(deterministicProjection(b));
  expect(a.strategies.every(s => s.p95Ms >= s.p50Ms && s.samples > 0)).toBe(true);
});
