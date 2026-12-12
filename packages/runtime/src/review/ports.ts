import type { PatchView,ReviewComment } from "@agent-studio/contracts";
export interface ReviewRepository{
 get(id:string):PatchView|undefined;
 list(sessionId:string):PatchView[];
 save(view:PatchView):void;
 comments(revisionId:string):ReviewComment[];
 comment(id:string):ReviewComment|undefined;
 saveComment(comment:ReviewComment):void;
}
