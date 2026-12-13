/** Pure comment anchors. Source/revision context is evidence, never authority to resolve feedback. */
import { createHash } from "node:crypto";
import { ReviewComment, canonicalJson } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
type Input=Pick<ReviewComment,"id"|"revisionId"|"patchId"|"path"|"side"|"startLine"|"endLine"|"body"|"blocking">;
const lines=(text:string)=>text.split(/\r?\n/);
function excerpt(text:string,start:number,end:number){
 const all=lines(text);if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>=all.length)throw new DomainError("INVALID_MESSAGE","review anchor is outside the file");
 const selectedText=all.slice(start,end+1).join("\n");if(Buffer.byteLength(selectedText)>8192)throw new DomainError("BUDGET_EXCEEDED","review selection exceeds anchor budget");
 return{selectedText,contextBefore:all.slice(Math.max(0,start-2),start).map(s=>s.slice(-512)),contextAfter:all.slice(end+1,end+3).map(s=>s.slice(0,512))};
}
export function anchorComment(input:Input,text:string):ReviewComment{
 const anchor=excerpt(text,input.startLine,input.endLine);
 const anchorHash=createHash("sha256").update(canonicalJson({...anchor,path:input.path,side:input.side})).digest("hex");
 return ReviewComment.parse({...input,...anchor,anchorHash,supersedes:null,status:"open",resolution:null});
}
export function remapComment(comment:ReviewComment,id:string,revisionId:string,text:string):ReviewComment{
 const all=lines(text);const selected=comment.selectedText.split("\n");const candidates:number[]=[];
 for(let start=0;start+selected.length<=all.length;start++){
  if(all.slice(start,start+selected.length).join("\n")!==comment.selectedText)continue;
  const before=all.slice(Math.max(0,start-comment.contextBefore.length),start).map(s=>s.slice(-512));
  const after=all.slice(start+selected.length,start+selected.length+comment.contextAfter.length).map(s=>s.slice(0,512));
  if(canonicalJson(before)===canonicalJson(comment.contextBefore)&&canonicalJson(after)===canonicalJson(comment.contextAfter))candidates.push(start);
 }
 const position=candidates.length===1?candidates[0]:undefined;
 return ReviewComment.parse({...comment,id,revisionId,supersedes:comment.id,...(position===undefined?{status:"outdated",blocking:true,resolution:null}:{startLine:position,endLine:position+selected.length-1})});
}
