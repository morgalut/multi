/** Pure reviewer UI guards. Findings and source text never become execution authority. */
import { createHash } from "node:crypto";
import { PatchPath, type ReviewerScope } from "@agent-studio/contracts";
import { confirmWorkflowAction, type WorkflowActionContext } from "../workflow/controls.js";

export interface CitationProof { readonly fileHash: string; readonly startLine: number; readonly endLine: number; readonly excerpt: string }
export function citationRange(text: string, proof: CitationProof): { startLine: number; endLine: number } | undefined {
  const lines = text.split("\n");
  if (!Number.isSafeInteger(proof.startLine) || !Number.isSafeInteger(proof.endLine) || proof.startLine < 0 || proof.endLine < proof.startLine || proof.endLine >= lines.length || createHash("sha256").update(text).digest("hex") !== proof.fileHash || lines.slice(proof.startLine, proof.endLine + 1).join("\n") !== proof.excerpt) return undefined;
  return { startLine: proof.startLine, endLine: proof.endLine };
}
export function requireReviewer(session: { readonly mode: string; readonly policy: string; readonly status: string }): void {
  if (session.mode !== "REVIEWER" || session.status !== "active") throw new Error("Switch to active REVIEWER mode before starting a read-only review.");
}
export function scopePaths(raw: string): string[] {
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || value.length < 1 || value.length > 8 || value.some(p => !PatchPath.safeParse(p).success) || new Set(value).size !== value.length) throw new Error("Enter 1–8 unique portable workspace-relative paths as a JSON array.");
  return value as string[];
}
/** Human disposition changes are metadata only and remain tied to the displayed editor/context state. */
export const confirmReviewerAction = <T>(context: WorkflowActionContext, detail: string, confirm: (detail: string) => Promise<boolean>, action: (editorDigest: string) => Promise<T>): Promise<T | undefined> => confirmWorkflowAction(context, detail, confirm, action);

/** The initial scope prompt belongs to the same model/workspace/session as the eventual read request. */
export async function promptReviewerScope<C extends WorkflowActionContext, T>(context: C, prompt: () => Promise<string | undefined>, start: (value: string, pinned: C) => Promise<T>): Promise<T | undefined> {
  context.assertCurrent(); const editorDigest = context.editorDigest();
  const value = await prompt();
  context.assertCurrent();
  if (context.editorDigest() !== editorDigest) throw new Error("Source editor versions changed while selecting review scope.");
  if (value === undefined) return undefined;
  return start(value, context);
}

export function correctionScopeDisclosure(scope: ReviewerScope, path: string): string {
  if (!scope.paths.includes(path)) throw new Error("Finding citation is outside the displayed review scope.");
  if (scope.kind === "selection") return `Correction planning reads the complete cited file ${JSON.stringify(path)}, beyond the original selected lines. This confirmation explicitly authorizes that expanded context.`;
  if (scope.kind === "patch") return `Correction planning retains the complete parent patch scope: ${JSON.stringify(scope.paths)}.`;
  return `Correction planning reads the complete cited file ${JSON.stringify(path)}.`;
}
