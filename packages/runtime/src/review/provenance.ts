/** Citation validity is deterministic; it proves provenance, never the semantic bug claim. */
import { createHash } from "node:crypto";
import { canonicalJson, type FindingCandidate, type ReviewerFile, type ReviewerScope } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
export const reviewerHash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const reviewerTextHash = (text: string) => createHash("sha256").update(text).digest("hex");
const rootIdentity = (candidate: FindingCandidate) => ({ ruleId: candidate.ruleId, category: candidate.category, rootCause: (candidate.rootCause ?? "").replace(/\s+/g, " ").trim(), path: candidate.citation.path });
/** Coarse root correspondence detects possible renames/moves; it never proves an exact match. */
export function candidateRootKey(candidate: FindingCandidate): string { return reviewerHash(rootIdentity(candidate)); }
export function candidateKey(candidate: FindingCandidate): string {
  return reviewerHash({ ...rootIdentity(candidate), symbol: candidate.symbol || `${candidate.citation.startLine}:${reviewerTextHash(candidate.citation.excerpt)}` });
}
export function validateCitation(files: readonly ReviewerFile[], scope: ReviewerScope, citation: FindingCandidate["citation"]): void {
  const file = files.find(f => f.path === citation.path && f.side === citation.side);
  const lines = file?.text.split("\n");
  const offset = file?.startLineOffset ?? 0;
  if (!file || !lines || !scope.paths.includes(citation.path) || reviewerTextHash(file.text) !== (file.contentHash ?? file.hash) || file.hash !== citation.fileHash || citation.startLine < offset || citation.endLine < citation.startLine || citation.endLine - offset >= lines.length || !citation.excerpt || lines.slice(citation.startLine - offset, citation.endLine - offset + 1).join("\n") !== citation.excerpt || scope.selection && (scope.selection.path !== citation.path || citation.startLine < scope.selection.startLine || citation.endLine > scope.selection.endLine)) {
    throw new DomainError("STALE_BASE", "finding citation does not match the scoped immutable snapshot");
  }
}
