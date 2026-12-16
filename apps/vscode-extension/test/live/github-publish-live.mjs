/** Opt-in real GitHub publishing proof. Existing account login is used only with explicit owner authorization. */
import {Buffer} from 'node:buffer';import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import process from 'node:process';import assert from 'node:assert/strict';import {setTimeout as delay} from 'node:timers/promises';
import {webviewContext} from './chat-composer.mjs';import {wait} from './normal-editor.mjs';
export async function exerciseRealGitHubPublish({ui,tmp,workspace,result,logs}){
 const repository=process.env.AS_GITHUB_REPOSITORY;if(!repository||!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository))throw Error('Explicit AS_GITHUB_REPOSITORY is required for the real-service test.');
 const [owner,repo]=repository.split('/'),branch='agentstudio/live-v019-'+Date.now(),expected=fs.readFileSync(path.join(workspace,'hello.sh'),'utf8');
 const api=(endpoint,args=[])=>JSON.parse(execFileSync('gh',['api',endpoint,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:20000}));
 const identity=api('user');assert.equal(identity.login,owner,'Real-service test is restricted to the authenticated owner repository.');
 const base=api(`repos/${repository}/git/ref/heads/main`).object.sha;
 // Fixture setup creates an isolated target branch; the agent's actual file push is tested below.
 api(`repos/${repository}/git/refs`,['-X','POST','-f','ref=refs/heads/'+branch,'-f','sha='+base]);
 const env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@invalid'};
 for(const args of [['add','--','hello.sh'],['commit','--no-gpg-sign','-m','Human-reviewed fixture baseline']])execFileSync('/usr/bin/git',['-C',workspace,...args],{env,stdio:['ignore','pipe','pipe']});
 result.githubPublish={repository,branch,base,account:identity.login,setup:'Test setup creates the branch and commits the local reviewed baseline; the application agent must push the file via MCP.',approvals:[]};let dashboard;
 try{
  await ui.command('Tools Dashboard');dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");await dashboard.evaluate("document.querySelector('[data-action=github]').click()");await ui.modal('Add Server');
  const credential=execFileSync('gh',['auth','token'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();await ui.pick(credential,'Stored separately from model credentials');
  await dashboard.evaluate("document.querySelector('[data-action=publish]').click()");await ui.pick('github','Choose an enabled HTTP MCP server');await ui.pick(repository,'Exact owner/repository');await ui.pick(branch,'Exact destination branch');await ui.modal('Start Publish Task');await ui.modal('Connect');
  const deadline=Date.now()+120000;let found=false,lastRead=0,remoteSha;
  while(Date.now()<deadline){
   const modal=await ui.evaluate("document.querySelector('.monaco-dialog-box')?.innerText??''");
   if(modal.includes('Approve one MCP tool call?')){
    const argsLine=modal.match(/^Arguments \(secrets redacted\): (.+)$/m);assert.ok(argsLine,'Native approval must show exact arguments');const args=JSON.parse(argsLine[1]);
    const tool=modal.match(/^Tool: (.+)$/m)?.[1]??'';const allowed=['get_file_contents','get_commit','list_branches','push_files'].find(name=>tool.includes('__'+name+'_'));
    let valid=!!allowed&&args.owner===owner&&args.repo===repo;
    if(allowed==='push_files')valid=valid&&args.branch===branch&&Array.isArray(args.files)&&args.files.length===1&&args.files[0].path==='hello.sh'&&args.files[0].content===expected;
    if(!valid){await ui.modal('Cancel');throw Error('Model proposed arguments outside the reviewed GitHub fixture scope. Native approval denied.');}
    result.githubPublish.approvals.push({tool,repository,branch:args.branch??args.ref??null});await ui.modal('Approve Once');
   }
   if(Date.now()-lastRead>1500){lastRead=Date.now();try{const file=api(`repos/${repository}/contents/hello.sh`,['-f','ref='+branch,'-X','GET']);if(file.content){assert.equal(Buffer.from(file.content,'base64').toString('utf8'),expected);remoteSha=file.sha;found=true;}}catch{/* Not present before the agent's actual push. */}}
   if(found&&logs().some(row=>row.kind==='model.stream_finished'))break;
   await delay(100);
  }
  assert.ok(found,'The installed application agent must actually push the reviewed file to GitHub.');
  assert.ok(result.githubPublish.approvals.some(entry=>entry.tool.includes('__push_files_')),'A native exact-arguments approval must precede the actual push.');
  const head=api(`repos/${repository}/git/ref/heads/${branch}`).object.sha;assert.notEqual(head,base);result.githubPublish.commit=head;result.githubPublish.fileSha=remoteSha;result.githubPublish.url=`https://github.com/${repository}/tree/${branch}`;
  assert.ok(logs().some(row=>row.kind==='mcp.tool_call_result'),'Native tool result evidence is required');
  result.checks.push('Installed real-model agent pushes the exact applied file to a real GitHub branch through native-approved MCP');await ui.screenshot(path.join(tmp,'real-github-push.png'));await wait(()=>logs().some(row=>row.kind==='model.stream_finished'),'agent finishes the real GitHub task',60000);
 }finally{dashboard?.cdp.close();}
}
