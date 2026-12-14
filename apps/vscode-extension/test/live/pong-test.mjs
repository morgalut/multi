/** Real qwen3:4b and actual chat DOM. Candidate execution waits for a separate reviewed test receipt. */
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {composer} from './chat-composer.mjs';
const result={test:'Pong create, PLAN document and plan follow-up through actual chat',prompt:'create pong game in python',checks:[],cloudCalls:0,startedAt:new Date().toISOString()};
const check=(name,value)=>{assert.ok(value,name);result.checks.push(name);};
async function wait(predicate,label,timeout=180000){const end=performance.now()+timeout;while(performance.now()<end){if(await predicate())return;await delay(100);}throw Error('Deadline: '+label);}
export const run=async()=>{let ui;const evidence=process.env.AS_GAME_EVIDENCE;try{
 const api=await vscode.extensions.getExtension('agent-studio-dev.agent-studio-vscode').activate();await api.whenStarted();
 api.scriptModelUi(['Connect local Ollama (no API key)','Pong acceptance',process.env.AS_GAME_OLLAMA_URL,'Allow']);await vscode.commands.executeCommand('agentStudio.modelSettings');api.scriptModelUi(['Browse local models','Pong acceptance','Use qwen3:4b']);await vscode.commands.executeCommand('agentStudio.modelSettings');check('real keyless qwen3:4b selected',api.binding()?.modelId==='qwen3:4b');
 await vscode.commands.executeCommand('agentStudio.chat.focus');await wait(()=>api.webviewClientReady(),'webview');ui=await composer(process.env.AS_GAME_CDP_PORT);
 const send=async text=>{await ui.evaluate(`(()=>{const input=document.querySelector('textarea');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.composer-actions button.primary').click();})()`);};
 await ui.evaluate("document.querySelector('[data-mode=PLAN]').click()");await wait(()=>api.session()?.mode==='PLAN','PLAN');
 await send('Plan a compact single-player Python Pong game using tkinter. A W/S player moves the left paddle up/down and an AI moves the right paddle. Use canvas.coords(item_id) for integer canvas IDs. All key callbacks accept an event argument. Keep paddles visible, move the ball with nonzero dx/dy, bounce on walls/paddles, draw scores and reset after a miss. Include live keyboard and scoring checks. Keep the plan concise.');
 await wait(()=>api.events().some(e=>e.payload.kind==='model.stream_started'),'plan starts');await wait(()=>api.viewState().activeRun===null,'plan finishes');
 check('PLAN never creates project source',fs.readdirSync(process.env.AS_GAME_WORKSPACE).filter(p=>!['.git','README.md'].includes(p)).length===0);
 await ui.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Open plan').click()");
 await wait(()=>vscode.window.activeTextEditor?.document.uri.scheme==='agentstudio-session-plan','saved plan file opens');const doc=vscode.window.activeTextEditor.document;result.plan={uri:doc.uri.toString(),markdown:doc.getText(),sessionId:api.session().id};check('saved PLAN.md is a read-only app document',doc.uri.path.endsWith('/PLAN.md')&&result.plan.markdown.length>0);
 const firstRun=api.events().find(e=>e.payload.kind==='model.stream_started').payload.runId;
 await send('What keyboard controls does the saved plan specify?');await wait(()=>api.events().filter(e=>e.payload.kind==='model.stream_started').length>=2,'follow-up starts');await wait(()=>api.viewState().activeRun===null,'follow-up finishes');
 await ui.evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Open plan').click()");await delay(300);check('asking about the plan does not replace its file',vscode.window.activeTextEditor.document.getText()===result.plan.markdown);
 const writer=process.env.AS_GAME_WRITER??'qwen3:8b';api.scriptModelUi(['Browse local models','Pong acceptance','Use '+writer]);await vscode.commands.executeCommand('agentStudio.modelSettings');check('explicit second model selected for implementation',api.binding()?.modelId===writer);result.models={planning:'qwen3:4b',implementation:writer};
 await ui.evaluate("document.querySelector('[data-mode=CODE]').click()");await wait(()=>api.session()?.mode==='CODE','CODE');await send(result.prompt);await wait(()=>api.viewState().editBusy,'edit starts',10000);await wait(()=>!api.viewState().editBusy,'generation');result.edit=api.viewState().edit;result.logs=api.outputLines();
 check('exact Pong request reaches immutable review',result.edit?.state==='review_pending'&&result.edit.instruction===result.prompt);
 const selected=api.patchState().selected;const candidate=path.join(evidence,'candidate');fs.mkdirSync(candidate);result.files=[];
 for(const file of selected.revision.files){api.scriptModelUi([file.path]);await vscode.commands.executeCommand('agentStudio.patch.review');const editor=vscode.window.activeTextEditor;check('immutable preview '+file.path,editor.document.uri.scheme!=='file');const text=editor.document.getText();const target=path.join(candidate,file.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text);check('preview hash '+file.path,createHash('sha256').update(text).digest('hex')===file.afterHash);check('source remains absent '+file.path,!fs.existsSync(path.join(process.env.AS_GAME_WORKSPACE,file.path)));result.files.push({path:file.path,sha256:file.afterHash,text});}
 check('Python source was generated',result.files.some(f=>f.path.endsWith('.py')));result.stage='candidate_ready';fs.writeFileSync(path.join(evidence,'candidate-ready.json'),JSON.stringify(result,null,2));
 await wait(()=>fs.existsSync(path.join(evidence,'reviewed-runtime-proof.json')),'independent source review and Python runtime proof',240000);
 const proof=JSON.parse(fs.readFileSync(path.join(evidence,'reviewed-runtime-proof.json'),'utf8'));check('reviewed candidate executes with live Python assertions',proof.status==='passed'&&proof.files.every(f=>result.files.some(g=>g.path===f.path&&g.sha256===f.sha256))&&proof.files.length===result.files.length);result.runtimeProof=proof;
 api.scriptModelUi([JSON.stringify(['/bin/busybox','grep','-E','tkinter|pygame','/work/'+result.files.find(f=>f.path.endsWith('.py')).path]),'Approve Once']);await ui.evaluate("document.querySelector('[data-edit-action=verify]').click()");await wait(()=>api.viewState().edit.verification==='passed'||api.viewState().edit.error,'verification');check('exact native verification passed',api.viewState().edit.verification==='passed');
 api.scriptModelUi(['Approve and Apply']);await ui.evaluate("document.querySelector('[data-edit-action=apply]').click()");await wait(()=>api.viewState().edit.state==='applied'||api.viewState().edit.error,'Apply');check('approved Apply changes project',api.viewState().edit.state==='applied');for(const file of result.files)check('applied exact hash '+file.path,createHash('sha256').update(fs.readFileSync(path.join(process.env.AS_GAME_WORKSPACE,file.path))).digest('hex')===file.sha256);
 check('plan remains pinned through CODE',result.plan.uri.includes(firstRun));result.status='passed';
 }catch(error){result.status='failed';result.error=error.message;throw error;}finally{ui?.cdp.close();result.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n');}};
