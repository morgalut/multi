import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {playGame} from './game-browser.mjs';
import {createHash} from 'node:crypto';
import {connectCdp,evaluateCdp} from './cdp-client.mjs';
const result={test:'actual chat composer creates a tic tac toe game',prompt:'Create a tic tac toe game',checks:[],cloudCalls:0,startedAt:new Date().toISOString()};
const check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};
async function wait(predicate,label,timeout=180000){const end=performance.now()+timeout;for(let n=0;n<Math.ceil(timeout/100)+1;n++){if(await predicate())return;if(performance.now()>end)break;await delay(100);}throw Error('Deadline: '+label);}
async function composer(port){
 let version;await wait(async()=>{try{version=await(await globalThis.fetch(`http://127.0.0.1:${port}/json/version`)).json();return !!version.webSocketDebuggerUrl;}catch{return false;}},'editor CDP',20000);
 const cdp=await connectCdp(version.webSocketDebuggerUrl),contexts=[];cdp.on(row=>{if(row.method==='Runtime.executionContextCreated')contexts.push({sessionId:row.sessionId,contextId:row.params.context.id});});
 const targets=(await cdp.send('Target.getTargets')).targetInfos;
 for(const target of targets.filter(t=>['page','iframe','webview'].includes(t.type))){try{const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});await cdp.send('Runtime.enable',{},sessionId);}catch{/* unrelated target */}}
 let found;await wait(async()=>{for(const context of contexts){try{if(await evaluateCdp(cdp,context.sessionId,context.contextId,"!!(document.querySelector('.edit-mode-button')&&document.querySelector('textarea'))")){found=context;return true;}}catch{/* stale context */}}return false;},'actual Agent Studio composer',15000);
 return {cdp,...found,evaluate:expression=>evaluateCdp(cdp,found.sessionId,found.contextId,expression)};
}
export const run=async()=>{
 let ui;
 try{
  const api=await vscode.extensions.getExtension('agent-studio-dev.agent-studio-vscode').activate();await api.whenStarted();check('protocol15 runtime ready',api.protocolVersion()===15);
  api.scriptModelUi(['Connect local Ollama (no API key)','Real game acceptance',process.env.AS_GAME_OLLAMA_URL??'http://127.0.0.1:11434','Allow']);await vscode.commands.executeCommand('agentStudio.modelSettings');api.scriptModelUi(['Browse local models','Real game acceptance','Use qwen3:8b']);await vscode.commands.executeCommand('agentStudio.modelSettings');check('real keyless Ollama selected',api.binding()?.providerKind==='ollama'&&api.binding()?.modelId==='qwen3:8b');
  await vscode.commands.executeCommand('agentStudio.chat.focus');await wait(()=>api.webviewClientReady(),'rendered client ready');ui=await composer(process.env.AS_GAME_CDP_PORT);
  await ui.evaluate("document.querySelector('[data-mode=CODE]').click()");await wait(()=>api.session()?.mode==='CODE','CODE via real UI');
  check('project editing is selected without an extra toggle',await ui.evaluate("document.querySelector('.edit-mode-button').getAttribute('aria-pressed')==='true'"));
  api.scriptIsolatedCommand({argv:JSON.stringify(['/bin/busybox','printf','Agent Studio command works']),decision:'approve'});
  await ui.evaluate("[...document.querySelectorAll('.project-bar button')].find(button=>button.textContent.includes('Run command')).click()");
  await wait(()=>api.isolatedCommandResults().length>0,'real chat command');result.command=api.isolatedCommandResults().at(-1);
  check('Run command in actual chat executes a real isolated process',result.command.exitCode===0&&result.command.stdout==='Agent Studio command works');
  result.commandSequence=[];
  for(const [prompt,argv,exit] of [['run ls',['/bin/busybox','ls'],0],['run /bin/missing-test-executable',['/bin/missing-test-executable'],69],['run ls',['/bin/busybox','ls'],0]]){
   const before=api.isolatedCommandResults().length;api.scriptIsolatedCommand({argv:JSON.stringify(argv),decision:'approve'});
   await ui.evaluate(`(()=>{const input=document.querySelector('textarea');input.value=${JSON.stringify(prompt)};input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer-actions button.primary').click();})()`);
   await wait(()=>api.isolatedCommandResults().length>before,'typed command '+prompt,45000);
   const outcome=api.isolatedCommandResults().at(-1);result.commandSequence.push({prompt,argv,...outcome});check('typed command settles after previous result: '+prompt,outcome.exitCode===exit);
  }
  api.scriptModelUi([]);await ui.evaluate(`(()=>{const input=document.querySelector('textarea');input.value=${JSON.stringify(result.prompt)};input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer-actions button.primary').click();})()`);
  await wait(()=>api.viewState().editBusy||api.events().some(e=>e.payload.kind==='workflow.model_result'),'game request dispatched',10000);
  await wait(()=>ui.evaluate("!document.querySelector('.edit-card').hidden&&document.querySelector('.edit-card').getAttribute('aria-busy')==='true'&&!document.querySelector('.edit-progress').hidden"),'rendered processing state',10000);
  check('live chat shows the processing request while the model is active',true);
  await wait(()=>!api.viewState().editBusy,'game generation');result.edit=api.viewState().edit;result.modelResults=api.events().filter(e=>e.payload.kind==='workflow.model_result');result.logs=api.outputLines();
  check('actual typed prompt creates an immutable review diff',result.edit?.state==='review_pending'&&!!result.edit.patchRevisionId);
  check('actual composer submitted exact requested prompt',result.edit.instruction===result.prompt);
  const selected=api.patchState().selected;check('native review has proposed game files',selected?.revision.files.length>0);
  const candidate=path.join(process.env.AS_GAME_EVIDENCE,'candidate');fs.mkdirSync(candidate);result.files=[];
  for(const file of selected.revision.files){api.scriptModelUi([file.path]);await vscode.commands.executeCommand('agentStudio.patch.review');const editor=vscode.window.activeTextEditor;check('immutable preview '+file.path,editor&&editor.document.uri.scheme!=='file');const text=editor.document.getText();const target=path.join(candidate,file.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);result.files.push({path:file.path,text});check('preview matches immutable content hash '+file.path,createHash('sha256').update(text).digest('hex')===file.afterHash);const original=path.join(process.env.AS_GAME_WORKSPACE,file.path);check('original unchanged before Apply '+file.path,file.beforeHash===null?!fs.existsSync(original):createHash('sha256').update(fs.readFileSync(original)).digest('hex')===file.beforeHash);}
  const html=result.files.find(file=>file.path.endsWith('.html'));check('game has a browser entry point',!!html);
  for(const file of result.files)check('source has no unrelated IO/eval '+file.path,!/\b(?:fetch|XMLHttpRequest|WebSocket|eval)\s*\(|new\s+Function|navigator\.(?:sendBeacon|clipboard)|<iframe|<object|<embed/i.test(file.text));
  result.candidateGameplay=await playGame(path.join(candidate,html.path),process.env.AS_GAME_EVIDENCE,'candidate');check('actual candidate game is playable',result.candidateGameplay.status==='passed');
  const action=async(name,answers)=>{api.scriptModelUi(answers);await ui.evaluate(`document.querySelector('[data-edit-action=${name}]').click()`);await wait(()=>name==='verify'?api.viewState().edit.verification==='passed'||!!api.viewState().edit.error:api.viewState().edit.state==='applied'||!!api.viewState().edit.error,'edit '+name);};
  await action('verify',[JSON.stringify(['/bin/busybox','grep','-i','<html','/work/'+html.path]),'Approve Once']);check('native command verifies the exact proposed HTML',api.viewState().edit.verification==='passed');
  await action('apply',['Approve and Apply']);check('exact Apply writes game files to the actual project',api.viewState().edit.state==='applied');
  for(const file of selected.revision.files)check('applied file matches approved immutable hash '+file.path,createHash('sha256').update(fs.readFileSync(path.join(process.env.AS_GAME_WORKSPACE,file.path))).digest('hex')===file.afterHash);
  result.appliedGameplay=await playGame(path.join(process.env.AS_GAME_WORKSPACE,html.path),process.env.AS_GAME_EVIDENCE,'applied');check('actual applied game is playable',result.appliedGameplay.status==='passed');
  result.status='passed';
 }catch(error){result.status='failed';result.error=error.message;throw error;}
 finally{ui?.cdp.close();result.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(process.env.AS_GAME_EVIDENCE,'result.json'),JSON.stringify(result,null,2)+'\n');}
};
