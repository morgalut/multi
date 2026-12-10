// Stage 00 disposable probe: MCP TS SDK v2 client import surface + sql.js FTS5. Not production code.
const out = { node: process.versions.node, electron: process.versions.electron ?? null };
const client = await import('@modelcontextprotocol/client');
const stdio = await import('@modelcontextprotocol/client/stdio');
out.clientExports = Object.keys(client).filter(k => /Client|Transport|Error|LATEST|SUPPORTED/i.test(k)).sort();
out.stdioExports = Object.keys(stdio).sort();
out.hasClient = typeof client.Client === 'function';
out.hasStreamableHttp = typeof client.StreamableHTTPClientTransport === 'function';
out.hasStdio = typeof stdio.StdioClientTransport === 'function';
const z = await import('zod/v4');
out.zodV4 = typeof z.object === 'function';
try {
  const initSqlJs = (await import('sql.js')).default;
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run('CREATE VIRTUAL TABLE d USING fts5(body)');
  out.sqljsFts5 = 'ok';
  db.close();
} catch (e) { out.sqljsFts5 = `FAILED: ${e.message}`; }
console.log(JSON.stringify(out, null, 2));
