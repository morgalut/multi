import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { canonicalJson, type WorkflowApprovalRecord, type WorkflowPlanView, type WorkflowTask } from "@agent-studio/contracts";
import { createSession } from "../src/domain/session.js";
import { MIGRATIONS } from "../src/persistence/migrations.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const textHash = (value: string) => createHash("sha256").update(value).digest("hex");
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12,"0")}`;
const timestamp = "2026-12-09T12:00:00.000Z";
const model = { connectionId: "fa4e0000-0000-4000-8000-000000000001", modelId: "fake-echo-1", providerKind: "fake" as const, capabilityVersion: "a".repeat(64), billing: "local" as const, dataPolicy: "local_only" as const, fallback: null };
let tmp: TempDir, uow: SqliteUnitOfWork, plan: WorkflowPlanView, approval: WorkflowApprovalRecord, task: WorkflowTask;
beforeEach(() => {
  tmp = tempDir(); uow = SqliteUnitOfWork.open(tmp.db, { ids: seqIds(66), clock: fixedClock() });
  uow.write(tx => tx.sessions.insert(createSession({ id:id(1), workspaceId:"workspace", mode:"CODE", policy:"MANUAL", createdAt:timestamp }).session));
  const revision = { id:id(2), planId:id(3), sessionId:id(1), workspaceId:"workspace", revision:1, baseCommit:"b".repeat(40), baseManifestHash:"c".repeat(64), instruction:"Add greeting", summary:"Add greeting", steps:["Edit a.txt"], scope:["a.txt"], acceptance:["Keep base text"], model, budget:{maxOutputTokens:1024,maxContextBytes:4096,timeoutMs:30000,maxEdits:4,maxRounds:2}, contextFiles:[{path:"a.txt",hash:textHash("before\n"),text:"before\n"}], feedback:[], parentPlanId:null, parentRevisionId:null, createdAt:timestamp };
  const pinnedRevision={...revision,modelDigest:"e".repeat(64)};
  plan = { revision:pinnedRevision, planDigest:hash(pinnedRevision), state:"proposed" };
  const request = {id:id(4),sessionId:id(1),workspaceId:"workspace",planRevisionId:id(2),planDigest:plan.planDigest,mode:"CODE" as const,policyVersion:0,modelDigest:plan.revision.modelDigest,baseManifestHash:revision.baseManifestHash,expiresAt:Date.parse(timestamp)+120000};
  approval = { request, requestDigest:hash(request), approvedAt:timestamp, consumedAt:null };
  task = {id:id(5),sessionId:id(1),planRevisionId:id(2),planDigest:plan.planDigest,approvalId:request.id,mode:"CODE",policyVersion:0,model,modelDigest:plan.revision.modelDigest,patchId:id(6),patchRevisionId:null,state:"running",contextDigest:"d".repeat(64),startedAt:timestamp,finishedAt:null,error:null,usage:null,editCount:0,proposedEdits:[],editsDigest:null};
});
afterEach(() => { uow.close(); tmp.cleanup(); });
const seed = () => uow.write(tx => {tx.workflow.savePlan(plan); tx.workflow.saveApproval(approval); tx.workflow.savePlan({...plan,state:"approved"});});

describe("durable immutable workflow records", () => {
  it("requires a transaction and rejects replacement of an approved plan or request", () => {
    seed();
    expect(() => uow.read(tx => tx.workflow.savePlan(plan))).toThrow();
    const changed = {...plan.revision,instruction:"silently widened"};
    expect(() => uow.write(tx => tx.workflow.savePlan({...plan,revision:changed,planDigest:hash(changed)}))).toThrow();
    expect(() => uow.write(tx => tx.workflow.saveApproval({...approval,request:{...approval.request,policyVersion:1}}))).toThrow();
    expect(uow.read(tx => tx.workflow.plan(plan.revision.id))?.revision.instruction).toBe("Add greeting");
  });

  it("consumes an exact approval once and retains task identity and proposed edits across restart", () => {
    seed();
    const consumed = {...approval,consumedAt:timestamp};
    uow.write(tx => {tx.workflow.saveApproval(consumed);tx.workflow.saveTask(task);});
    expect(() => uow.write(tx => tx.workflow.saveApproval(approval))).toThrow();
    const edits = [{path:"a.txt",beforeHash:plan.revision.contextFiles[0]!.hash,text:"after\n"}];
    const waiting: WorkflowTask = {...task,state:"waiting_approval",proposedEdits:edits,editsDigest:hash(edits)};
    uow.write(tx => tx.workflow.saveTask(waiting));
    expect(() => uow.write(tx => tx.workflow.saveTask({...waiting,proposedEdits:[],editsDigest:hash([])}))).toThrow();
    uow.close(); uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(67),clock:fixedClock()});
    expect(uow.read(tx => tx.workflow.task(task.id))).toEqual(waiting);
    uow.write(tx => tx.workflow.saveTask({...waiting,state:"interrupted",finishedAt:timestamp,error:{code:"UNKNOWN_OUTCOME",message:"Restart inspection requires a new plan approval"}}));
    expect(() => uow.write(tx => tx.workflow.saveTask(task))).toThrow();
    expect(uow.read(tx => tx.workflow.tasks(id(99)))).toEqual([]);
  });

  it("rejects cross-plan task/approval substitution and altered task scope identity", () => {
    seed(); uow.write(tx => tx.workflow.saveApproval({...approval,consumedAt:timestamp}));
    expect(() => uow.write(tx => tx.workflow.saveTask({...task,planDigest:"e".repeat(64)}))).toThrow();
    expect(() => uow.write(tx => tx.workflow.saveTask({...task,sessionId:id(99)}))).toThrow();
    uow.write(tx => tx.workflow.saveTask(task));
    expect(() => uow.write(tx => tx.workflow.saveTask({...task,patchId:id(80)}))).toThrow();
    expect(() => uow.write(tx => tx.workflow.saveApproval({...approval,request:{...approval.request,id:id(90),planDigest:"f".repeat(64)}}))).toThrow();
  });

  it("rolls back workflow data and its existing event stream together", () => {
    expect(() => uow.write(tx => {
      tx.workflow.savePlan(plan);
      tx.events.append(id(1),{kind:"log",level:"info",message:"plan created"},{traceId:id(9)});
      throw Error("injected commit failure");
    })).toThrow("injected commit failure");
    expect(uow.read(tx => tx.workflow.plans(id(1)))).toEqual([]);
    expect(uow.read(tx => tx.events.replay(id(1),0,100))).toEqual([]);
  });

  it("refuses dispatch before consumption and prevents another task using the same receipt", () => {
    seed();
    expect(()=>uow.write(tx=>tx.workflow.saveTask(task))).toThrow();
    uow.write(tx=>{tx.workflow.saveApproval({...approval,consumedAt:timestamp});tx.workflow.saveTask(task);});
    expect(()=>uow.write(tx=>tx.workflow.saveTask({...task,id:id(70)}))).toThrow();
    expect(()=>uow.write(tx=>tx.workflow.saveTask({...task,modelDigest:"f".repeat(64)}))).toThrow();
  });

  it("keeps displayed proposals immutable and rejects out-of-scope task evidence", () => {
    seed();uow.write(tx=>{tx.workflow.saveApproval({...approval,consumedAt:timestamp});tx.workflow.saveTask(task);});
    const edits=[{path:"outside.txt",beforeHash:"a".repeat(64),text:"not approved"}];
    expect(()=>uow.write(tx=>tx.workflow.saveTask({...task,state:"waiting_approval",proposedEdits:edits,editsDigest:hash(edits)}))).toThrow();
    uow.write(tx=>tx.workflow.saveTask({...task,state:"failed",finishedAt:timestamp,error:{code:"INVALID_MESSAGE",message:"invalid model output"}}));
    expect(()=>uow.write(tx=>tx.workflow.saveTask({...task,state:"failed",finishedAt:timestamp,error:{code:"INVALID_MESSAGE",message:"silently replaced evidence"}}))).toThrow();
  });

  it("uses immutable numbered plan successors and does not resurrect superseded authority", () => {
    seed();
    const next={...plan.revision,id:id(40),revision:2,instruction:"Revise greeting"};
    uow.write(tx=>{tx.workflow.savePlan({...plan,state:"superseded"});tx.workflow.savePlan({revision:next,planDigest:hash(next),state:"proposed"});});
    expect(()=>uow.write(tx=>tx.workflow.savePlan({...plan,state:"approved"}))).toThrow();
    expect(()=>uow.write(tx=>tx.workflow.saveApproval({...approval,request:{...approval.request,id:id(90)},requestDigest:hash({...approval.request,id:id(90)})}))).toThrow();
    const skipped={...next,id:id(41),revision:4};
    expect(()=>uow.write(tx=>tx.workflow.savePlan({revision:skipped,planDigest:hash(skipped),state:"proposed"}))).toThrow();
    expect(uow.read(tx=>tx.workflow.plans(id(1)))).toHaveLength(2);
  });

  it.each(["revision digest", "context hash"])("fails closed when valid JSON storage corruption changes the %s", kind => {
    seed();
    const changedRevision=kind==="revision digest" ? {...plan.revision,instruction:"Corrupted instruction"} : {...plan.revision,contextFiles:[{...plan.revision.contextFiles[0]!,text:"Corrupted source excerpt\n"}]};
    const corrupt={...plan,revision:changedRevision,planDigest:kind==="context hash"?hash(changedRevision):plan.planDigest};
    uow.close();
    const db=new DatabaseSync(tmp.db);
    db.prepare("UPDATE workflow_plans SET view_json=? WHERE id=?").run(canonicalJson(corrupt),plan.revision.id);
    db.close();
    uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(70),clock:fixedClock()});
    expect(()=>uow.read(tx=>tx.workflow.plan(plan.revision.id))).toThrow("plan digest and context hashes");
    expect(()=>uow.read(tx=>tx.workflow.plans(plan.revision.sessionId))).toThrow("plan digest and context hashes");
  });

  it("upgrades a Phase05 database in place and keeps earlier session data", () => {
    uow.close(); tmp.cleanup(); tmp=tempDir();
    const old=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(68),clock:fixedClock(),migrations:MIGRATIONS.filter(m=>m.version<=5)});
    old.write(tx=>tx.sessions.insert(createSession({id:id(1),workspaceId:"workspace",mode:"PLAN",policy:"MANUAL",createdAt:timestamp}).session));old.close();
    // Keep the accepted Phase05-to-Phase06 migration contract reproducible as later migrations are added.
    uow=SqliteUnitOfWork.open(tmp.db,{ids:seqIds(69),clock:fixedClock(),migrations:MIGRATIONS.filter(m=>m.version<=6)});
    expect(uow.info.schemaVersion).toBe(6);
    expect(uow.read(tx=>tx.sessions.get(id(1)))?.mode).toBe("PLAN");
    expect(uow.read(tx=>tx.workflow.plans(id(1)))).toEqual([]);
  });
});
