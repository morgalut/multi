import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach,beforeEach,describe,expect,it } from "vitest";
import { canonicalJson,ReviewerRecord,type ReviewerFinding } from "@agent-studio/contracts";
import { createSession } from "../src/domain/session.js";
import { analyzeReviewFiles } from "../src/review/analyzers/static.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { MIGRATIONS } from "../src/persistence/migrations.js";
import { fixedClock,seqIds,tempDir,type TempDir } from "./helpers.js";
const id=(n:number)=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,"0")}`;
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const textHash=(value:string)=>createHash("sha256").update(value).digest("hex");
const time="2026-12-09T12:00:00.000Z";
const text='export function isPrimaryName(value: unknown): boolean { return typeof value === "string" && value.trim().length > 0; }\nexport function isSecondaryName(value: unknown): boolean { return typeof value === "string" && value.trim().length > 0; }\n';
let tmp:TempDir,uow:SqliteUnitOfWork,record:ReviewerRecord,finding:ReviewerFinding;
function snapshot(r:ReviewerRecord){return hash({workspaceId:r.workspaceId,baseCommit:r.baseCommit,baseManifestHash:r.baseManifestHash,scope:r.scope,files:r.files});}
beforeEach(()=>{
 tmp=tempDir();uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(81),clock:fixedClock()});
 uow.write(tx=>tx.sessions.insert(createSession({id:id(1),workspaceId:"workspace",mode:"REVIEWER",policy:"AUTO",createdAt:time}).session));
 record=ReviewerRecord.parse({id:id(2),sessionId:id(1),workspaceId:"workspace",baseCommit:"a".repeat(40),baseManifestHash:"b".repeat(64),scope:{kind:"files",paths:["src/validation.ts"],selection:null,patchRevisionId:null},files:[{path:"src/validation.ts",side:"base",hash:textHash(text),text}],snapshotDigest:"c".repeat(64),model:{connectionId:"fa4e0000-0000-4000-8000-000000000001",modelId:"fake-echo-1",providerKind:"fake",capabilityVersion:"d".repeat(64),billing:"local",dataPolicy:"local_only",fallback:null},modelDigest:"e".repeat(64),includeModel:false,budget:{maxContextBytes:8192,maxOutputTokens:1024,timeoutMs:5000},parentReviewId:null,state:"running",createdAt:time,finishedAt:null,usage:null,error:null});record={...record,snapshotDigest:snapshot(record)};
 const candidate=analyzeReviewFiles(record.files)[0]!;
 finding={...candidate,id:id(3),reviewId:record.id,sessionId:record.sessionId,workspaceId:record.workspaceId,snapshotDigest:record.snapshotDigest,fingerprint:hash({ruleId:candidate.ruleId,symbol:candidate.symbol,path:candidate.citation.path}),lifecycle:"open",dispositionReason:null,supersedes:null,correctionPlanId:null,resolutionReviewId:null,evidenceState:"current"};
});
afterEach(()=>{uow.close();tmp.cleanup();});
const seed=()=>uow.write(tx=>{tx.reviewer.saveReview(record);tx.reviewer.saveFinding(finding);});
describe("reviewer metadata on the existing SQLite owner",()=>{
 it("requires a transaction and preserves immutable source/review/finding identities",()=>{
  seed();expect(()=>uow.read(tx=>tx.reviewer.saveReview(record))).toThrow();
  expect(()=>uow.write(tx=>tx.reviewer.saveReview({...record,modelDigest:"f".repeat(64)}))).toThrow();
  expect(()=>uow.write(tx=>tx.reviewer.saveFinding({...finding,title:"silently altered"}))).toThrow();
  expect(uow.read(tx=>tx.reviewer.finding(finding.id))).toEqual(finding);
 });
 it("retains only selected bytes while preserving the original source hash and global ranges",()=>{
  const prefix="outside-selection-private-marker\n".repeat(4),file={...record.files[0]!,hash:textHash(prefix+text),contentHash:textHash(text),startLineOffset:4};
  record={...record,files:[file],scope:{kind:"selection",paths:[file.path],selection:{path:file.path,startLine:4,endLine:4+text.split("\n").length-1},patchRevisionId:null}};record={...record,snapshotDigest:snapshot(record)};
  const candidate=analyzeReviewFiles(record.files)[0]!;finding={...finding,...candidate,snapshotDigest:record.snapshotDigest};
  seed();const persisted=uow.read(tx=>tx.reviewer.review(record.id));
  expect(persisted?.files[0]?.hash).toBe(textHash(prefix+text));expect(JSON.stringify(persisted)).not.toContain("outside-selection-private-marker");expect(uow.read(tx=>tx.reviewer.finding(finding.id))?.citation.startLine).toBeGreaterThanOrEqual(4);
 });
 it("rejects forged citations, association substitution and unearned reproduced status",()=>{
  uow.write(tx=>tx.reviewer.saveReview(record));
  for(const changed of [{...finding,citation:{...finding.citation,fileHash:"0".repeat(64)}},{...finding,citation:{...finding.citation,excerpt:"different source"}},{...finding,sessionId:id(99)},{...finding,verification:"reproduced" as const}])expect(()=>uow.write(tx=>tx.reviewer.saveFinding(changed))).toThrow();
 });
 it("retains human disposition independently of stale/not-observed evidence and requires a later review for resolution",()=>{
  seed();const accepted={...finding,lifecycle:"accepted" as const,dispositionReason:"Human accepts this candidate for investigation"};
  uow.write(tx=>tx.reviewer.saveFinding(accepted));uow.write(tx=>tx.reviewer.saveFinding({...accepted,evidenceState:"not_observed"}));
  expect(uow.read(tx=>tx.reviewer.finding(finding.id))).toMatchObject({lifecycle:"accepted",evidenceState:"not_observed"});
  expect(()=>uow.write(tx=>tx.reviewer.saveFinding({...accepted,lifecycle:"resolved"}))).toThrow();
  uow.write(tx=>tx.reviewer.saveReview({...record,state:"completed",finishedAt:time}));
  const later={...record,id:id(4),parentReviewId:record.id,createdAt:"2026-12-09T12:01:00.000Z"};
  uow.write(tx=>tx.reviewer.saveReview(later));uow.write(tx=>tx.reviewer.saveReview({...later,state:"completed",finishedAt:time}));
  uow.write(tx=>tx.reviewer.saveFinding({...accepted,lifecycle:"resolved",resolutionReviewId:later.id,dispositionReason:"Human reviewed the descendant snapshot"}));
  expect(uow.read(tx=>tx.reviewer.finding(finding.id))?.lifecycle).toBe("resolved");
 });
 it("saves review evidence and events atomically and never loses existing comments on rollback",()=>{
  expect(()=>uow.write(tx=>{tx.reviewer.saveReview(record);tx.reviewer.saveFinding(finding);tx.events.append(record.sessionId,{kind:"log",level:"info",message:"fixture review"},{traceId:id(8)});throw Error("injected rollback");})).toThrow("injected rollback");
  expect(uow.read(tx=>tx.reviewer.reviews(record.sessionId))).toEqual([]);expect(uow.read(tx=>tx.events.replay(record.sessionId,0,100))).toEqual([]);
 });
 it.each(["review","finding"])("detects valid-JSON %s corruption on read",kind=>{
  seed();uow.close();const db=new DatabaseSync(tmp.db);
  try{if(kind==="review"){const changed={...record,modelDigest:"f".repeat(64)};db.prepare("UPDATE reviewer_reviews SET review_json=? WHERE id=?").run(canonicalJson(changed),record.id);}else db.prepare("UPDATE reviewer_findings SET finding_json=? WHERE id=?").run(canonicalJson({...finding,title:"corrupt valid JSON"}),finding.id);}finally{db.close();}
  uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(85),clock:fixedClock()});
  expect(()=>uow.read(tx=>kind==="review"?tx.reviewer.review(record.id):tx.reviewer.finding(finding.id))).toThrow();
 });
 it("retains a rejected finding and original evidence across database restart",()=>{
  seed();uow.write(tx=>tx.reviewer.saveFinding({...finding,lifecycle:"rejected",verification:"false_positive",dispositionReason:"Distinct business rules remain independent"}));
  uow.close();uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(82),clock:fixedClock()});
  expect(uow.read(tx=>tx.reviewer.findings(record.id))).toMatchObject([{lifecycle:"rejected",verification:"false_positive",citation:finding.citation}]);expect(uow.read(tx=>tx.reviewer.reviews(id(99)))).toEqual([]);
 });
 it("records pending human correction intent without inventing an approved plan or permitting model self-acceptance",()=>{
  seed();const accepted={...finding,lifecycle:"accepted" as const,dispositionReason:"Human selected this finding"};uow.write(tx=>tx.reviewer.saveFinding(accepted));
  uow.write(tx=>tx.reviewer.saveFinding({...accepted,lifecycle:"fixing"}));
  expect(uow.read(tx=>tx.reviewer.finding(finding.id))).toMatchObject({lifecycle:"fixing",correctionPlanId:null,dispositionReason:accepted.dispositionReason});
  expect(()=>uow.write(tx=>tx.reviewer.saveFinding({...finding,id:id(8),lifecycle:"accepted"}))).toThrow();
 });
 it("inherits a rejection only from the same ancestral fingerprint and preserves rejected findings during re-review",()=>{
  seed();const reason="Human keeps the independent rule";uow.write(tx=>tx.reviewer.saveFinding({...finding,lifecycle:"rejected",dispositionReason:reason}));uow.write(tx=>tx.reviewer.saveReview({...record,state:"completed",finishedAt:time}));
  const later={...record,id:id(5),parentReviewId:record.id};uow.write(tx=>tx.reviewer.saveReview(later));
  const successor={...finding,id:id(6),reviewId:later.id,supersedes:finding.id,lifecycle:"rejected" as const,dispositionReason:reason};
  uow.write(tx=>tx.reviewer.saveFinding(successor));
  expect(uow.read(tx=>tx.reviewer.finding(successor.id))?.lifecycle).toBe("rejected");
  expect(uow.read(tx=>tx.reviewer.finding(finding.id))?.dispositionReason).toBe(reason);
  expect(()=>uow.write(tx=>tx.reviewer.saveFinding({...successor,id:id(7),fingerprint:"f".repeat(64)}))).toThrow();
 });
 it("upgrades a Phase06 database without changing existing session data",()=>{
  uow.close();tmp.cleanup();tmp=tempDir();const old=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(83),clock:fixedClock(),migrations:MIGRATIONS.filter(m=>m.version<=6)});
  old.write(tx=>tx.sessions.insert(createSession({id:id(1),workspaceId:"workspace",mode:"REVIEWER",policy:"AUTO",createdAt:time}).session));old.close();
  uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(84),clock:fixedClock(),migrations:MIGRATIONS.filter(m=>m.version<=7)});expect(uow.info.schemaVersion).toBe(7);expect(uow.read(tx=>tx.sessions.get(id(1)))?.policy).toBe("AUTO");expect(uow.read(tx=>tx.reviewer.reviews(id(1)))).toEqual([]);
 });
});
