/** Real local Git/VS Code/runtime/native execution. Inference and approval clicks are explicit fixtures. */
import * as assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import * as vscode from 'vscode';
import type {AgentStudioTestApi} from '../../../src/extension.js';
import {getApi} from './common.js';
export function registerPhase15():void{if(process.env['AS_E2E_PHASE']!=='15')return;
 suite('Agent Studio E2E — local Git setup and retained task recovery',function(){
  this.timeout(90000);let api:AgentStudioTestApi;const root=process.env['AS_E2E_WORKSPACE']!,source=()=>readFileSync(join(root,'main.sh'),'utf8');let original:string;
  const action=async(action:string)=>{const v=api.viewState().edit!;await api.postWebviewMessage({type:'editAction',action,requestId:v.requestId,sessionId:v.sessionId,planRevisionId:v.planRevisionId,planDigest:v.planDigest,taskId:v.taskId,patchRevisionId:v.patchRevisionId});};
  suiteSetup(async()=>{api=await getApi();original=source();await vscode.commands.executeCommand('agentStudio.setMode.code');});
  test('a missing repository shows the exact cause and retains the requested task',async()=>{
   assert.equal(existsSync(join(root,'.git')),false);api.scriptModelUi(['["main.sh"]']);await vscode.commands.executeCommand('agentStudio.editSelectedFiles','Update the greeting in main.sh');await delay(30);
   const v=api.viewState().edit;assert.equal(v?.state,'refused',JSON.stringify(v));assert.match(v.error!,/Git repository/);assert.equal(v.instruction,'Update the greeting in main.sh');assert.equal(v.taskId,null);assert.ok(api.modelUiPrompts().some(p=>p.title==='Local Git setup is needed'));assert.equal(source(),original);
  });
  test('planning continues without Git or a file edit resend',async()=>{
   const before=api.events().filter(e=>e.payload.kind==='workflow.model_result').length;await action('plan');
   const deadline=Date.now()+10000;while(api.viewState().activeRun&&Date.now()<deadline)await delay(50);
   assert.equal(api.session()?.mode,'PLAN');assert.ok(api.events().some(e=>e.payload.kind==='model.stream_started'&&e.payload.mode==='PLAN'));assert.equal(api.events().filter(e=>e.payload.kind==='workflow.model_result').length,before);assert.equal(existsSync(join(root,'.git')),false);assert.equal(source(),original);
  });
  test('Project Git creates local metadata while leaving source and credentials unstaged',async()=>{
   api.scriptModelUi(['Create local Git']);await api.postWebviewMessage({type:'projectAction',action:'projectGit'});assert.equal(existsSync(join(root,'.git')),true);assert.equal(source(),original);assert.match(readFileSync(join(root,'.env'),'utf8'),/keep-local/);
   const git=(vscode.extensions.getExtension('vscode.git')!.exports as {getAPI:(v:number)=>{openRepository:(uri:vscode.Uri)=>Promise<{state:{HEAD?:{commit?:string};indexChanges:unknown[]}}>}}).getAPI(1),repo=await git.openRepository(vscode.Uri.file(root));assert.equal(repo.state.HEAD?.commit,undefined);assert.equal(repo.state.indexChanges.length,0);
   assert.ok(api.modelUiMessages().some(m=>/first local commit/.test(m)));
  });
  test('an empty Git history gives a specific repair popup and keeps the task',async()=>{
   api.scriptModelUi(['["main.sh"]']);await action('retry');await delay(30);const v=api.viewState().edit;assert.equal(v?.state,'refused',JSON.stringify(v));assert.match(v.error!,/Git could not validate|initial commit/);assert.equal(v.instruction,'Update the greeting in main.sh');assert.equal(v.taskId,null);assert.equal(source(),original);
  });
  test('an explicit user baseline allows retry, a native diff and real isolated verification',async()=>{
   // Fixture simulates the user's reviewed local baseline, not an automatic product commit.
   const env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
   for(const args of [['add','--','main.sh','README.md','.gitignore'],['-c','commit.gpgsign=false','commit','--quiet','-m','User-reviewed initial baseline']])execFileSync('/usr/bin/git',['-C',root,...args],{env,timeout:5000});
   writeFileSync(join(root,'notes.txt'),'User-owned new project file\n');
   api.scriptModelUi(['["main.sh"]']);await action('retry');await delay(30);
   assert.match(api.viewState().edit?.error??'',/untracked workspace content/);assert.ok(api.modelUiPrompts().some(p=>p.title==='Review untracked project files'));assert.equal(source(),original);
   execFileSync('/usr/bin/git',['-C',root,'add','--','notes.txt'],{env,timeout:5000});
   api.scriptModelUi(['["main.sh"]']);await action('retry');await delay(30);
   assert.match(api.viewState().edit?.error??'',/Git index differs/);assert.ok(api.modelUiPrompts().some(p=>p.title==='Review staged project changes'));assert.equal(readFileSync(join(root,'notes.txt'),'utf8'),'User-owned new project file\n');assert.equal(source(),original);
   execFileSync('/usr/bin/git',['-C',root,'-c','commit.gpgsign=false','commit','--quiet','-m','User-reviewed new file'],{env,timeout:5000});
   api.scriptModelUi(['["main.sh"]']);await action('retry');const v=api.viewState().edit;assert.equal(v?.state,'review_pending',JSON.stringify(v));assert.equal(api.session()?.mode,'CODE');assert.equal(source(),original);
   api.scriptModelUi(['["/bin/busybox","printf","Git setup verified\\n"]','Approve Once']);await vscode.commands.executeCommand('agentStudio.patch.runTest');assert.ok(api.patchState().selected?.tests.every(t=>t.state==='passed'));assert.equal(source(),original);
  });
  test('existing Git is reused and the old task remains reviewable',async()=>{
   const before=api.modelUiPrompts().filter(p=>p.title==='Create local Git repository?').length;api.scriptModelUi([]);await api.postWebviewMessage({type:'projectAction',action:'projectGit'});assert.equal(api.modelUiPrompts().filter(p=>p.title==='Create local Git repository?').length,before);assert.equal(api.viewState().edit?.state,'review_pending');assert.equal(source(),original);
  });
 });
}
