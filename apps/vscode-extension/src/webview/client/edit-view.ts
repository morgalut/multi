import {projectRecovery} from '../../project-recovery.js';
/** Editing state is a bounded projection; only anchored intents leave the webview. */
import type {EditView,EditActionRequest,WebviewToExtension} from '../messages.js';
export function createEditView(post:(message:WebviewToExtension)=>void){
 const node=document.createElement('section');node.className='edit-card';node.hidden=true;node.setAttribute('aria-label','Requested file edits');
 const progress=document.createElement('div'),step=document.createElement('span'),elapsed=document.createElement('span');progress.className='edit-progress';step.setAttribute('role','status');step.setAttribute('aria-live','polite');elapsed.className='edit-elapsed';progress.append(step,elapsed);
 const heading=document.createElement('strong'),request=document.createElement('p'),model=document.createElement('div'),files=document.createElement('ul'),verification=document.createElement('div'),detail=document.createElement('p'),actions=document.createElement('div');
 request.className='edit-instruction';model.className='notice';files.className='edit-files';detail.className='edit-detail';actions.className='bar edit-actions';
 const estimate=document.createElement('pre');estimate.className='notice';estimate.style.whiteSpace='pre-wrap';
 const advanced=document.createElement('details'),advancedTitle=document.createElement('summary'),advancedActions=document.createElement('div');advancedTitle.textContent='More options';advancedActions.className='bar';advanced.append(advancedTitle,advancedActions);
 node.append(heading,progress,request,model,estimate,files,verification,detail,actions,advanced);
 const collaborate=document.createElement('button');collaborate.type='button';collaborate.textContent='Choose task models';collaborate.addEventListener('click',()=>{const v=current;if(v)post({type:'collaborateEdit',requestId:v.requestId,sessionId:v.sessionId,planRevisionId:v.planRevisionId,planDigest:v.planDigest,taskId:v.taskId,patchRevisionId:v.patchRevisionId});});actions.append(collaborate);
 let current:EditView|null=null,fileRows='';
 const tick=()=>{const start=current?.progressStartedAt??current?.startedAt;elapsed.textContent=start?`${Math.max(0,Math.floor((Date.now()-Date.parse(start))/1000))}s`:'';};
 const timer=window.setInterval(()=>{if(current?.busy)tick();},1000);window.addEventListener('beforeunload',()=>window.clearInterval(timer),{once:true});
 const buttons=new Map<EditActionRequest['action'],HTMLButtonElement>();
 for(const [action,label] of [['plan','Continue planning'],['retry','Retry after setup'],['review','Review changes'],['verify','Check files'],['apply','Approve changes'],['rollback','Undo changes'],['cancel','Cancel task'],['refresh','Update status'],['fixComments','Ask for changes'],['resolveComments','Mark comment fixed']] as const){
  const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset['editAction']=action;
  if(action==='apply')button.className='primary';
  button.addEventListener('click',()=>{const view=current;if(!view||button.disabled)return;post({type:'editAction',action,requestId:view.requestId,sessionId:view.sessionId,planRevisionId:view.planRevisionId,planDigest:view.planDigest,taskId:view.taskId,patchRevisionId:view.patchRevisionId});});
  buttons.set(action,button);(['rollback','cancel','refresh','resolveComments'].includes(action)?advancedActions:actions).append(button);
 }
 return {node,render(view:EditView|null|undefined){
  current=view??null;node.hidden=!current;if(!current)return;
  const v=current;node.dataset['state']=v.state;node.setAttribute('aria-busy',String(v.busy));progress.hidden=!v.busy;step.textContent=v.progressDetail??(v.state==='locating'?'Finding relevant files':v.state==='generating'?'Model generating changes':v.state==='staging'?'Preparing review diff':'Processing the requested action');tick();
  heading.textContent=v.uncertain?'Edit outcome unconfirmed':v.stale?'Edit scope changed':v.state==='applied'?'Changes applied':v.state==='rolled_back'?'Changes rolled back':v.state==='review_pending'?'Edits ready for review':v.state==='locating'?'Working in your project':['running','requesting','generating','staging'].includes(v.state)?'Preparing your file edits':`File edits · ${v.state}`;
  if(!v.taskId&&!v.uncertain&&projectRecovery(v.error??''))heading.textContent='Task retained · project setup needed';
  request.textContent=v.instruction;model.textContent=`Model: ${v.model} · ${v.editCount} proposed file edit(s)`;
  // Rebuild rows only when they change, so a streaming answer cannot swallow a click or keyboard focus.
  const rows=JSON.stringify([v.requestId,v.planRevisionId,v.taskId,v.patchRevisionId,v.paths,v.state,v.busy,v.stale,v.uncertain]);
  if(rows!==fileRows){fileRows=rows;files.replaceChildren(...v.paths.map(path=>{const item=document.createElement('li');item.textContent=path;const comment=document.createElement('button');comment.type='button';comment.textContent='Add comment';comment.title='Add a review comment for this file';comment.hidden=!['review_pending','changes_requested'].includes(v.state);comment.disabled=v.busy||v.stale||v.uncertain||!v.patchRevisionId||!['review_pending','changes_requested'].includes(v.state);comment.addEventListener('click',()=>post({type:'editFileComment',requestId:v.requestId,sessionId:v.sessionId,planRevisionId:v.planRevisionId,planDigest:v.planDigest,taskId:v.taskId,patchRevisionId:v.patchRevisionId,path}));item.append(comment);return item;}));}
  estimate.hidden=!v.estimate;estimate.textContent=v.estimate??'';
  verification.textContent=`Check before approval: ${v.verification==='not_run'?'Not run':v.verification==='pending'?'Pending':v.verification==='passed'?'Passed':'Failed'}${v.testsRequired?' · required before Apply':''}`;
  detail.textContent=(v.reviewBlockers??0)>0?`${v.reviewBlockers} comment(s) need review. Mark satisfied comments fixed before the final approval.`:v.error??(v.uncertain?'Refresh saved state before another action. Requests are never resent automatically.':v.stale?'The session, model or policy changed. Refresh and review the current scope.':v.state==='applied'?'The files are saved in your project folder. Commit them in Git before asking for the next edit.':v.state==='rolled_back'?'The approved rollback restored the project files.':'Not in your project yet (project files unchanged). The main button checks the files, shows exactly what will be written, then saves them after you approve.');
  collaborate.hidden=!['failed','refused'].includes(v.state)||v.uncertain||v.busy;
  const blocked=v.busy||v.stale||v.uncertain;
  for(const [action,button] of buttons){
   button.disabled=blocked;
   button.hidden=action==='rollback'?v.state!=='applied':action==='verify'?!v.testsRequired||v.state!=='review_pending':action==='apply'?v.state!=='review_pending':action==='cancel'?!['running','generating','staging','review_pending'].includes(v.state):false;
   if(action==='plan'||action==='retry'){button.hidden=v.taskId!==null||!['failed','refused'].includes(v.state);button.disabled=blocked||v.uncertain||v.taskId!==null;continue;}
   if(action==='fixComments'||action==='resolveComments')button.hidden=!['review_pending','changes_requested'].includes(v.state);
   if(action==='refresh'){button.disabled=v.busy;button.hidden=['refused','failed'].includes(v.state)&&!v.uncertain&&!v.taskId;}
   if(action==='review')button.hidden=!v.patchRevisionId;
   if(action==='review')button.disabled=v.busy||!v.patchRevisionId;
   if(action==='cancel'&&['running','generating','staging'].includes(v.state))button.disabled=!v.taskId||v.uncertain;
   if(action==='verify'){button.textContent='Check files';button.hidden=!v.testsRequired||v.state!=='review_pending'||v.verification==='passed';}
   if(action==='apply'){button.hidden=!v.patchRevisionId||!['review_pending','changes_requested'].includes(v.state);button.textContent=(v.reviewBlockers??0)>0?'Review comments':v.changeKind==='create'?'Create files in project':v.changeKind==='delete'?'Apply changes (deletes files)':'Save changes to project';button.disabled=blocked||v.state!=='review_pending'||((v.reviewBlockers??0)===0&&v.verification==='failed');button.title=v.state==='changes_requested'?'Send comments to the model and review the revised diff before approving.':v.verification==='failed'?'The check failed. Ask for changes, then try again.':v.testsRequired&&v.verification!=='passed'?'Runs the suggested check (the files exist; it does not test the code), then asks you to approve the exact destination paths.':'Review exact destination paths and approve these file bytes.';}
   if(action==='fixComments')button.textContent='Ask for changes';
  }
  const cancelButton=buttons.get('cancel')!,cancelHome=['running','generating','staging'].includes(v.state)?actions:advancedActions;if(cancelButton.parentElement!==cancelHome)cancelHome.append(cancelButton);
  advanced.hidden=![...advancedActions.querySelectorAll('button')].some(button=>!button.hidden);
 }};
}
