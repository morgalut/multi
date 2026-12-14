/**
 * Deterministic, side-effect-free syntax check of model-proposed file text. Nothing here executes,
 * evaluates or imports the proposed code: JS/TS goes through the TypeScript parser (syntactic diagnostics
 * only, no lib, no module resolution, no file system), JSON through JSON.parse, and HTML inline scripts are
 * extracted and parsed as JavaScript. Unsupported file types are skipped. Inputs and outputs are bounded.
 */
import ts from "typescript";

export interface SyntaxDiagnostic { readonly path: string; readonly line: number; readonly column: number; readonly message: string }
export interface SyntaxCheckResult { readonly checked: readonly string[]; readonly skipped: readonly string[]; readonly diagnostics: readonly SyntaxDiagnostic[] }

/** Above every WorkflowFile text bound (16 KiB); larger text is refused (fail closed), never partially checked. */
export const MAX_SYNTAX_CHECK_BYTES = 256 * 1024;
export const MAX_DIAGNOSTICS_PER_FILE = 5;
export const MAX_DIAGNOSTICS_TOTAL = 12;
const MAX_SCRIPTS_PER_HTML = 64;
const MAX_MESSAGE = 160;
/** Parser diagnostics that a browser/Node engine does not raise for sloppy scripts (legacy octal literals). */
const NON_ENGINE_ERRORS = new Set([1121,1487,1488,1489]);
const JS_TYPES = new Set(["", "text/javascript", "application/javascript", "application/ecmascript", "text/ecmascript", "module", "text/jsx"]);
const JSON_TYPES = new Set(["application/json", "application/ld+json", "importmap", "speculationrules"]);

type Kind = "js" | "jsx" | "ts" | "tsx" | "json" | "html";
const kindOf = (path: string): Kind | null => {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  if (["js", "mjs", "cjs"].includes(ext)) return "js";
  if (ext === "jsx") return "jsx";
  if (["ts", "mts", "cts"].includes(ext)) return "ts";
  if (ext === "tsx") return "tsx";
  if(ext==='jsonc'||/(?:^|\/)(?:tsconfig[^/]*|jsconfig[^/]*|devcontainer|\.eslintrc)\.json$/i.test(path)||/(?:^|\/)(?:\.vscode|\.devcontainer)\//.test(path))return null;
  if (ext === "json") return "json";
  if (ext === "html" || ext === "htm") return "html";
  return null;
};
const bound = (s: string) => { const flat = s.replace(/\s+/g, " ").trim(); return flat.length > MAX_MESSAGE ? `${flat.slice(0, MAX_MESSAGE - 1)}…` : flat; };
/** 1-based line/column of a UTF-16 offset. */
const lineCol = (text: string, offset: number) => { let line = 1, start = 0; for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) { line++; start = i + 1; } return { line, column: offset - start + 1 }; };

/** Strips any source excerpt a JS engine may quote in a JSON.parse error and keeps the position. */
export function jsonErrorMessage(error: unknown): { message: string; position: number | null } {
  const raw = error instanceof Error ? error.message : "invalid JSON";
  const position = /at position (\d+)/.exec(raw)?.[1];
  // Engine messages may include arbitrary excerpts. Never persist them.
  return {message:position===undefined?'Invalid JSON syntax':`Invalid JSON syntax at position ${position}`,position:position===undefined?null:Number(position)};
}

function checkScript(name: string, text: string, kind: ts.ScriptKind): { offset: number; message: string }[] {
  const strict=/\.mjs$/.test(name)||/^\s*['"]use strict['"]/.test(text);
  if(!strict)text=text.replace(/^[ \t]*(?:<!--|-->)[^\n]*/gm,m=>' '.repeat(m.length));
  const file = `/${name}`;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const host: ts.CompilerHost = {
    getSourceFile: n => (n === file ? source : undefined), getDefaultLibFileName: () => "/lib.d.ts", writeFile: () => {},
    getCurrentDirectory: () => "/", getCanonicalFileName: f => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
    fileExists: n => n === file, readFile: () => undefined, directoryExists: () => false, getDirectories: () => [],
  };
  const program = ts.createProgram({ rootNames: [file], options: { noLib: true, noResolve: true, allowJs: true, types: [], jsx: ts.JsxEmit.Preserve, noEmit: true }, host });
  return program.getSyntacticDiagnostics(source)
    .filter(d => d.category === ts.DiagnosticCategory.Error && (strict || !NON_ENGINE_ERRORS.has(d.code)))
    .slice(0, MAX_DIAGNOSTICS_PER_FILE)
    .map(d => ({ offset: d.start ?? 0, message: `${bound(ts.flattenDiagnosticMessageText(d.messageText, " "))} (TS${d.code})` }));
}

function checkJson(text: string): { offset: number; message: string }[] {
  try { JSON.parse(text.replace(/^\uFEFF/,"")); return []; } catch (error) { const { message, position } = jsonErrorMessage(error); return [{ offset: position ?? 0, message }]; }
}

function checkHtml(text: string): { offset: number; message: string }[] {
  const out: { offset: number; message: string }[] = []; let count = 0;
  const visible=text.replace(/<!--[\s\S]*?-->|<(textarea|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,m=>m.replace(/[^\r\n]/g,' '));
  for (const match of visible.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (++count > MAX_SCRIPTS_PER_HTML) { out.push({ offset: match.index, message: `more than ${MAX_SCRIPTS_PER_HTML} inline scripts; refusing to check partially` }); break; }
    const attrs = match[1] ?? "", body = match[2] ?? "";
    if (/(?:^|\s)src\s*=/i.test(attrs) || !body.trim()) continue;
    const type = (/(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)?.slice(1).find(v => v !== undefined) ?? "").trim().toLowerCase();
    const start = match.index + match[0].indexOf(">") + 1;
    const found = JS_TYPES.has(type) ? checkScript(type === "module" ? "inline.mjs" : type === "text/jsx" || type === "text/babel" ? "inline.jsx" : "inline.js", body, type === "text/jsx" || type === "text/babel" ? ts.ScriptKind.JSX : ts.ScriptKind.JS)
      : JSON_TYPES.has(type) ? checkJson(body) : [];
    for (const d of found) out.push({ offset: start + d.offset, message: d.message });
    if (out.length >= MAX_DIAGNOSTICS_PER_FILE) break;
  }
  return out.slice(0, MAX_DIAGNOSTICS_PER_FILE);
}

/** Checks proposed text (null = deletion, skipped). Pure and deterministic for identical input. */
export function checkSyntax(files: readonly { path: string; text: string | null }[]): SyntaxCheckResult {
  const checked: string[] = [], skipped: string[] = [], diagnostics: SyntaxDiagnostic[] = [];
  for (const file of files) {
    const kind = kindOf(file.path);
    if (kind === null || file.text === null) { skipped.push(file.path); continue; }
    checked.push(file.path);
    if (diagnostics.length >= MAX_DIAGNOSTICS_TOTAL) continue;
    const text = file.text;
    const found = Buffer.byteLength(text) > MAX_SYNTAX_CHECK_BYTES ? [{ offset: 0, message: `file exceeds the ${MAX_SYNTAX_CHECK_BYTES}-byte syntax check bound` }]
      : kind === "json" ? checkJson(text)
      : kind === "html" ? checkHtml(text)
      : checkScript(file.path, text, kind === "ts" ? ts.ScriptKind.TS : kind === "tsx" ? ts.ScriptKind.TSX : kind === "jsx" ? ts.ScriptKind.JSX : ts.ScriptKind.JS);
    for (const d of found.slice(0, MAX_DIAGNOSTICS_TOTAL - diagnostics.length)) diagnostics.push({ path: file.path, ...lineCol(text, d.offset), message: d.message });
  }
  return { checked, skipped, diagnostics };
}

export const formatDiagnostics = (diagnostics: readonly SyntaxDiagnostic[], max = 5) =>
  diagnostics.slice(0, max).map(d => `${d.path}:${d.line}:${d.column} ${d.message}`).join("; ") + (diagnostics.length > max ? `; and ${diagnostics.length - max} more` : "");
