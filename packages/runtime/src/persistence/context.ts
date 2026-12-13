/** FTS5/symbol evidence is derived by the runtime's existing sole SQLite writer. */
import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { canonicalJson, ContextSnapshot, ContextEvidence, WorkflowFile, type ContextHit } from "@agent-studio/contracts";
import { contextHash, evidenceIdentity, snapshotIdentity } from "../context/engine.js";
import type { ContextRepository } from "../context/ports.js";
import type { SourceFile } from "../context/read-cache.js";
import { DomainError } from "../domain/errors.js";
type Row = Record<string, unknown>;
const textHash = (s: string) => createHash("sha256").update(s).digest("hex");
const conflict = (message: string): never => { throw new DomainError("CONFLICT", message); };
export function queryTerms(query: string): string[] { return [...new Set((query.normalize("NFKC").match(/[\p{L}\p{N}\p{M}_]{1,128}/gu) ?? []).map(t => t.toLowerCase()))].slice(0, 16); }
export function contextRepository(db: DatabaseSync, requireTx: () => void): ContextRepository {
  const snapshot = (sessionId: string, id: string): ContextSnapshot | undefined => {
    const row = db.prepare("SELECT snapshot_json,identity_hash FROM context_snapshots WHERE id=? AND session_id=?").get(id, sessionId);
    if (!row) return undefined;
    const value = ContextSnapshot.parse(JSON.parse(String(row["snapshot_json"])));
    if (contextHash(value) !== row["identity_hash"] || contextHash(snapshotIdentity(value)) !== value.snapshotDigest) conflict("context snapshot identity integrity failed");
    return value;
  };
  const documents = (sessionId: string, id: string): SourceFile[] => {
    const parent = snapshot(sessionId, id); if (!parent) return [];
    const files = db.prepare("SELECT path,file_hash,source_text FROM context_documents WHERE snapshot_id=? ORDER BY path").all(id).map(row => WorkflowFile.parse({ path: row["path"], hash: row["file_hash"], text: row["source_text"] }));
    if (files.length !== parent.files.length || files.some(f => textHash(f.text) !== f.hash || parent.files.find(p => p.path === f.path)?.hash !== f.hash)) conflict("context document provenance integrity failed");
    return files;
  };
  const validate = (parent: ContextSnapshot, item: ContextEvidence, files: readonly SourceFile[]) => {
    const source = files.find(f => f.path === item.path), lines = source?.text.split("\n");
    if (!source || !lines || item.snapshotId !== parent.id || item.snapshotDigest !== parent.snapshotDigest || item.fileHash !== source.hash || item.engineVersion !== parent.engineVersion || item.endLine < item.startLine || item.endLine >= lines.length || lines.slice(item.startLine, item.endLine + 1).join("\n") !== item.text || contextHash(evidenceIdentity(item)) !== item.id || item.kind === "file" && (item.startLine !== 0 || item.endLine !== lines.length - 1)) conflict("context evidence does not bind the captured source excerpt");
  };
  const readItem = (row: Row, parent: ContextSnapshot, files: readonly SourceFile[]): ContextEvidence => {
    const item = ContextEvidence.parse(JSON.parse(String(row["item_json"])));
    if (contextHash(item) !== row["identity_hash"]) conflict("context evidence identity integrity failed");
    validate(parent, item, files); return item;
  };
  return {
    snapshot, documents,
    find: (sessionId, digest) => { const row = db.prepare("SELECT id FROM context_snapshots WHERE session_id=? AND snapshot_digest=?").get(sessionId, digest); return row ? snapshot(sessionId, String(row["id"])) : undefined; },
    save: (input, inputs, evidence) => {
      requireTx(); const value = ContextSnapshot.parse(input), files = inputs.map(f => WorkflowFile.parse(f));
      if (contextHash(snapshotIdentity(value)) !== value.snapshotDigest || value.files.length !== files.length || value.scope.length !== files.length || new Set(value.files.map(f => f.path)).size !== files.length || new Set(value.scope).size !== value.scope.length || new Set(files.map(f => f.path)).size !== files.length || files.some(f => textHash(f.text) !== f.hash || !value.scope.includes(f.path) || value.files.find(p => p.path === f.path)?.hash !== f.hash)) conflict("context snapshot manifest does not bind declared source");
      const session = db.prepare("SELECT workspace_id FROM sessions WHERE id=?").get(value.sessionId);
      if (!session || session["workspace_id"] !== value.workspaceId) conflict("context belongs to another session/workspace");
      if (evidence.length > 256 || evidence.filter(e => e.kind === "file").length !== files.length || new Set(evidence.map(e => e.id)).size !== evidence.length) conflict("context evidence quota or file coverage is invalid");
      for (const item of evidence) validate(value, ContextEvidence.parse(item), files);
      const old = snapshot(value.sessionId, value.id);
      if (old) {
        const previous = db.prepare("SELECT id,identity_hash FROM context_evidence WHERE snapshot_id=? ORDER BY id").all(value.id);
        const supplied = [...evidence].sort((a, b) => a.id < b.id ? -1 : 1);
        if (canonicalJson(old) !== canonicalJson(value) || previous.length !== supplied.length || previous.some((row, i) => row["id"] !== supplied[i]!.id || row["identity_hash"] !== contextHash(supplied[i]))) conflict("context snapshots and evidence are immutable");
        return;
      }
      if (Number(db.prepare("SELECT COUNT(*) AS n FROM context_snapshots WHERE session_id=?").get(value.sessionId)?.["n"]) >= 16) throw new DomainError("BUDGET_EXCEEDED", "context snapshot history quota reached");
      db.prepare("INSERT INTO context_snapshots(id,session_id,snapshot_digest,snapshot_json,identity_hash) VALUES(?,?,?,?,?)").run(value.id, value.sessionId, value.snapshotDigest, canonicalJson(value), contextHash(value));
      for (const file of files) db.prepare("INSERT INTO context_documents(snapshot_id,path,file_hash,source_text) VALUES(?,?,?,?)").run(value.id, file.path, file.hash, file.text);
      for (const item of evidence) {
        db.prepare("INSERT INTO context_evidence(id,snapshot_id,path,start_line,kind,item_json,identity_hash) VALUES(?,?,?,?,?,?,?)").run(item.id, value.id, item.path, item.startLine, item.kind, canonicalJson(item), contextHash(item));
        if (item.kind === "chunk") {
          db.prepare("INSERT INTO context_fts(evidence_id,snapshot_id,body,symbols) VALUES(?,?,?,?)").run(item.id, value.id, item.text, item.symbols.join(" "));
          for (const name of new Set(item.symbols.map(n => n.toLowerCase()))) db.prepare("INSERT INTO context_symbols(snapshot_id,name_key,evidence_id) VALUES(?,?,?)").run(value.id, name, item.id);
        }
      }
    },
    evidence: (sessionId, id, kind) => { const parent = snapshot(sessionId, id); if (!parent) return []; const files = documents(sessionId, id); return db.prepare("SELECT item_json,identity_hash FROM context_evidence WHERE snapshot_id=? AND kind=? ORDER BY path,start_line,id").all(id, kind).map(row => readItem(row, parent, files)); },
    search: (sessionId, id, query, limit) => {
      const parent = snapshot(sessionId, id); if (!parent) return [];
      const terms = queryTerms(query); if (!terms.length) return [];
      const files = documents(sessionId, id), found = new Map<string, ContextHit>();
      for (const term of terms) {
        const rows = db.prepare("SELECT e.item_json,e.identity_hash FROM context_symbols s JOIN context_evidence e ON e.id=s.evidence_id WHERE s.snapshot_id=? AND s.name_key=? AND e.snapshot_id=? ORDER BY e.path,e.start_line,e.id LIMIT 32").all(id, term, id);
        for (const row of rows) { const item = readItem(row, parent, files), old = found.get(item.id); found.set(item.id, { evidence: item, reason: "symbol", rank: (old?.rank ?? 0) - 1 }); }
      }
      const match = terms.map(t => '"' + t + '"').join(" OR ");
      const rows = db.prepare("SELECT e.item_json,e.identity_hash FROM context_fts JOIN context_evidence e ON e.id=context_fts.evidence_id WHERE context_fts MATCH ? AND context_fts.snapshot_id=? AND e.snapshot_id=? ORDER BY e.path,e.start_line,e.id LIMIT 256").all(match, id, id);
      for (const row of rows) { const item = readItem(row, parent, files), tokens = new Set<string>(item.text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}\p{M}_]{1,128}/gu) ?? []), rank = -terms.reduce((n, term) => n + (tokens.has(term) ? 1 : 0) + (item.symbols.some(s => s.toLowerCase() === term) ? 4 : 0), 0); if (!Number.isFinite(rank)) conflict("context rank is invalid"); if (!found.has(item.id)) found.set(item.id, { evidence: item, reason: "lexical", rank }); }
      return [...found.values()].sort((a, b) => (a.reason === b.reason ? 0 : a.reason === "symbol" ? -1 : 1) || a.rank - b.rank || (a.evidence.path < b.evidence.path ? -1 : a.evidence.path > b.evidence.path ? 1 : a.evidence.startLine - b.evidence.startLine) || (a.evidence.id < b.evidence.id ? -1 : a.evidence.id > b.evidence.id ? 1 : 0)).slice(0, Math.min(16, Math.max(1, limit)));
    },
  };
}
