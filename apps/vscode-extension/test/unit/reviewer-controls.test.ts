import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { citationRange, confirmReviewerAction, correctionScopeDisclosure, promptReviewerScope, requireReviewer, scopePaths } from "../../src/diagnostics/controls.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
describe("read-only reviewer editor controls", () => {
  it("REVIEWER remains read-only in Manual and Auto and other modes cannot start review", () => {
    expect(() => requireReviewer({ mode: "REVIEWER", policy: "MANUAL", status: "active" })).not.toThrow();
    expect(() => requireReviewer({ mode: "REVIEWER", policy: "AUTO", status: "active" })).not.toThrow();
    for (const mode of ["PLAN", "CODE", "ORCHESTRATOR"]) expect(() => requireReviewer({ mode, policy: "AUTO", status: "active" })).toThrow("REVIEWER");
  });
  it("only publishes exact in-bounds hash-bound citation ranges", () => {
    const text = "first\nselected\nlast\n";
    const cite = { fileHash: hash(text), startLine: 1, endLine: 1, excerpt: "selected" };
    expect(citationRange(text, cite)).toEqual({ startLine: 1, endLine: 1 });
    for (const changed of [{ ...cite, fileHash: hash("other") }, { ...cite, excerpt: "forged" }, { ...cite, startLine: -1 }, { ...cite, endLine: 99 }, { ...cite, startLine: 2 }]) expect(citationRange(text, changed)).toBeUndefined();
  });
  it("rejects unsafe, duplicate and oversized UI scopes before dispatch", () => {
    expect(scopePaths('["src/a.ts"]')).toEqual(["src/a.ts"]);
    for (const input of ['["../outside"]', '["/absolute"]', '["a","a"]', '["a\\\\b"]', '[]', '{}', JSON.stringify(Array.from({ length: 9 }, (_, i) => `${i}.ts`))]) expect(() => scopePaths(input)).toThrow();
  });
  it("dirty or changed editors and changed model/session scope never authorize a decision", async () => {
    const action = vi.fn(async () => "saved"); let current = true; let version = "1";
    const context = { assertCurrent: () => { if (!current) throw Error("scope changed"); }, editorDigest: () => version };
    await expect(confirmReviewerAction(context, "finding", async () => { version = "2"; return true; }, action)).rejects.toThrow("editor");
    expect(action).not.toHaveBeenCalled();
    await expect(confirmReviewerAction(context, "finding", async () => { current = false; return true; }, action)).rejects.toThrow("changed");
    expect(action).not.toHaveBeenCalled();
    context.editorDigest = () => { throw Error("unsaved source"); }; current = true;
    await expect(confirmReviewerAction(context, "finding", async () => true, action)).rejects.toThrow("unsaved");
    expect(action).not.toHaveBeenCalled();
  });
  it("dismissal records no disposition and uncertain dispatch is never retried", async () => {
    const context = { assertCurrent: () => {}, editorDigest: () => "stable" }; const action = vi.fn(async () => { throw Error("UNKNOWN_OUTCOME"); });
    expect(await confirmReviewerAction(context, "finding", async () => false, action)).toBeUndefined();
    expect(action).not.toHaveBeenCalled();
    await expect(confirmReviewerAction(context, "finding", async () => true, action)).rejects.toThrow("UNKNOWN_OUTCOME");
    expect(action).toHaveBeenCalledOnce();
  });
  it("explicitly discloses selection expansion and retains complete patch scope for correction", () => {
    const selection = { kind: "selection" as const, paths: ["a.ts"], selection: { path: "a.ts", startLine: 2, endLine: 3 }, patchRevisionId: null };
    expect(correctionScopeDisclosure(selection, "a.ts")).toContain("complete cited file");
    expect(correctionScopeDisclosure(selection, "a.ts")).toContain("beyond the original selected lines");
    expect(() => correctionScopeDisclosure(selection, "secret.ts")).toThrow("outside");
    const patch = { kind: "patch" as const, paths: ["a.ts", "b.ts"], selection: null, patchRevisionId: "00000000-0000-4000-8000-000000000001" };
    expect(correctionScopeDisclosure(patch, "a.ts")).toContain('["a.ts","b.ts"]');
  });
  it.each(["model", "workspace", "session"])("does not dispatch review when %s changes during the first scope prompt", async kind => {
    let current = true;
    const pinned = { assertCurrent: () => { if (!current) throw Error(`${kind} changed`); }, editorDigest: () => "editors-1" };
    const start = vi.fn(async () => "review started");
    await expect(promptReviewerScope(pinned, async () => { current = false; return '["a.ts"]'; }, start)).rejects.toThrow("changed");
    expect(start).not.toHaveBeenCalled();
  });
  it("forwards the original context once and rejects changed editor versions across scope input", async () => {
    let version = "one"; const pinned = { assertCurrent: () => {}, editorDigest: () => version };
    const start = vi.fn(async (text: string, context: typeof pinned) => ({ text, context }));
    expect(await promptReviewerScope(pinned, async () => '["a.ts"]', start)).toEqual({ text: '["a.ts"]', context: pinned });
    expect(start).toHaveBeenCalledExactlyOnceWith('["a.ts"]', pinned);
    start.mockClear();
    await expect(promptReviewerScope(pinned, async () => { version = "two"; return '["a.ts"]'; }, start)).rejects.toThrow("editor");
    expect(start).not.toHaveBeenCalled();
  });
});
