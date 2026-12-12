import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FindingCandidate, ReviewerFile, ReviewerScope } from "@agent-studio/contracts";
import { candidateKey, validateCitation } from "../src/review/provenance.js";
const text = "first\nselected\nlast\n";
const file: ReviewerFile = { path: "a.ts", side: "base", text, hash: createHash("sha256").update(text).digest("hex") };
const scope: ReviewerScope = { kind: "files", paths: [file.path], patchRevisionId: null, selection: null };
const candidate = { ruleId: "rule", symbol: "scope", category: "other", citation: { path: file.path, side: file.side, startLine: 1, endLine: 1, fileHash: file.hash, excerpt: "selected" } } as FindingCandidate;
describe("review finding provenance", () => {
  it("requires exact immutable hash, path, side, range and cited bytes", () => {
    expect(() => validateCitation([file], scope, candidate.citation)).not.toThrow();
    for (const changed of [{ path: "other.ts" }, { side: "new" as const }, { fileHash: "f".repeat(64) }, { excerpt: "fabricated" }, { startLine: 9, endLine: 9 }, { startLine: 2, endLine: 1 }]) {
      expect(() => validateCitation([file], scope, { ...candidate.citation, ...changed })).toThrow();
    }
    expect(() => validateCitation([{ ...file, text: "tampered" }], scope, candidate.citation)).toThrow();
  });
  it("selection citations cannot escape the explicitly reviewed lines", () => {
    const selection: ReviewerScope = { ...scope, kind: "selection", selection: { path: file.path, startLine: 1, endLine: 1 } };
    expect(() => validateCitation([file], selection, candidate.citation)).not.toThrow();
    expect(() => validateCitation([file], selection, { ...candidate.citation, startLine: 0, endLine: 1, excerpt: "first\nselected" })).toThrow();
  });
  it("deduplicates moved symbol citations without merging different semantic roots", () => {
    expect(candidateKey(candidate)).toBe(candidateKey({ ...candidate, citation: { ...candidate.citation, startLine: 20, endLine: 20, side: "old" } }));
    expect(candidateKey(candidate)).not.toBe(candidateKey({ ...candidate, symbol: "different" }));
    expect(candidateKey(candidate)).not.toBe(candidateKey({ ...candidate, ruleId: "other" }));
    expect(candidateKey(candidate)).not.toBe(candidateKey({ ...candidate, rootCause: "different semantic root" }));
  });
});
