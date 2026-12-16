/** Installed Production UI -> custom source -> actual SDK server -> native-approved real-model tool call. */
import {openEditor,wait} from './normal-editor.mjs';
import {composer,webviewContext} from './chat-composer.mjs';
import {startCustomTool} from './custom-tool-process.mjs';
import {fileURLToPath,URL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import fs from 'node:fs';import path from 'node:path';import process from 'node:process';import console from 'node:console';import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../..',import.meta.url)),tmp=fs.mkdtempSync('/tmp/agentstudio-tools-live-'),user=path.join(tmp,'user'),workspace=path.join(tmp,'project');fs.mkdirSync(workspace);fs.mkdirSync(path.join(user,'User'),{recursive:true});
fs.writeFileSync(path.join(user,'User/settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,'workbench.startupEditor':'none','telemetry.telemetryLevel':'off','extensions.autoUpdate':false,'update.mode':'none','window.dialogStyle':'custom','window.confirmBeforeClose':'never'}));fs.writeFileSync(path.join(workspace,'README.md'),'Tools acceptance baseline\n');
const env={PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@invalid'};
for(const args of [['init','--quiet','--initial-branch=main'],['add','README.md'],['commit','--quiet','--no-gpg-sign','-m','Reviewed baseline']])execFileSync('/usr/bin/git',args,{cwd:workspace,env});
const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');const port=listener.address().port;await new Promise(r=>listener.close(r));
const result={status:'running',checks:[],cloudCalls:0,startedAt:new Date().toISOString()};const check=(name,ok)=>{assert.ok(ok,name);result.checks.push(name);};let ui,dashboard,chat,server;
const logs=()=>{const folder=path.join(user,'logs');if(!fs.existsSync(folder))return [];return fs.readdirSync(folder,{recursive:true}).filter(n=>n.endsWith('Agent Studio.log')).flatMap(n=>fs.readFileSync(path.join(folder,n),'utf8').split('\n').filter(Boolean).map(row=>JSON.parse(row)));};
console.log(JSON.stringify({evidence:tmp,port}));
try{
 execFileSync('/usr/share/code/bin/code',['--user-data-dir',user,'--extensions-dir',path.join(tmp,'extensions'),'--install-extension',path.join(root,'agent-studio-vscode-linux-x64.vsix'),'--force'],{timeout:60000});
 ui=await openEditor({root,tmp,user,workspace,stage:'tools',installed:true});await ui.command('Tools Dashboard');
 dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");
 check('Tools dashboard is available in installed Production',logs().some(r=>r.type==='activated'&&r.extensionMode==='Production'));
 await dashboard.evaluate("document.querySelector('[data-action=create]').click()");await ui.pick('live-echo','Lowercase tool name');await ui.pick(String(port),'Loopback HTTP port');await ui.modal('Create Tool');
 await wait(()=>logs().some(r=>r.type==='custom_tool_created'),'custom tool files');const entry=logs().find(r=>r.type==='custom_tool_created');result.folder=entry.folder;
 check('editable source and pinned package are created outside the project',fs.existsSync(path.join(entry.folder,'server.mjs'))&&!entry.folder.startsWith(workspace));
 check('new MCP config starts disabled',JSON.parse(fs.readFileSync(path.join(entry.folder,'config.json'),'utf8')).enabled===false);
 await ui.command('Tools Dashboard');dashboard.cdp.close();dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");await dashboard.evaluate("document.querySelector('[data-action=refresh]').click()");await wait(()=>dashboard.evaluate("document.getElementById('servers').innerText.includes('disabled')"),'disabled dashboard card');
 await ui.screenshot(path.join(tmp,'dashboard.png'));
 server=await startCustomTool(fs.readFileSync(path.join(entry.folder,'server.mjs'),'utf8'),{root,tmp});
 await wait(async()=>{try{const r=await globalThis.fetch(`http://127.0.0.1:${port}/mcp`,{headers:{Origin:'https://not-authorized.invalid'}});return r.status===403;}catch{return false;}},'actual server origin refusal');check('generated server rejects an external browser Origin',true);
 await dashboard.evaluate("document.querySelector('[data-action=toggle]').click()");await ui.pick('live-echo','Choose a configured server');await ui.modal('Enable');
 await dashboard.evaluate("document.querySelector('[data-action=connect]').click()");await ui.pick('live-echo','Choose a configured server');await ui.modal('Connect');
 await wait(()=>dashboard.evaluate("document.getElementById('servers').innerText.includes('connected')&&document.getElementById('tools').innerText.includes('echo')"),'real SDK server discovered');check('dashboard connects and discovers the actual generated MCP tool',true);
 await ui.command('Model Settings');await ui.pick('Connect local Ollama (no API key)','Saved API keys');await ui.pick('Tools real model','A name for this connection');await ui.pick('http://127.0.0.1:11434','Base URL');await ui.modal('Allow');await ui.pick('Use qwen3:4b','Use installed weights');
 await ui.evaluate("document.querySelector('.activitybar [aria-label*=\"Agent Studio\"]')?.click()");chat=await composer(ui.port);await chat.evaluate("document.querySelector('[data-mode=CODE]').click()");await wait(()=>chat.evaluate("document.querySelector('[data-mode=CODE]').getAttribute('aria-pressed')==='true'"),'CODE');await chat.evaluate("document.querySelector('.chat-mode-button').click()");
 await ui.command('Tools Dashboard');dashboard.cdp.close();dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");await dashboard.evaluate("document.querySelector('[data-action=connect]').click()");await ui.pick('live-echo','Choose a configured server');await ui.modal('Connect');await wait(()=>dashboard.evaluate("document.getElementById('servers').innerText.includes('connected')"),'CODE-scoped MCP connection');
 if(process.env.AS_GITHUB_LIVE!=='1'){
 await chat.evaluate("(()=>{const input=document.querySelector('textarea');input.value='Call the connected live-echo MCP echo tool with text exactly dashboard-verified. Return the actual tool result.';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer-actions button.primary').click();})()");
 await wait(()=>ui.evaluate("document.querySelector('.monaco-dialog-box')?.innerText.includes('Approve one MCP tool call?')"),'exact tool approval',60000);result.approval=await ui.evaluate("document.querySelector('.monaco-dialog-box').innerText");check('requested tool argument is visible in native approval',result.approval.includes('dashboard-verified'));await ui.screenshot(path.join(tmp,'tool-approval.png'));
 await ui.modal('Approve Once');await wait(()=>chat.evaluate("document.body.innerText.includes('Tool result: ok')&&document.body.innerText.includes('dashboard-verified')"),'native-approved tool result',60000);
 result.tool=logs().find(r=>r.kind==='mcp.tool_call_result');check('real qwen3 model calls generated tool through native exact approval',!!result.tool);
 check('custom server hints grant no automatic approval',logs().some(r=>r.kind==='mcp.tool_call_decided')); 
 }
 check('original project remains unchanged',fs.readdirSync(workspace).sort().join('|')==='.git|README.md');await ui.screenshot(path.join(tmp,'tool-result.png'));
 if(process.env.AS_GITHUB_LIVE==='1'){
  await ui.command('Tools Dashboard');dashboard.cdp.close();dashboard=await webviewContext(ui.port,"document.querySelector('h1')?.textContent==='Tools'");
  await dashboard.evaluate("document.querySelector('[data-action=github]').click()");await ui.modal('Add Server');
  const credential=execFileSync('gh',['auth','token'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  await ui.pick(credential,'Stored separately from model credentials');
  await dashboard.evaluate("document.querySelector('[data-action=connect]').click()");await ui.pick('github','Choose a configured server');await ui.modal('Connect');
  await wait(()=>dashboard.evaluate("document.getElementById('servers').innerText.includes('github')&&document.getElementById('tools').innerText.includes('push_files')"),'actual authenticated GitHub tool discovery',60000);
  check('installed Production connects to official GitHub MCP with actual user credential and discovers push_files',true);
  await ui.screenshot(path.join(tmp,'github-connected.png'));
 }
 result.status='passed';
}catch(error){result.status='failed';result.error=error.message;result.dialog=await ui?.evaluate("document.querySelector('.monaco-dialog-box')?.innerText??document.querySelector('.quick-input-widget')?.innerText").catch(()=>null);result.dashboard=await dashboard?.evaluate('document.body.innerText').catch(()=>null);await ui?.screenshot(path.join(tmp,'failure.png')).catch(()=>{});process.exitCode=1;
}finally{result.events=logs();result.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(tmp,'result.json'),JSON.stringify(result,null,2)+'\n');dashboard?.cdp.close();chat?.cdp.close();await ui?.close();await server?.close();console.log(JSON.stringify({status:result.status,error:result.error,checks:result.checks,evidence:tmp}));}
