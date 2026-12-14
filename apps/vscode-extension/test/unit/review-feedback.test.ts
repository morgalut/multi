import {expect,it,vi} from 'vitest';
import {WorkflowEditor,type WorkflowContext} from '../../src/workflow/editor.js';
const revision='00000000-0000-4000-8000-000000000001',digest='a'.repeat(64);
function fixture(){
 let comments:Array<{status:string;body:string;path:string}>=[],current=true,editors='original',patchDigest=digest;
 const request=vi.fn(async(method:string)=>{if(method==='patch.get')return {patchDigest,state:'review_pending',revision:{files:[{path:'hello.sh'}]}};if(method==='patch.comments.list')return {comments,nextCursor:null};throw Error('Unexpected mutation '+method);});
 const context={session:{id:revision,mode:'CODE',status:'active'},assertCurrent(){if(!current)throw Error('scope changed');},editorDigest:()=>editors,request} as unknown as WorkflowContext;
 const ui={confirm:vi.fn<(title:string,detail:string,label:string)=>Promise<boolean>>(async()=>false),info:vi.fn()};
 const requestReviewComment=vi.fn(async()=>{comments=[{status:'open',path:'hello.sh',body:'[File] Print the corrected greeting'}];});
 const editor=Object.create(WorkflowEditor.prototype) as WorkflowEditor;
 Object.assign(editor,{checkedContext:async()=>context,ui,requestReviewComment});
 return {editor,request,ui,requestReviewComment,setComments:(value:typeof comments)=>{comments=value;},stale:()=>{current=false;},changeEditors:()=>{editors='changed';},changePatch:()=>{patchDigest='b'.repeat(64);}};
}
it('offers feedback entry on the displayed revision and reads the saved comment before consent',async()=>{
 const f=fixture();await f.editor.fixReviewComments(revision,digest,'Local estimate');
 expect(f.requestReviewComment).toHaveBeenCalledExactlyOnceWith(revision,['hello.sh']);
 expect(f.request.mock.calls.filter(([m])=>m==='patch.comments.list')).toHaveLength(2);
 expect(f.ui.confirm.mock.calls[0]?.[1]).toContain('Print the corrected greeting');
 expect(f.request.mock.calls.every(([m])=>m.startsWith('patch.'))).toBe(true);
});
it('cancelling feedback is a no-op without inference or approvals',async()=>{
 const f=fixture();f.requestReviewComment.mockImplementation(async()=>{});
 await expect(f.editor.fixReviewComments(revision,digest,'Local estimate')).resolves.toBeUndefined();
 expect(f.ui.confirm).not.toHaveBeenCalled();expect(f.ui.info).toHaveBeenCalled();
});
it('uses existing unresolved comments without opening a new feedback prompt',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'Existing feedback'}]);
 await f.editor.fixReviewComments(revision,digest,'Local estimate');expect(f.requestReviewComment).not.toHaveBeenCalled();expect(f.ui.confirm).toHaveBeenCalledOnce();
});
it.each(['scope','editors','patch'] as const)('refuses changed %s after feedback entry before any inference',async change=>{
 const f=fixture();f.requestReviewComment.mockImplementation(async()=>{if(change==='scope')f.stale();if(change==='editors')f.changeEditors();if(change==='patch')f.changePatch();});
 await expect(f.editor.fixReviewComments(revision,digest,'Local estimate')).rejects.toThrow(/changed/);
 expect(f.ui.confirm).not.toHaveBeenCalled();expect(f.request.mock.calls.every(([m])=>m.startsWith('patch.'))).toBe(true);
});
