import { describe, expect, it, vi } from "vitest";
import { requireOrchestrator, promptOrchestrationConfig, assertOrchestrationApproval, formatOrchestrationCost, formatOrchestrationLedger } from "../../src/orchestration/controls.js";
import { createHash } from "node:crypto";
import { canonicalJson } from "@agent-studio/contracts";
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
describe("orchestration UI authority", () => {
  it("requires active ORCHESTRATOR even in Auto", () => {
    expect(() => requireOrchestrator({ mode: "ORCHESTRATOR", status: "active" })).not.toThrow();
    for (const mode of ["PLAN", "CODE", "REVIEWER"]) expect(() => requireOrchestrator({ mode, status: "active" })).toThrow("ORCHESTRATOR");
    expect(() => requireOrchestrator({ mode: "ORCHESTRATOR", status: "closed" })).toThrow();
  });
  it("pins scope and editor state before the configuration prompt", async () => {
    let generation = 1; const create = vi.fn();
    const context = { assertCurrent() {}, editorDigest: () => String(generation) };
    await expect(promptOrchestrationConfig(context, async () => { generation++; return "{}"; }, create)).rejects.toThrow("editor");
    expect(create).not.toHaveBeenCalled();
  });
  it("never adopts a changed runtime/model context after a prompt", async () => {
    let stale = false; const create = vi.fn();
    const context = { assertCurrent() { if (stale) throw new Error("changed"); }, editorDigest: () => "fixed" };
    await expect(promptOrchestrationConfig(context, async () => { stale = true; return "{}"; }, create)).rejects.toThrow("changed");
    expect(create).not.toHaveBeenCalled();
  });
  it("retains the original editor pin during asynchronous model resolution", async () => {
    let version = "original"; const dispatch = vi.fn();
    await expect(promptOrchestrationConfig({ assertCurrent() {}, editorDigest: () => version }, async () => "{}", async (_value, pinned) => {
      await Promise.resolve(); version = "changed"; pinned.assertCurrent(); dispatch();
    })).rejects.toThrow("editor");
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("does not dispatch a dismissed configuration", async () => {
    const create = vi.fn();
    expect(await promptOrchestrationConfig({ assertCurrent() {}, editorDigest: () => "fixed" }, async () => undefined, create)).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
  it("binds exact approval request to displayed phase, run and plan", () => {
    const session = { id: "session", workspaceId: "workspace", mode: "ORCHESTRATOR", policyVersion: 2 };
    const plan = { id: "run", sessionId: "session", workspaceId: "workspace", baseManifestHash: "base" };
    const run = { plan, planDigest: hash(plan), editsDigest: "edits" };
    const request = { sessionId: session.id, workspaceId: session.workspaceId, runId: plan.id, planDigest: run.planDigest, editsDigest: null, phase: "plan", mode: session.mode, policyVersion: session.policyVersion, expiresAt: Date.now() + 60000 };
    expect(() => assertOrchestrationApproval(session, run, request, hash(request), "plan")).not.toThrow();
    for (const changed of [{ ...request, phase: "edits" }, { ...request, runId: "other" }, { ...request, planDigest: "other" }, { ...request, expiresAt: 0 }, { ...request, policyVersion: 3 }]) expect(() => assertOrchestrationApproval(session, run, changed, hash(changed), "plan")).toThrow();
    expect(() => assertOrchestrationApproval(session, run, request, "forged", "plan")).toThrow();
  });
  it("does not label retained unknown allowances as actual known spend", () => {
    const shown = formatOrchestrationLedger({ calls: 3, unknownCalls: 3, reservedTokens: 0, chargedTokens: 10000, reservedCostMicroUsd: 0, chargedCostMicroUsd: 300000 }, 6);
    expect(shown).toContain("Actual cost unknown");
    expect(shown).toContain("charged allowance 300000 microUSD");
    expect(shown).toContain("includes retained unknown estimates");
    expect(shown).not.toContain("known subtotal");
  });
  it("keeps unknown money distinct from zero", () => {
    expect(formatOrchestrationCost(null)).toBe("unknown");
    expect(formatOrchestrationCost(0)).toBe("0 microUSD");
  });
});
