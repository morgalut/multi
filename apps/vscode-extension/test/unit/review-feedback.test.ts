import {expect,it,vi} from 'vitest';
import {automaticEditFiles} from '../../src/project-files.js';
vi.mock('../../src/project-files.js',()=>({automaticEditFiles:vi.fn(async()=>['hello.sh','greeting.sh'])}));
import {WorkflowEditor,type WorkflowContext} from '../../src/workflow/editor.js';
const revision='00000000-0000-4000-8000-000000000001',digest='a'.repeat(64);
function fixture(){
 vi.mocked(automaticEditFiles).mockClear();
 let comments:Array<{status:string;body:string;path:string}>=[],current=true,editors='original',patchDigest=digest;
 const request=vi.fn(async(method:string)=>{if(method==='patch.get')return {patchDigest,state:'review_pending',revision:{files:[{path:'hello.sh'}]}};if(method==='patch.comments.list')return {comments,nextCursor:null};throw Error('Unexpected mutation '+method);});
 const context={workspaceRoot:'/project',session:{id:revision,mode:'CODE',status:'active'},assertCurrent(){if(!current)throw Error('scope changed');},editorDigest:()=>{if(editors==='changed')throw Error('Unsaved editors changed.');return editors;},request} as unknown as WorkflowContext;
 const ui={input:vi.fn<(options:unknown)=>Promise<string|undefined>>(async()=>''),confirm:vi.fn<(title:string,detail:string,label:string)=>Promise<boolean>>(async()=>false),info:vi.fn()};
 const requestReviewComment=vi.fn(async()=>{comments=[...comments,{status:'open',path:'hello.sh',body:'[File] Print the corrected greeting'}];});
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

it('asks for clarification of retained filename-only comments before model consent',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'[File] hello.sh'}]);
 await f.editor.fixReviewComments(revision,digest,'Local estimate');expect(f.requestReviewComment).toHaveBeenCalledOnce();
 expect(f.ui.confirm.mock.calls[0]?.[1]).toContain('[File] hello.sh');expect(f.ui.confirm.mock.calls[0]?.[1]).toContain('Print the corrected greeting');
});
it('cancelling filename clarification keeps it unprocessed and calls no model',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'[File] hello.sh'}]);f.requestReviewComment.mockImplementation(async()=>{});
 await f.editor.fixReviewComments(revision,digest,'Local estimate');expect(f.requestReviewComment).toHaveBeenCalledOnce();expect(f.ui.confirm).not.toHaveBeenCalled();
});

it('asks consent for automatic project destinations without requesting a typed path',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'[File] why is not split file'}]);
 await f.editor.fixReviewComments(revision,digest,'Local estimate');expect(f.ui.input).not.toHaveBeenCalled();expect(automaticEditFiles).not.toHaveBeenCalled();expect(f.ui.confirm.mock.calls[0]?.[1]).toContain('Project folder: /project');
});
it('denied split consent keeps comments and starts no file-selection inference',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'[File] split file'}]);
 await f.editor.fixReviewComments(revision,digest,'Local estimate');expect(automaticEditFiles).not.toHaveBeenCalled();expect(f.request.mock.calls.every(([m])=>m.startsWith('patch.'))).toBe(true);
});
it('includes automatically proposed project destinations in the exact correction plan',async()=>{
 const f=fixture();f.setComments([{status:'open',path:'hello.sh',body:'[File] split file'}]);f.ui.confirm.mockResolvedValue(true);
 await expect(f.editor.fixReviewComments(revision,digest,'Local estimate')).rejects.toThrow('Unexpected mutation workflow.plan.create');
 expect(f.ui.input).not.toHaveBeenCalled();expect(automaticEditFiles).toHaveBeenCalledOnce();expect(f.request).toHaveBeenCalledWith('workflow.plan.create',expect.objectContaining({parentRevisionId:revision,scope:['hello.sh','greeting.sh']}));
});
