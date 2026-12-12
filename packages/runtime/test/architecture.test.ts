import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const editorSrc = fileURLToPath(new URL("../../../apps/vscode-extension/src/", import.meta.url));
// Build-time conformance only: production authority remains in the existing native broker.
const reviewedLaunchers = new Set([join(src, "adapters/native-safety.ts"), join(editorSrc, "worker-launcher.ts")]);
const importsOf = (file: string) => [...readFileSync(file, "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? "");
const files = (dir: string) => readdirSync(join(src, dir)).filter((f) => f.endsWith(".ts")).map((f) => join(src, dir, f));

describe("hexagonal boundaries", () => {
  it("recursively forbids process-spawning MCP transports and dynamic module loading", () => {
    function visitDirectory(dir: string): void {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name);
        if (entry.isDirectory()) { visitDirectory(file); continue; }
        if (!file.endsWith(".ts")) continue;
        const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
        function visit(node: ts.Node): void {
          if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            const spec = node.moduleSpecifier.text;
            expect(spec, file).not.toMatch(/^@modelcontextprotocol\/(?:client|sdk)\/.*stdio(?:[/.]|$)|^cross-spawn(?:\/|$)/);
            if (!reviewedLaunchers.has(file)) expect(spec, file).not.toMatch(/^(?:node:)?child_process$/);
            expect(spec, file).not.toMatch(/^(?:node:)?vm$/);
          }
          if (ts.isCallExpression(node)) {
            expect(node.expression.kind, file).not.toBe(ts.SyntaxKind.ImportKeyword);
            if (ts.isIdentifier(node.expression)) expect(["require", "eval", "Function"], file).not.toContain(node.expression.text);
          }
          if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) expect(node.expression.text, file).not.toBe("Function");
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
    visitDirectory(src);
    visitDirectory(editorSrc);
  });
  it("domain imports only contracts and other domain modules (no node:, sqlite, vscode)", () => {
    for (const f of files("domain")) {
      for (const spec of importsOf(f)) {
        expect(spec === "@agent-studio/contracts" || spec.startsWith("./"), `${f}: ${spec}`).toBe(true);
      }
    }
  });

  it("ports and application do not import node:sqlite or vscode", () => {
    for (const f of [...files("ports"), ...files("application")]) {
      for (const spec of importsOf(f)) {
        expect(spec, f).not.toMatch(/sqlite|vscode|child_process/);
      }
    }
  });

  it("no source file imports child_process or uses dynamic require/import", () => {
    for (const dir of ["domain", "ports", "adapters", "application", "persistence", "worker"]) {
      for (const f of files(dir)) {
        if (f.endsWith("/adapters/native-safety.ts")) continue; // sole verified-native broker launch port
        const text = readFileSync(f, "utf8");
        expect(text, f).not.toMatch(/child_process|\brequire\(|\bimport\(/);
      }
    }
    const nativeAdapter = readFileSync(join(src, "adapters/native-safety.ts"), "utf8");
    expect(nativeAdapter).toContain('"--safety"');
    expect(nativeAdapter).toContain("shell: false");
  });
});
