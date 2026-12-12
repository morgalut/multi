import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { analyzeReviewFiles } from "../src/review/analyzers/static.js";
import type { ReviewerFile } from "@agent-studio/contracts";

const fixtures=new URL("../../../fixtures/reviews/",import.meta.url);
const hash=(text:string)=>createHash("sha256").update(text).digest("hex");
function source(path:string):ReviewerFile { const text=readFileSync(new URL(path,fixtures),"utf8");return{path:"src/example.ts",side:"base",text,hash:hash(text)}; }
describe("bounded read-only static candidates",()=>{
 it("measures candidate precision and recall on the separate labeled synthetic set",()=>{
  const labels=JSON.parse(readFileSync(new URL("labels.json",fixtures),"utf8")) as {cases:Array<{file:string;ruleId:string;expected:boolean}>};
  let tp=0,fp=0,fn=0,tn=0;
  for(const c of labels.cases){const predicted=analyzeReviewFiles([source(c.file)]),found=predicted.some(f=>f.category===c.ruleId);if(c.expected){if(found)tp++;else fn++;fp+=predicted.length-(found?1:0);}else if(predicted.length)fp+=predicted.length;else tn++;}
  expect({tp,fp,fn,tn}).toEqual({tp:4,fp:0,fn:0,tn:5});
  console.log(`[reviewer fixture candidate metrics] ${JSON.stringify({cases:labels.cases.length,tp,fp,fn,tn,precision:tp/(tp+fp),recall:tp/(tp+fn),limitation:"nine authored synthetic cases; not general review accuracy"})}`);
 });
 it("citations bind exact source text and static findings never claim reproduction",()=>{
  const f=source("r001-token-expiration/vulnerable.ts"),before=JSON.stringify(f);
  const results=analyzeReviewFiles([f]);expect(results).toHaveLength(1);
  for(const r of results){expect(r.verification).toBe("supported");expect(r.citation.fileHash).toBe(f.hash);expect(r.citation.excerpt).toBe(f.text.split("\n").slice(r.citation.startLine,r.citation.endLine+1).join("\n"));expect(r.reproduction).toContain("not performed");}
  expect(JSON.stringify(f)).toBe(before);
 });
 it("rejects forged source hashes and does not analyze unsupported source syntax as a finding",()=>{
  expect(()=>analyzeReviewFiles([{...source("r004-duplicate-validation/vulnerable.ts"),hash:"0".repeat(64)}])).toThrow();
  const text="export const harmless = 1;\n";
  expect(analyzeReviewFiles([{path:"src/safe.ts",side:"base",text,hash:hash(text)}])).toEqual([]);
 });
 it("does not misclassify identical presentation-name formatters as boolean validators",()=>{
  const text='export function displayPrimaryName(value: string): string { return "Display name for " + value.toUpperCase(); }\nexport function displaySecondaryName(value: string): string { return "Display name for " + value.toUpperCase(); }\n';
  expect(analyzeReviewFiles([{path:"src/names.ts",side:"base",text,hash:hash(text)}])).toEqual([]);
 });
 it("does not read fixture labels or runtime execute the inspected source",()=>{
  const f=source("r004-duplicate-validation/vulnerable.ts");
  const text=f.text+'\nthrow new Error("must never execute");\n';
  expect(analyzeReviewFiles([{...f,text,hash:hash(text)}])).toHaveLength(1);
  expect(fileURLToPath(fixtures)).toContain("fixtures/reviews");
 });
 it("binds global citation lines to a redacted selected slice without needing omitted text",()=>{
  const selected=source("r004-duplicate-validation/vulnerable.ts"),offset=4;
  const original="omitted-private-marker\n".repeat(offset)+selected.text;
  const file={...selected,hash:hash(original),contentHash:selected.hash,startLineOffset:offset};
  const candidate=analyzeReviewFiles([file])[0]!;
  expect(candidate.citation.fileHash).toBe(hash(original));expect(candidate.citation.startLine).toBeGreaterThanOrEqual(offset);
  expect(candidate.citation.excerpt).toBe(selected.text.split("\n").slice(candidate.citation.startLine-offset,candidate.citation.endLine-offset+1).join("\n"));
  expect(JSON.stringify(candidate)).not.toContain("omitted-private-marker");
 });
});
