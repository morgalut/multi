import type { ContextSnapshot, ContextEvidence, ContextHit } from "@agent-studio/contracts";
import type { SourceFile } from "./read-cache.js";
/** Derived evidence remains under the runtime's existing sole SQLite transaction owner. */
export interface ContextRepository {
  snapshot(sessionId: string, id: string): ContextSnapshot | undefined;
  find(sessionId: string, digest: string): ContextSnapshot | undefined;
  save(snapshot: ContextSnapshot, files: readonly SourceFile[], evidence: readonly ContextEvidence[]): void;
  documents(sessionId: string, id: string): SourceFile[];
  evidence(sessionId: string, id: string, kind: "file" | "chunk"): ContextEvidence[];
  search(sessionId: string, id: string, query: string, limit: number): ContextHit[];
}
