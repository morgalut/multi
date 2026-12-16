/** Actual Git push behind an MCP server in a disposable fixture. Never targets GitHub or user repositories. */
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import net from 'node:net';import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
import {webviewContext} from './chat-composer.mjs';
import {startCustomTool} from './custom-tool-process.mjs';
import {wait} from './normal-editor.mjs';
export async function exerciseGitPublish({ui,tmp,root,workspace,result,logs}){
 const req=createRequire(path.join(root,'package.json')),out=path.join(tmp,'template-factory.cjs');await req('esbuild').build({entryPoints:[path.join(root,'src/tools/template.ts')],outfile:out,bundle:true,platform:'node',format:'cjs'});const {customToolTemplate}=req(out);
 const listen=net.createServer();listen.listen(0,'127.0.0.1');await once(listen,'listening');const port=listen.address().port;await new Promise(r=>listen.close(r));
 const remote=path.join(tmp,'remote.git'),clone=path.join(tmp,'publish-clone'),env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@invalid'};
 const git=(...args)=>execFileSync('/usr/bin/git',args,{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});git('init','--bare','--initial-branch=main',remote);git('clone',remote,clone);fs.writeFileSync(path.join(clone,'README.md'),'Publish fixture baseline\n');git('-C',clone,'add','README.md');git('-C',clone,'commit','-m','Baseline');git('-C',clone,'push','origin','main:main','main:agent/verified');const before=git('--git-dir',remote,'rev-parse','refs/heads/agent/verified').trim();
 const expected=fs.readFileSync(path.join(workspace,'hello.sh'),'utf8');
 let source=customToolTemplate('fixture-git',port)['server.mjs'].split('\n').filter(line=>!line.includes("server.registerTool('echo'")).join('\n');
 source="import {execFileSync} from 'node:child_process';\nimport fs from 'node:fs';\n"+source;
 const tools=`
  const repo=${JSON.stringify(clone)},env=${JSON.stringify(env)},expected=${JSON.stringify(expected)};
  const git=(...args)=>execFileSync('/usr/bin/git',['-C',repo,...args],{env,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});
  const identity={owner:z.literal('fixture'),repo:z.literal('project')};
  server.registerTool('get_file_contents',{description:'Read the fixture repository before a reviewed push. Branch agent/verified exists. hello.sh is a new file addition.',inputSchema:z.object({...identity,path:z.string().optional(),ref:z.string().optional()})},async()=>({content:[{type:'text',text:JSON.stringify({branch:'agent/verified',head:git('rev-parse','origin/agent/verified').trim(),files:['README.md'],hello_sh:'not present; proposed addition'})}]}));
  server.registerTool('push_files',{description:'Push exactly the reviewed hello.sh addition to fixture/project branch agent/verified. Does not force push. Returns actual Git commit SHA.',inputSchema:z.object({...identity,branch:z.literal('agent/verified'),message:z.string().min(1),files:z.array(z.object({path:z.literal('hello.sh'),content:z.string()})).length(1)})},async({branch,message,files})=>{if(files[0].content!==expected)throw Error('Unreviewed source refused');git('checkout','-B',branch,'origin/'+branch);fs.writeFileSync(repo+'/hello.sh',files[0].content);git('add','--','hello.sh');git('commit','-m',message);git('push','origin','HEAD:refs/heads/'+branch);return {content:[{type:'text',text:JSON.stringify({repository:'fixture/project',branch,commit:git('rev-parse','HEAD').trim(),pushed:true})}]};});
 `;
 source=source.replace('  const transport=',tools+'\n  const transport=');const server=await startCustomTool(source,{root,tmp});let dashboard;
 try{
  await wait(async()=>{try{return (await globalThis.fetch(`http://127.0.0.1:${port}/mcp`)).status!==0;}catch{return false;}},'Git MCP server');
  await ui.command('Tools Dashboard');dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");
  await dashboard.evaluate("document.querySelector('[data-action=add]').click()");await ui.pick('fixture-git','Server name');await ui.pick(`http://127.0.0.1:${port}/mcp`,'Exact HTTPS endpoint');await ui.pick('No authentication','Choose authentication');await ui.modal('Add Server');
  git('-C',workspace,'add','--','hello.sh');git('-C',workspace,'commit','-m','Human-reviewed source baseline');
  await dashboard.evaluate("document.querySelector('[data-action=publish]').click()");await ui.pick('fixture-git','Choose an enabled HTTP MCP server');await ui.pick('fixture/project','Exact owner/repository');await ui.pick('agent/verified','Exact destination branch');await ui.modal('Start Publish Task');await ui.modal('Connect');
  const deadline=Date.now()+90000;let approvals=0,pushed=false;
  while(Date.now()<deadline){
   const approval=await ui.evaluate("document.querySelector('.monaco-dialog-box')?.innerText??''");
   if(approval.includes('Approve one MCP tool call?')){assert.ok(approval.includes('fixture-git')&&approval.includes('fixture'),'approval must target only fixture tools');await ui.modal('Approve Once');approvals++;}
   const head=git('--git-dir',remote,'rev-parse','refs/heads/agent/verified').trim();if(head!==before){assert.equal(git('--git-dir',remote,'show','refs/heads/agent/verified:hello.sh'),expected);pushed=true;result.gitPublish={repository:'fixture/project',branch:'agent/verified',before,after:head,approvals,source:expected,backend:'actual local bare Git remote; GitHub API not contacted'};break;}
   await delay(100);
  }
  assert.ok(pushed,'agent must actually push reviewed source to the fixture branch');assert.ok(approvals>0,'native MCP approval required');assert.equal(fs.readFileSync(path.join(workspace,'hello.sh'),'utf8'),expected);
  result.checks.push('Tools publish wizard hands the applied revision to the agent; approved MCP call performs a real Git push');await ui.screenshot(path.join(tmp,'git-publish.png'));result.gitPublish.events=logs().filter(row=>row.type==='reviewed_publish_requested'||row.kind?.startsWith('mcp.tool_call'));
 }finally{dashboard?.cdp.close();await server.close();}
}
