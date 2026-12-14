import { checkSyntax, formatDiagnostics, jsonErrorMessage } from "../src/workflow/syntax-check.js";
import {describe,expect,it} from "vitest";

const one = (path: string, text: string | null) => checkSyntax([{ path, text }]);

describe("checkSyntax (deterministic, parse-only)", () => {
  it("passes valid JS/TS/JSX/JSON/HTML", () => {
    expect(one("a.js", "const s = \"It's a draw!\";\nexport const f = () => s;\n").diagnostics).toEqual([]);
    expect(one("a.mjs", "import x from './y.js';\nawait x();\n").diagnostics).toEqual([]);
    expect(one("a.cjs", "module.exports = { a: 1 };\n").diagnostics).toEqual([]);
    expect(one("a.ts", "export const n: number = 1;\ninterface A { b: string }\n").diagnostics).toEqual([]);
    expect(one("a.tsx", "export const C = (p: { n: number }) => <div>{p.n}</div>;\n").diagnostics).toEqual([]);
    expect(one("a.jsx", "export const C = () => <b>x</b>;\n").diagnostics).toEqual([]);
    expect(one("a.json", "{\"a\": [1, 2]}\n").diagnostics).toEqual([]);
    expect(one("a.html", "<!doctype html><script src=\"x.js\"></script><script>let a = 1;</script><script type=\"module\">import x from './x.js';</script>").diagnostics).toEqual([]);
  });
  it("reports the tic-tac-toe quote bug with line:col and no execution", () => {
    const text = "const board = [];\nstatus.textContent = 'It's a draw!';\n";
    const result = one("game.js", text);
    expect(result.checked).toEqual(["game.js"]);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]).toMatchObject({ path: "game.js", line: 2 });
    expect(result.diagnostics.some(d => /Unterminated string literal/.test(d.message))).toBe(true);
    expect(result.diagnostics.length).toBeLessThanOrEqual(5);
  });
  it("flags type annotations in plain JS and TS syntax errors", () => {
    expect(one("a.js", "let x: number = 1;\n").diagnostics[0]).toMatchObject({ line: 1, column: 8 });
    expect(one("a.ts", "function f( {\n").diagnostics.length).toBeGreaterThan(0);
  });
  it("detects a broken inline script in HTML and maps the position to the HTML file", () => {
    const html = "<!doctype html>\n<html><body>\n<script>\nconst ok = 1;\nmsg.textContent = 'It's a draw!';\n</script>\n</body></html>\n";
    const result = one("tictactoe.html", html);
    expect(result.diagnostics[0]).toMatchObject({ path: "tictactoe.html", line: 5 });
    expect(one("m.htm", "<SCRIPT type='module'>export const = 1;</SCRIPT>").diagnostics[0]).toMatchObject({ line: 1 });
    expect(one("j.html", "<script type=\"application/json\">{bad}</script>").diagnostics.length).toBe(1);
    expect(one("t.html", "<script type=\"text/template\">{{ not js }}</script><script src=\"a.js\">garbage (</script>").diagnostics).toEqual([]);
  });
  it("detects invalid JSON with a source-free message and position", () => {
    const result = one("package.json", "{\n  \"a\": \"x\\q\"\n}\n");
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ path: "package.json", line: 2 });
    expect(result.diagnostics[0]!.message).toMatch(/Invalid JSON syntax/);
    expect(jsonErrorMessage(new SyntaxError("Unexpected token 'o', \"nope secret source\" is not valid JSON")).message).not.toContain("secret");
  });
  it("skips unsupported types and deletions, and bounds the diagnostic count", () => {
    const result = checkSyntax([{ path: "tool.py", text: "def (:\n" }, { path: "README.md", text: "```js\nconst = \n```" }, { path: "gone.js", text: null }]);
    expect(result).toEqual({ checked: [], skipped: ["tool.py", "README.md", "gone.js"], diagnostics: [] });
    const many = checkSyntax(Array.from({ length: 8 }, (_, i) => ({ path: `f${i}.js`, text: "const = ; const = ; const = ;\n" })));
    expect(many.diagnostics.length).toBeLessThanOrEqual(12);
    expect(formatDiagnostics(many.diagnostics)).toMatch(/and \d+ more$/);
  });
  it("is deterministic", () => {
    const files = [{ path: "a.html", text: "<script>if (</script>" }, { path: "b.json", text: "[1,]" }];
    expect(checkSyntax(files)).toEqual(checkSyntax(files));
  });
});


it.each(['tsconfig.json','jsconfig.json','.vscode/settings.json','.devcontainer/devcontainer.json','config.jsonc'])('does not mislabel supported JSONC configs as invalid: %s',path=>{expect(one(path,'{// comment\n"a":1,}').checked).toEqual([]);});
it('accepts a JSON BOM and never includes JSON source excerpts',()=>{
 expect(one('data.json','\uFEFF{"a":1}').diagnostics).toEqual([]);
 for(const raw of ['Unexpected token x, ..."SECRETWORD"... is not valid JSON','Unexpected token x, "SECRETWORD"... is not valid JSON','SECRETWORD at position 7']){expect(jsonErrorMessage(Error(raw)).message).not.toContain('SECRETWORD');}
});
it('ignores non-executed HTML scripts, respects quoted attributes and allows classic legacy syntax',()=>{
 for(const text of ['<!-- <script>broken (</script> -->','<textarea><script>(((</script></textarea>','<template><script>(((</script></template>','<script type="text/babel">const a:number=1;</script>','<script data-x="a>b">var a=1;</script>','<script><!-- comment\nvar a=08;\n--></script>'])expect(one('a.html',text).diagnostics).toEqual([]);
 expect(one('a.js',String.raw`var a='\01';var b='\8';var c=08;`).diagnostics).toEqual([]);
 expect(one('a.mjs','var c=08;').diagnostics.length).toBeGreaterThan(0);
});
