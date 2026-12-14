/** Real generated-game clicks in a fresh sandboxed Chromium profile; network requests are blocked. */
import {spawn} from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Buffer} from 'node:buffer';
import assert from 'node:assert/strict';
import {connectCdp,evaluateCdp} from './cdp-client.mjs';
async function wait(fn,label,timeout=15000){const end=performance.now()+timeout;for(let n=0;n<timeout/100+1;n++){if(await fn())return;if(performance.now()>end)break;await delay(100);}throw Error(label);}
export async function playGame(html,evidence,label){
 const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
 const chrome=spawn('/usr/bin/google-chrome',['--headless=new','--disable-gpu',`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1',`--user-data-dir=${path.join(evidence,'browser-'+label)}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=1100,850'],{stdio:['ignore','ignore','ignore']});
 let cdp;const checks=[],errors=[],dialogs=[];
 try{
  let version;await wait(async()=>{try{version=await(await globalThis.fetch(`http://127.0.0.1:${port}/json/version`)).json();return !!version.webSocketDebuggerUrl;}catch{return false;}},'game browser ready');
  cdp=await connectCdp(version.webSocketDebuggerUrl);const {targetId}=await cdp.send('Target.createTarget',{url:'about:blank'}),{sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true});
  cdp.on(row=>{if(row.sessionId!==sessionId)return;if(row.method==='Runtime.exceptionThrown')errors.push(row.params.exceptionDetails.exception?.description??row.params.exceptionDetails.text);if(row.method==='Page.javascriptDialogOpening'){dialogs.push(row.params.message);void cdp.send('Page.handleJavaScriptDialog',{accept:true},sessionId).catch(()=>{});}});
  for(const domain of ['Page','Runtime','Network'])await cdp.send(domain+'.enable',{},sessionId);
  await cdp.send('Network.setBlockedURLs',{urls:['http://*','https://*','ws://*','wss://*','ftp://*']},sessionId);
  const evaluate=expression=>evaluateCdp(cdp,sessionId,undefined,expression);
  await cdp.send('Page.navigate',{url:pathToFileURL(html).href},sessionId);
  let selector;await wait(async()=>{selector=await evaluate("['[data-cell]','.cell','.square','.tile','#board button','#game-board button','#game-board > div','.board button','.board > div','[data-index]'].find(s=>document.querySelectorAll(s).length===9)??null");return !!selector;},'generated game renders nine cells');checks.push('nine playable board cells');
  const board=()=>evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(c=>c.textContent.trim().toUpperCase())`);
  const click=async index=>{await evaluate(`document.querySelectorAll(${JSON.stringify(selector)})[${index}].click()`);await delay(100);};
  const status=()=>evaluate("([...document.querySelectorAll('#status,.status,#message,.message,[role=status]')].map(e=>e.textContent).join(' ')||document.body.innerText).trim()");
  let restartMethod;
  const reset=async()=>{const clicked=await evaluate("(()=>{const b=[...document.querySelectorAll('button,input[type=button]')].find(b=>/reset|restart|new.?game|play.?again/i.test(b.textContent||b.value));if(!b)return false;b.click();return true;})()");restartMethod=clicked?'visible_control':'browser_reload';if(!clicked)await cdp.send('Page.reload',{},sessionId);await wait(async()=>{try{const cells=await board();return cells.length===9&&cells.every(cell=>!cell);}catch{return false;}},'new game starts with empty cells');assert.equal((await board()).filter(Boolean).length,0);};
  await reset();checks.push('new game starts an empty board');await click(0);assert.equal((await board())[0],'X');await click(0);await click(1);assert.equal((await board())[1],'O');assert.equal((await board()).filter(Boolean).length,2);checks.push('turn alternation and occupied-cell rejection');
  await reset();for(const index of [0,3,1,4,2])await click(index);const xStatus=await status();assert.ok(/X[^\n]*(?:win|won)|(?:win|winner)[^\n]*X/i.test([xStatus,...dialogs].join('\n')),'X win is visible');checks.push('X win detection');const locked=await board();await click(8);assert.deepEqual(await board(),locked);checks.push('moves blocked after victory');
  const shot=await cdp.send('Page.captureScreenshot',{format:'png'},sessionId);fs.writeFileSync(path.join(evidence,label+'-game.png'),Buffer.from(shot.data,'base64'));
  dialogs.length=0;await reset();for(const index of [0,3,1,4,8,5])await click(index);const oStatus=await status();assert.ok(/O[^\n]*(?:win|won)|(?:win|winner)[^\n]*O/i.test([oStatus,...dialogs].join('\n')),'O win is visible');checks.push('O win detection');
  dialogs.length=0;await reset();for(const index of [0,1,2,4,3,5,7,6,8])await click(index);const drawStatus=await status();assert.ok(/draw|tie/i.test([drawStatus,...dialogs].join('\n')),'draw is visible');checks.push('draw detection');await reset();checks.push('new game works after finished games using '+restartMethod);assert.deepEqual(errors,[]);checks.push('no browser runtime exceptions');
  return {status:'passed',checks,selector,xStatus,oStatus,drawStatus,restartMethod,networkBlocked:true};
 }catch(error){return {status:'failed',checks,errors,error:error.message};}
 finally{cdp?.close();chrome.kill('SIGTERM');await Promise.race([once(chrome,'exit').catch(()=>{}),delay(3000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
}
