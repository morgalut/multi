// Stage 00 disposable probe: node:sqlite capabilities (WAL, FTS5, FK, transactions).
// Not production code. Usage: node sqlite-probe.mjs <tmpdir>
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const out = { node: process.versions.node, bundledSqlite: process.versions.sqlite ?? 'unknown', electron: process.versions.electron ?? null };
let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
  out.nodeSqliteImport = 'ok';
} catch (e) {
  out.nodeSqliteImport = `FAILED: ${e.code ?? e.message}`;
  console.log(JSON.stringify(out, null, 2));
  process.exit(2);
}

const dir = mkdtempSync(join(process.argv[2] ?? tmpdir(), 'as-sqlite-probe-'));
try {
  const db = new DatabaseSync(join(dir, 'probe.db'));
  out.sqliteVersion = db.prepare('select sqlite_version() as v').get().v;
  out.journalMode = db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
  db.exec('PRAGMA foreign_keys=ON');
  out.foreignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  out.compileOptionsFts = db.prepare("select compile_options as o from pragma_compile_options where o like '%FTS%'").all().map(r => r.o);
  try {
    db.exec("CREATE VIRTUAL TABLE docs USING fts5(path, body)");
    db.exec('CREATE TABLE sessions(id TEXT PRIMARY KEY)');
    db.exec('CREATE TABLE events(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), seq INTEGER NOT NULL, UNIQUE(session_id, seq))');
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO sessions(id) VALUES (?)').run('s1');
    db.prepare('INSERT INTO events(id, session_id, seq) VALUES (?,?,?)').run('e1', 's1', 1);
    db.prepare('INSERT INTO docs(path, body) VALUES (?,?)').run('a.ts', 'review first agent studio patch');
    db.exec('COMMIT');
    out.fts5 = db.prepare("SELECT path FROM docs WHERE docs MATCH 'patch'").all().map(r => r.path);
  } catch (e) {
    out.fts5 = `FAILED: ${e.message}`;
  }
  // Rollback + FK violation check
  try {
    db.exec('BEGIN');
    db.prepare('INSERT INTO events(id, session_id, seq) VALUES (?,?,?)').run('e2', 'missing', 1);
    db.exec('COMMIT');
    out.fkEnforced = false;
  } catch (e) {
    db.exec('ROLLBACK');
    out.fkEnforced = /FOREIGN KEY/.test(e.message);
  }
  out.eventCountAfterRollback = db.prepare('SELECT count(*) AS n FROM events').get().n;
  db.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, 2));
