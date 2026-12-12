/** Immutable reviewer provenance and explicit human lifecycle, on the existing database owner. */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson,ReviewerRecord,ReviewerFinding } from "@agent-studio/contracts";
import type { ReviewerRepository } from "../review/reviewer-ports.js";
import { DomainError } from "../domain/errors.js";
type Row=Record<string,unknown>;
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const textHash=(value:string)=>createHash("sha256").update(value).digest("hex");
const conflict=(message:string):never=>{throw new DomainError("CONFLICT",message);};
const reviewIdentity=(value:ReviewerRecord)=>({...value,state:undefined,finishedAt:undefined,usage:undefined,error:undefined});
const findingIdentity=(value:ReviewerFinding)=>({...value,lifecycle:undefined,dispositionReason:undefined,correctionPlanId:undefined,resolutionReviewId:undefined,evidenceState:undefined,verification:undefined});
const snapshot=(r:ReviewerRecord)=>hash({workspaceId:r.workspaceId,baseCommit:r.baseCommit,baseManifestHash:r.baseManifestHash,scope:r.scope,files:r.files});
export function reviewerRepository(db:DatabaseSync,requireTx:()=>void):ReviewerRepository{
 const readReview=(row:Row):ReviewerRecord=>{
  const value=ReviewerRecord.parse(JSON.parse(String(row["review_json"])));
  if(snapshot(value)!==value.snapshotDigest||value.files.some(f=>textHash(f.text)!==(f.contentHash??f.hash))||hash(reviewIdentity(value))!==row["identity_hash"])conflict("review immutable provenance/hash integrity failed");
  return value;
 };
 const review=(id:string)=>{const row=db.prepare("SELECT review_json,identity_hash FROM reviewer_reviews WHERE id=?").get(id);return row?readReview(row):undefined;};
 const ancestor=(descendant:ReviewerRecord,ancestorId:string):boolean=>{let current:ReviewerRecord|undefined=descendant;for(let n=0;n<128&&current?.parentReviewId;n++){if(current.parentReviewId===ancestorId)return true;current=review(current.parentReviewId);}return false;};
 const validateCitation=(value:ReviewerFinding,parent:ReviewerRecord)=>{
  if(value.sessionId!==parent.sessionId||value.workspaceId!==parent.workspaceId||value.snapshotDigest!==parent.snapshotDigest)conflict("finding must bind its exact session/workspace/review snapshot");
  const c=value.citation,file=parent.files.find(f=>f.path===c.path&&f.side===c.side);
  const offset=file?.startLineOffset??0;
  if(!file||file.hash!==c.fileHash||c.startLine<offset||c.endLine-offset>=file.text.split("\n").length||!c.excerpt.trim()||file.text.split("\n").slice(c.startLine-offset,c.endLine-offset+1).join("\n")!==c.excerpt)conflict("finding citation must bind exact observed file bytes and range");
  if(parent.scope.selection&&(c.path!==parent.scope.selection.path||c.startLine<parent.scope.selection.startLine||c.endLine>parent.scope.selection.endLine))conflict("finding citation exceeds selected lines");
 };
 const readFinding=(row:Row):ReviewerFinding=>{
  const value=ReviewerFinding.parse(JSON.parse(String(row["finding_json"]))),parent=review(value.reviewId);
  if(!parent)return conflict("finding immutable review is missing");
  if(hash(findingIdentity(value))!==row["identity_hash"]||![String(row["initial_verification"]),"disputed","false_positive"].includes(value.verification))conflict("finding immutable provenance integrity failed");
  validateCitation(value,parent);return value;
 };
 const finding=(id:string)=>{const row=db.prepare("SELECT finding_json,identity_hash,initial_verification FROM reviewer_findings WHERE id=?").get(id);return row?readFinding(row):undefined;};
 return{
  review,
  reviews:sid=>db.prepare("SELECT review_json,identity_hash FROM reviewer_reviews WHERE session_id=? ORDER BY rowid").all(sid).map(readReview),
  saveReview:input=>{
   requireTx();const value=ReviewerRecord.parse(input),old=review(value.id);
   if(snapshot(value)!==value.snapshotDigest||value.files.some(f=>textHash(f.text)!==(f.contentHash??f.hash)))conflict("review snapshot hashes must match observed bytes");
   const session=db.prepare("SELECT workspace_id FROM sessions WHERE id=?").get(value.sessionId);
   if(!session||session["workspace_id"]!==value.workspaceId)conflict("review belongs to another session/workspace");
   if(value.scope.selection){const f=value.files.find(f=>f.path===value.scope.selection!.path);if(!f||f.startLineOffset!==value.scope.selection.startLine||!f.contentHash||value.scope.selection.endLine-(f.startLineOffset??0)>=f.text.split("\n").length)conflict("review selection exceeds observed source");}
   if(value.parentReviewId){const previous=review(value.parentReviewId);if(!previous||previous.sessionId!==value.sessionId||previous.workspaceId!==value.workspaceId||value.parentReviewId===value.id)conflict("review lineage must retain session/workspace");}
   if(old){
    if(canonicalJson(reviewIdentity(old))!==canonicalJson(reviewIdentity(value)))conflict("review evidence identity is immutable");
    if(old.state!=="running"&&canonicalJson(old)!==canonicalJson(value))conflict("finished reviews cannot be replayed or replaced");
   }else{
    if(value.state!=="running"||value.finishedAt!==null||value.usage!==null||value.error!==null)conflict("reviews start without fabricated completion evidence");
    if(Number(db.prepare("SELECT COUNT(*) AS n FROM reviewer_reviews WHERE session_id=?").get(value.sessionId)?.["n"])>=128)throw new DomainError("BUDGET_EXCEEDED","review history quota reached");
   }
   if((value.state==="running")!==(value.finishedAt===null))conflict("review completion timestamp/state mismatch");
   db.prepare("INSERT INTO reviewer_reviews(id,session_id,review_json,identity_hash) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET review_json=excluded.review_json").run(value.id,value.sessionId,canonicalJson(value),hash(reviewIdentity(value)));
  },
  finding,
  findings:id=>db.prepare("SELECT finding_json,identity_hash,initial_verification FROM reviewer_findings WHERE review_id=? ORDER BY id").all(id).map(readFinding),
  saveFinding:input=>{
   requireTx();const value=ReviewerFinding.parse(input),old=finding(value.id),parent=review(value.reviewId);
   if(!parent)return conflict("finding requires a captured review");validateCitation(value,parent);
   if(old){
    if(canonicalJson(findingIdentity(old))!==canonicalJson(findingIdentity(value)))conflict("finding body/citations/source identity are immutable");
    if(value.verification!==old.verification&&!["disputed","false_positive"].includes(value.verification))conflict("valid citations cannot promote semantic verification");
    if(old.correctionPlanId!==null&&old.correctionPlanId!==value.correctionPlanId||old.resolutionReviewId!==null&&old.resolutionReviewId!==value.resolutionReviewId)conflict("finding correction/resolution lineage cannot be replaced");
   }else{
    const prior=value.supersedes?finding(value.supersedes):undefined;
    if(value.supersedes&&(!prior||prior.sessionId!==value.sessionId||prior.workspaceId!==value.workspaceId||prior.fingerprint!==value.fingerprint||!ancestor(parent,prior.reviewId)))conflict("finding supersession must retain matching evidence ancestry");
    const inheritedRejection=prior?.lifecycle==="rejected"&&value.lifecycle==="rejected"&&value.dispositionReason===prior.dispositionReason;
    const observedReopening=prior?.lifecycle==="resolved"&&value.lifecycle==="reopened"&&value.dispositionReason===null;
    const newOpen=value.lifecycle==="open"&&value.dispositionReason===null;
    if(!["supported","unverified"].includes(value.verification)||!(newOpen||inheritedRejection||observedReopening)||value.correctionPlanId!==null||value.resolutionReviewId!==null)conflict("new findings are candidates, never self-approved or proven");
    if(Number(db.prepare("SELECT COUNT(*) AS n FROM reviewer_findings WHERE review_id=?").get(value.reviewId)?.["n"])>=128)throw new DomainError("BUDGET_EXCEEDED","finding quota reached");
   }
   if(!["open","reopened"].includes(value.lifecycle)&&!value.dispositionReason?.trim())conflict("human finding disposition requires a retained reason");
   if(value.correctionPlanId){const plan=db.prepare("SELECT session_id FROM workflow_plans WHERE id=?").get(value.correctionPlanId);if(!plan||plan["session_id"]!==value.sessionId)conflict("correction plan belongs to another session");}
   if(value.lifecycle==="fixing"&&!value.correctionPlanId&&(!old||!["accepted","fixing"].includes(old.lifecycle)))conflict("pending correction intent requires a previously accepted human finding");
   if(value.resolutionReviewId){const resolution=review(value.resolutionReviewId);if(!resolution||resolution.state!=="completed"||resolution.sessionId!==value.sessionId||resolution.workspaceId!==value.workspaceId||!ancestor(resolution,value.reviewId))conflict("resolution must reference a completed descendant review");}
   if(value.lifecycle==="resolved"&&!value.resolutionReviewId)conflict("resolution requires later observed evidence and human reason");
   const initial=old?String(db.prepare("SELECT initial_verification FROM reviewer_findings WHERE id=?").get(value.id)?.["initial_verification"]):value.verification;
   db.prepare("INSERT INTO reviewer_findings(id,review_id,finding_json,identity_hash,initial_verification) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET finding_json=excluded.finding_json").run(value.id,value.reviewId,canonicalJson(value),hash(findingIdentity(value)),initial);
  },
 };
}
