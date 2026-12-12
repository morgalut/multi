/** Deterministic evidence/packing. No project loading, imports resolution, execution, IO or provider calls. */
import { createHash } from "node:crypto";
import ts from "typescript";
import { canonicalJson, ContextBudget, ContextEvidence, ContextPack, RequiredContext, WorkflowFile, type ContextDecision, type ContextSnapshot, type ContextHit, type RequiredContext as Required, type ContextBudget as Budget } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { SourceFile } from "./read-cache.js";
export const contextHash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const textHash = (text: string) => createHash("sha256").update(text).digest("hex");
export function snapshotIdentity(snapshot: ContextSnapshot) {
  const { id: _id, createdAt: _time, snapshotDigest: _digest, ...identity } = snapshot;
  void _id; void _time; void _digest;
  return { ...identity, scope: [...identity.scope].sort(), files: [...identity.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
}
export function evidenceIdentity(item: ContextEvidence) { const { id: _id, ...value } = item; void _id; return value; }
function symbols(path: string, text: string): { name: string; line: number }[] {
  if (!/\.[cm]?[jt]sx?$/.test(path)) return [];
  if (ts.version !== "6.0.3") throw new DomainError("CAPABILITY_UNSUPPORTED", "context symbol parser version changed; version the engine before indexing");
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("tsx") ? ts.ScriptKind.TSX : path.endsWith("jsx") ? ts.ScriptKind.JSX : path.endsWith("js") ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const pending: ts.Node[] = [source], names: { name: string; line: number }[] = []; let count = 0;
  while (pending.length) {
    const node = pending.pop()!; if (++count > 50000) throw new DomainError("BUDGET_EXCEEDED", "symbol parse node budget exceeded");
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodDeclaration(node)) {
      if (node.name && ts.isIdentifier(node.name) && node.name.text.length <= 128) names.push({ name: node.name.text, line: source.getLineAndCharacterOfPosition(node.name.getStart(source)).line });
    }
    ts.forEachChild(node, child => { pending.push(child); });
  }
  return names;
}
export function createEvidence(snapshot: ContextSnapshot, files: readonly SourceFile[]): ContextEvidence[] {
  const items: ContextEvidence[] = [];
  if (files.length !== snapshot.files.length || new Set(files.map(f => f.path)).size !== files.length) throw new DomainError("STALE_BASE", "context file scope differs from captured manifest");
  for (const input of [...files].sort((a, b) => a.path < b.path ? -1 : 1)) {
    const file = WorkflowFile.parse(input);
    if (!snapshot.scope.includes(file.path) || snapshot.files.find(f => f.path === file.path)?.hash !== file.hash || textHash(file.text) !== file.hash) throw new DomainError("STALE_BASE", "context source hash does not match immutable snapshot");
    const lines = file.text.split("\n"), names = symbols(file.path, file.text);
    const add = (kind: "file" | "chunk", startLine: number, endLine: number) => {
      const data = { snapshotId: snapshot.id, snapshotDigest: snapshot.snapshotDigest, engineVersion: snapshot.engineVersion, kind, path: file.path, fileHash: file.hash, startLine, endLine, text: lines.slice(startLine, endLine + 1).join("\n"), symbols: [...new Set(names.filter(n => n.line >= startLine && n.line <= endLine).map(n => n.name))].sort().slice(0, 64) };
      items.push(ContextEvidence.parse({ id: contextHash(data), ...data }));
    };
    add("file", 0, lines.length - 1);
    let start = 0, bytes = 0;
    for (let line = 0; line < lines.length; line++) {
      const size = Buffer.byteLength(lines[line]!) + (line > start ? 1 : 0);
      if (line > start && bytes + size > 2048) { add("chunk", start, line - 1); start = line; bytes = 0; }
      bytes += Buffer.byteLength(lines[line]!) + (line > start ? 1 : 0);
    }
    add("chunk", start, lines.length - 1);
  }
  if (items.length > 256) throw new DomainError("BUDGET_EXCEEDED", "context evidence row budget exceeded");
  return items;
}
function validate(snapshot: ContextSnapshot, item: ContextEvidence): void {
  ContextEvidence.parse(item);
  if (item.snapshotId !== snapshot.id || item.snapshotDigest !== snapshot.snapshotDigest || item.engineVersion !== snapshot.engineVersion || !snapshot.scope.includes(item.path) || snapshot.files.find(f => f.path === item.path)?.hash !== item.fileHash || item.endLine < item.startLine || contextHash(evidenceIdentity(item)) !== item.id) throw new DomainError("STALE_BASE", "context evidence identity or scope is stale");
}
export function packContext(input: { snapshot: ContextSnapshot; query: string; required: Required[]; mandatory: ContextEvidence[]; optional: ContextHit[]; budget: Budget; modelContextTokens: number | null }): ContextPack {
  const { snapshot } = input, budget = ContextBudget.parse(input.budget), required = input.required.map(value => RequiredContext.parse(value));
  if (new Set(required.map(r => r.id)).size !== required.length) throw new DomainError("INVALID_MESSAGE", "duplicate mandatory context identity");
  const limit = Math.min(budget.maxContextTokens, input.modelContextTokens ?? budget.maxContextTokens) - budget.reservedOutputTokens - budget.reservedSystemTokens;
  if (limit < 1) throw new DomainError("BUDGET_EXCEEDED", "model context is exhausted by output/system reserves");
  const payload = { query: input.query, required, evidence: [] as ContextEvidence[] };
  const size = () => Buffer.byteLength(JSON.stringify(payload));
  const fits = () => size() <= budget.maxBytes && size() <= limit && payload.evidence.length <= budget.maxItems;
  const decisions: ContextDecision[] = [];
  const decision = (item: ContextEvidence, status: ContextDecision["status"], reason: ContextDecision["reason"]) => decisions.push({ evidenceId: item.id, path: item.path, startLine: item.startLine, endLine: item.endLine, status, reason });
  const seen = new Set<string>();
  for (const item of input.mandatory) { validate(snapshot, item); if (!seen.has(item.id)) { payload.evidence.push(item); seen.add(item.id); decision(item, "included", "required"); } else decision(item, "omitted", "duplicate"); }
  if (!fits()) throw new DomainError("BUDGET_EXCEEDED", "mandatory context cannot fit whole; narrow scope or raise the explicit budget");
  const optional = [...input.optional].sort((a, b) => (a.reason === b.reason ? 0 : a.reason === "symbol" ? -1 : 1) || a.rank - b.rank || (a.evidence.path < b.evidence.path ? -1 : a.evidence.path > b.evidence.path ? 1 : a.evidence.startLine - b.evidence.startLine) || (a.evidence.id < b.evidence.id ? -1 : a.evidence.id > b.evidence.id ? 1 : 0));
  let omittedItems = 0;
  for (const hit of optional) {
    const item = hit.evidence; validate(snapshot, item);
    if (seen.has(item.id)) { omittedItems++; decision(item, "omitted", "duplicate"); continue; }
    if (payload.evidence.some(e => e.path === item.path && e.startLine <= item.endLine && item.startLine <= e.endLine)) { omittedItems++; decision(item, "omitted", "overlap"); continue; }
    payload.evidence.push(item);
    if (!fits()) { payload.evidence.pop(); omittedItems++; decision(item, "omitted", "budget"); } else { seen.add(item.id); decision(item, "included", hit.reason); }
  }
  const inputBytes = size();
  const value = { decisions, snapshotId: snapshot.id, snapshotDigest: snapshot.snapshotDigest, engineVersion: snapshot.engineVersion, payload, budget, inputBytes, estimatedInputTokens: inputBytes, tokenEstimator: "utf8-bytes-upper-bound-v1" as const, omittedItems };
  const parsed = ContextPack.safeParse({ ...value, packDigest: contextHash(value) });
  if (!parsed.success) throw new DomainError("BUDGET_EXCEEDED", "context packet metadata exceeds the bounded transport record; narrow scope");
  return parsed.data;
}
