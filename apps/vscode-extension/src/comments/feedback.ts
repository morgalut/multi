import {posix} from 'node:path';
import {PatchPath} from '@agent-studio/contracts';
/** Deterministic clarification for a common input mistake; no semantic quality or permission judgment. */
export function isFileNameOnlyFeedback(path:string,body:string):boolean{
 const text=body.replace(/^\[File\]\s*/,'').trim();
 return !text||text===path||text===path.split('/').at(-1);
}
export function hasReviewChangeRequest(comments:readonly {path:string;body:string;status:string}[]):boolean{
 return comments.some(comment=>comment.status!=='resolved'&&!isFileNameOnlyFeedback(comment.path,comment.body));
}
export const REVIEW_FEEDBACK_HINT='Describe what should change, for example: fix the movement controls or change the greeting. A filename alone does not describe a correction.';

export function extendReviewScope(current:readonly string[],text:string,root:string):string[]{
 if(text.length>4096)throw Error('File list is too long.');
 const paths=[...current,...text.split(/[,\n]/).map(value=>value.trim()).filter(Boolean).map(value=>PatchPath.parse(posix.isAbsolute(value)?posix.relative(root,value):value))];
 const unique=[...new Set(paths)];if(unique.length>8)throw Error('A correction can include at most eight project files.');return unique;
}
