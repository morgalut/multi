/** Review metadata shares the existing SQLite owner. Native owns source blobs/receipts/apply state. */
import type { DatabaseSync } from "node:sqlite";
import { PatchView,ReviewComment,canonicalJson } from "@agent-studio/contracts";
import type { ReviewRepository } from "../review/ports.js";
import { DomainError } from "../domain/errors.js";
const view=(row:Record<string,unknown>)=>PatchView.parse(JSON.parse(String(row["view_json"])));
const comment=(row:Record<string,unknown>)=>ReviewComment.parse(JSON.parse(String(row["comment_json"])));
export function reviewRepository(db:DatabaseSync,requireTx:()=>void):ReviewRepository{
 const get=(id:string)=>{const row=db.prepare("SELECT view_json FROM patch_revisions WHERE id=?").get(id);return row?view(row):undefined;};
 const getComment=(id:string)=>{const row=db.prepare("SELECT comment_json FROM review_comments WHERE id=?").get(id);return row?comment(row):undefined;};
 return{
  get,list:sid=>db.prepare("SELECT view_json FROM patch_revisions WHERE session_id=? ORDER BY patch_id,revision_number").all(sid).map(view),
  save:input=>{requireTx();const v=PatchView.parse(input);const old=get(v.revision.id);
   if(old&&(old.patchDigest!==v.patchDigest||canonicalJson(old.revision)!==canonicalJson(v.revision)))throw new DomainError("CONFLICT","immutable patch revision cannot be replaced");
   db.prepare("INSERT INTO patch_revisions(id,session_id,patch_id,revision_number,view_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET view_json=excluded.view_json").run(v.revision.id,v.revision.sessionId,v.revision.patchId,v.revision.revision,canonicalJson(v));},
  comments:id=>db.prepare("SELECT comment_json FROM review_comments WHERE revision_id=? ORDER BY id").all(id).map(comment),
  comment:getComment,
  saveComment:input=>{requireTx();const c=ReviewComment.parse(input);const old=getComment(c.id);
   const parent=get(c.revisionId);const previous=c.supersedes===null?undefined:getComment(c.supersedes);
   if(!parent||parent.revision.patchId!==c.patchId)throw new DomainError("CONFLICT","comment must belong to its immutable patch revision");
   if(c.supersedes!==null&&(!previous||previous.patchId!==c.patchId||previous.revisionId===c.revisionId||previous.path!==c.path||previous.side!==c.side))throw new DomainError("CONFLICT","remapped comment must retain its earlier feedback reference");
   if(!old&&Number(db.prepare("SELECT COUNT(*) AS n FROM review_comments WHERE revision_id=?").get(c.revisionId)?.["n"])>=200)throw new DomainError("BUDGET_EXCEEDED","review comment quota reached");
   if(old&&canonicalJson({...old,status:c.status,resolution:c.resolution})!==canonicalJson(c))throw new DomainError("CONFLICT","comment body and anchor are immutable");
   db.prepare("INSERT INTO review_comments(id,revision_id,comment_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET comment_json=excluded.comment_json").run(c.id,c.revisionId,canonicalJson(c));},
 };
}
