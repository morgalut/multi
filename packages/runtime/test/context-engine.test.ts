import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ContextSnapshot } from "@agent-studio/contracts";
import { createEvidence, packContext, snapshotIdentity } from "../src/context/engine.js";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const text = "export function calculateBalance(delta: number) { return delta + 1; }\n";
const file = { path: "src/balance.ts", text, hash: hash(text) };
const snapshot = { id: "00000000-0000-4000-8000-000000000001", sessionId: "00000000-0000-4000-8000-000000000002", workspaceId: "fixture", mode: "PLAN", policy: "MANUAL", policyVersion: 0, model: { connectionId: "fa4e0000-0000-4000-8000-000000000001", modelId: "fake-echo-1", providerKind: "fake", capabilityVersion: "a".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null }, modelDigest: "b".repeat(64), baseCommit: "c".repeat(40), baseManifestHash: "d".repeat(64), scope: [file.path], files: [{ path: file.path, hash: file.hash }], snapshotDigest: "e".repeat(64), engineVersion: "scoped-fts5-ts6.0.3-v1", createdAt: "2026-12-10T00:00:00.000Z" } satisfies ContextSnapshot;
const budget = { maxContextTokens: 8192, reservedOutputTokens: 1024, reservedSystemTokens: 512, maxBytes: 4096, maxItems: 8 };
describe("deterministic scoped context", () => {
  it("binds complete citations and symbols to exact immutable file bytes", () => {
    const evidence = createEvidence(snapshot, [file]);
    expect(evidence.some(e => e.symbols.includes("calculateBalance"))).toBe(true);
    for (const e of evidence) { expect(e.fileHash).toBe(file.hash); expect(e.text).toBe(text.split("\n").slice(e.startLine, e.endLine + 1).join("\n")); }
    expect(() => createEvidence(snapshot, [{ ...file, hash: "0".repeat(64) }])).toThrow();
    expect(snapshotIdentity(snapshot)).not.toHaveProperty("createdAt");
  });
  it("packs mandatory inputs whole and fails explicitly on required overflow", () => {
    const evidence = createEvidence(snapshot, [file]), required = [{ id: "feedback", kind: "feedback" as const, text: "Retain this unresolved user correction." }];
    const input = { snapshot, query: "balance", required, mandatory: evidence.filter(e => e.kind === "file"), optional: evidence.filter(e => e.kind === "chunk").map(e => ({ evidence: e, reason: "symbol" as const, rank: 0 })), budget, modelContextTokens: 8192 };
    const pack = packContext(input);
    expect(pack.payload.required).toEqual(required); expect(pack.payload.evidence).toHaveLength(1); expect(pack.inputBytes).toBe(Buffer.byteLength(JSON.stringify(pack.payload)));
    expect(packContext(input)).toEqual(pack);
    const optionalOnly = packContext({ ...input, mandatory: [], budget: { ...budget, maxBytes: 512 } });
    expect(optionalOnly.payload.required).toEqual(required); expect(optionalOnly.payload.evidence).toEqual([]); expect(optionalOnly.omittedItems).toBe(1); expect(optionalOnly.decisions[0]).toMatchObject({ status: "omitted", reason: "budget" });
    expect(() => packContext({ ...input, required: [{ ...required[0]!, text: "x".repeat(2000) }], budget: { ...budget, maxBytes: 512 } })).toThrow(expect.objectContaining({ code: "BUDGET_EXCEEDED" }));
  });
  it("excludes stale/cross-snapshot evidence and honors model output/system reserves", () => {
    const item = createEvidence(snapshot, [file])[0]!;
    const input = { snapshot, query: "balance", required: [], mandatory: [], optional: [{ evidence: { ...item, snapshotDigest: "0".repeat(64) }, reason: "lexical" as const, rank: 0 }], budget, modelContextTokens: 8192 };
    expect(() => packContext(input)).toThrow(expect.objectContaining({ code: "STALE_BASE" }));
    expect(() => packContext({ ...input, optional: [], modelContextTokens: 1024 })).toThrow(expect.objectContaining({ code: "BUDGET_EXCEEDED" }));
  });
});
