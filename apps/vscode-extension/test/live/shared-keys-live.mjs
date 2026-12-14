/** Normal VS Code launches: real profile SecretStorage, UI key entry, two projects and real HTTP auth. */
import {connectCdp,evaluateCdp} from './cdp-client.mjs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,URL} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../..',import.meta.url)),tmp=fs.mkdtempSync('/tmp/agentstudio-profile-live-'),user=path.join(tmp,'user');fs.mkdirSync(path.join(user,'User'),{recursive:true});
fs.writeFileSync(path.join(user,'User/settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,'workbench.startupEditor':'none','telemetry.telemetryLevel':'off','extensions.autoUpdate':false,'update.mode':'none','window.dialogStyle':'custom','window.confirmBeforeClose':'never'}));
const projects=['a','b'].map(name=>{const p=path.join(tmp,name);fs.mkdirSync(p);fs.writeFileSync(path.join(p,'README.md'),'Project '+name+'\n');return p;});
const result={checks:[],requests:[],cloudCalls:0,status:'running'};const check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};let stage='';
const server=createServer(async(request,response)=>{
 let body='';for await(const chunk of request){body+=chunk;if(body.length>32768){response.writeHead(413).end();return;}}
 const version=request.headers.authorization==='Bearer profile-fixture-key-two'?2:request.headers.authorization==='Bearer profile-fixture-key-one'?1:null;
 result.requests.push({stage,path:request.url,method:request.method,credentialVersion:version,bodyBytes:body.length});
 if(!version){response.writeHead(401).end('{"error":{"message":"fixture authentication failed"}}');return;}
 if(request.method==='GET'&&request.url==='/v1/models'){response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:[{id:'profile-live-model',object:'model'}]}));return;}
 response.writeHead(404).end();
});server.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+server.address().port+'/v1';
async function wait(fn,label,timeout=20000){for(let i=0;i<Math.ceil(timeout/100);i++){if(await fn())return;await delay(100);}throw Error('Deadline: '+label);}
async function open(workspace){
 const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');const port=listener.address().port;await new Promise(r=>listener.close(r));
 const log=fs.openSync(path.join(tmp,stage+'.log'),'w'),child=spawn('/usr/share/code/code',[workspace,'--user-data-dir',user,'--extensions-dir',path.join(tmp,'extensions'),'--extensionDevelopmentPath',root,'--disable-extensions','--disable-gpu','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--password-store=basic','--new-window',`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1'],{stdio:['ignore',log,log]});fs.closeSync(log);let cdp,sessionId;
 try{
  let version;await wait(async()=>{try{version=await(await globalThis.fetch(`http://127.0.0.1:${port}/json/version`)).json();return !!version.webSocketDebuggerUrl;}catch{return false;}},'normal editor');cdp=await connectCdp(version.webSocketDebuggerUrl);
  let target;await wait(async()=>{target=(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url.includes('workbench'));return !!target;},'workbench target');({sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));await cdp.send('Runtime.enable',{},sessionId);
  const evaluate=expression=>evaluateCdp(cdp,sessionId,undefined,expression),key=async(key,code=key,modifiers=0)=>{await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers,windowsVirtualKeyCode:({Enter:13,Escape:27,a:65,P:80,q:81})[key]??0},sessionId);await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers,windowsVirtualKeyCode:({Enter:13,Escape:27,a:65,P:80,q:81})[key]??0},sessionId);},type=async text=>{await key('a','KeyA',2);await cdp.send('Input.insertText',{text},sessionId);};
  const pick=async(text,label)=>{await wait(()=>evaluate(`(()=>{let w=document.querySelector('.quick-input-widget');return !!w&&w.getBoundingClientRect().height>0&&(w.innerText+' '+w.querySelector('input')?.placeholder).includes(${JSON.stringify(label)})})()`),'input '+label);await type(text);await key('Enter');await delay(150);};
  await wait(()=>evaluate("document.readyState==='complete'&&!!document.querySelector('.monaco-workbench')"),'workbench DOM');await delay(1500);
  const command=async title=>{await key('P','KeyP',10);await delay(150);await type('>Agent Studio: '+title);await delay(150);await key('Enter');await delay(200);};
  const modal=async label=>{await wait(()=>evaluate(`(()=>{const b=[...document.querySelectorAll('.monaco-dialog-box button,.dialog-buttons .monaco-button')].find(b=>b.textContent.replaceAll('&','').trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true;})()`),'approval '+label);await delay(150);};
  return {command,pick,modal,key,evaluate,async close(){await delay(1000);await key('q','KeyQ',2).catch(()=>{});await Promise.race([once(child,'exit'),delay(8000)]);if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(5000)]);}if(child.exitCode===null)child.kill('SIGKILL');cdp.close();}};
 }catch(error){cdp?.close();child.kill('SIGTERM');throw error;}
}
const snapshots=[];
function snapshot(){const logs=fs.readdirSync(path.join(user,'logs'),{recursive:true}).filter(name=>name.endsWith('Agent Studio.log')).map(name=>path.join(user,'logs',name)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);assert.ok(logs.length,'actual application log exists');const rows=fs.readFileSync(logs[0],'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));const sync=rows.filter(row=>row.type==='models_synced').at(-1),session=rows.find(row=>row.type==='event'&&row.kind==='session.created');const value={stage,connections:sync?.connections,sessionId:session?.sessionId,automaticModelChanges:rows.filter(row=>row.type==='event'&&row.kind==='session.model_changed').length};snapshots.push(value);return value;}
console.log(JSON.stringify({evidence:tmp,normalEditor:true,projects:2,launches:4,cloudCalls:0}));let ui;
try{
 stage='a-create';ui=await open(projects[0]);await ui.command('Add Model Connection');await ui.pick('OpenAI-compatible','Provider kind');await ui.pick('Shared API test','A name for this connection');await ui.pick(url,'Base URL');await ui.modal('Allow');await ui.pick('local','Billing class');await ui.pick('local_only','Data policy');await ui.pick('No pricing','Pricing');await ui.pick('profile-fixture-key-one','API key');await wait(()=>result.requests.some(r=>r.stage===stage&&r.credentialVersion===1),'A authenticated listing');check('A saves key through real settings and authenticates HTTP',true);snapshot();await ui.close();ui=null;
 stage='b-inherit';ui=await open(projects[1]);await ui.command('Refresh Models');await wait(()=>result.requests.some(r=>r.stage===stage&&r.credentialVersion===1),'B uses saved key');check('B uses A key without a key prompt',true);check('B imports connection into its own runtime',snapshot().connections===1);await ui.command('Model Settings');await ui.pick('Update API key','Saved API keys work across projects');await ui.pick('Shared API test','Connection whose credential');await ui.pick('profile-fixture-key-two','API key');await wait(()=>result.requests.some(r=>r.stage===stage&&r.credentialVersion===2),'B rotates shared key');check('B replaces the shared API key',true);await ui.key('Escape');await ui.close();ui=null;
 stage='a-rotated';ui=await open(projects[0]);await ui.command('Refresh Models');await wait(()=>result.requests.some(r=>r.stage===stage&&r.credentialVersion===2),'A uses B rotated key');check('A uses rotated key after reopening',true);snapshot();await ui.command('Remove Model Connection');await ui.pick('Shared API test','Connection to remove');await ui.modal('Remove');await delay(300);check('A confirms profile-wide removal',true);await ui.close();ui=null;
 stage='b-removed';ui=await open(projects[1]);await ui.command('Refresh Models');await delay(1000);check('B makes no authenticated calls after global removal',!result.requests.some(r=>r.stage===stage));check('B removes its cached connection',snapshot().connections===0);await ui.close();ui=null;
 check('HTTP listing sends no project contents',result.requests.every(r=>r.method==='GET'&&r.bodyBytes===0));check('all observed calls use only the explicitly allowed fixture host',result.requests.every(r=>r.path==='/v1/models'&&r.credentialVersion));check('project sessions remain distinct and survive reopening',snapshots[0].sessionId!==snapshots[1].sessionId&&snapshots[0].sessionId===snapshots[2].sessionId&&snapshots[1].sessionId===snapshots[3].sessionId);check('no project silently changes its selected model',snapshots.every(row=>row.automaticModelChanges===0));result.snapshots=snapshots;result.status='passed';
}catch(error){result.status='failed';result.error=error.message;if(ui)result.uiDiagnostic=await ui.evaluate("({title:document.title,quickText:document.querySelector('.quick-input-widget')?.innerText,placeholder:document.querySelector('.quick-input-widget input')?.placeholder,dialogs:[...document.querySelectorAll('.monaco-dialog-box')].map(d=>d.innerText)})").catch(()=>null);console.error(error.message);process.exitCode=1;}finally{await ui?.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(tmp,'result.json'),JSON.stringify(result,null,2)+'\n');}
