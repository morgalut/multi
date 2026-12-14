/** Editing state is a bounded projection; only anchored intents leave the webview. */
import type {EditView,EditActionRequest,WebviewToExtension} from '../messages.js';
export function createEditView(post:(message:WebviewToExtension)=>void){
 const node=document.createElement('section');node.className='edit-card';node.hidden=true;node.setAttribute('aria-label','Requested file edits');
 const progress=document.createElement('div'),step=document.createElement('span'),elapsed=document.createElement('span');progress.className='edit-progress';step.setAttribute('role','status');step.setAttribute('aria-live','polite');elapsed.className='edit-elapsed';progress.append(step,elapsed);
 const heading=document.createElement('strong'),request=document.createElement('p'),model=document.createElement('div'),files=document.createElement('ul'),verification=document.createElement('div'),detail=document.createElement('p'),actions=document.createElement('div');
 request.className='edit-instruction';model.className='notice';files.className='edit-files';detail.className='edit-detail';actions.className='bar edit-actions';
 node.append(heading,progress,request,model,files,verification,detail,actions);
 let current:EditView|null=null;
 const tick=()=>{const start=current?.progressStartedAt??current?.startedAt;elapsed.textContent=start?`${Math.max(0,Math.floor((Date.now()-Date.parse(start))/1000))}s`:'';};
 const timer=window.setInterval(()=>{if(current?.busy)tick();},1000);window.addEventListener('beforeunload',()=>window.clearInterval(timer),{once:true});
 const buttons=new Map<EditActionRequest['action'],HTMLButtonElement>();
 for(const [action,label] of [['review','View diff'],['verify','Run verification'],['apply','Apply to project files'],['rollback','Roll back'],['cancel','Cancel edits'],['refresh','Refresh status']] as const){
  const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset['editAction']=action;
  if(action==='apply')button.className='primary';
  button.addEventListener('click',()=>{const view=current;if(!view||button.disabled)return;post({type:'editAction',action,requestId:view.requestId,sessionId:view.sessionId,planRevisionId:view.planRevisionId,planDigest:view.planDigest,taskId:view.taskId,patchRevisionId:view.patchRevisionId});});
  buttons.set(action,button);actions.append(button);
 }
 return {node,render(view:EditView|null|undefined){
  current=view??null;node.hidden=!current;if(!current)return;
  const v=current;node.dataset['state']=v.state;node.setAttribute('aria-busy',String(v.busy));progress.hidden=!v.busy;step.textContent=v.progressDetail??(v.state==='locating'?'Finding relevant files':v.state==='generating'?'Model generating changes':v.state==='staging'?'Preparing review diff':'Processing the requested action');tick();
  heading.textContent=v.uncertain?'Edit outcome unconfirmed':v.stale?'Edit scope changed':v.state==='applied'?'Changes applied':v.state==='rolled_back'?'Changes rolled back':v.state==='review_pending'?'Edits ready for review':v.state==='locating'?'Working in your project':['running','requesting','generating','staging'].includes(v.state)?'Preparing your file edits':`File edits · ${v.state}`;
  request.textContent=v.instruction;model.textContent=`Model: ${v.model} · ${v.editCount} proposed file edit(s)`;
  files.replaceChildren(...v.paths.map(path=>{const item=document.createElement('li');item.textContent=path;return item;}));
  verification.textContent=`Verification command: ${v.verification==='not_run'?'Not run':v.verification==='pending'?'Pending':v.verification==='passed'?'Passed':'Failed'}${v.testsRequired?' · required before Apply':''}`;
  detail.textContent=v.error??(v.uncertain?'Refresh saved state before another action. Requests are never resent automatically.':v.stale?'The session, model or policy changed. Refresh and review the current scope.':v.state==='applied'?'The approved revision was applied to project files.':v.state==='rolled_back'?'The approved rollback restored the project files.':'Changes remain in private scratch; project files unchanged until you approve Apply.');
  const blocked=v.busy||v.stale||v.uncertain;
  for(const [action,button] of buttons){
   button.disabled=blocked;
   button.hidden=action==='rollback'?v.state!=='applied':action==='verify'?!v.testsRequired||v.state!=='review_pending':action==='apply'?v.state!=='review_pending':action==='cancel'?!['running','generating','staging','review_pending'].includes(v.state):false;
   if(action==='refresh')button.disabled=v.busy;
   if(action==='review')button.disabled=v.busy||!v.patchRevisionId;
   if(action==='cancel'&&['running','generating','staging'].includes(v.state))button.disabled=!v.taskId||v.uncertain;
   if(action==='apply')button.textContent=v.testsRequired&&v.verification!=='passed'?'Verify & apply':'Apply to project files';
  }
 }};
}
