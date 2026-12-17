import {connectCdp,evaluateCdp} from './cdp-client.mjs';
import {spawn} from 'node:child_process';
import process from 'node:process';
import net from 'node:net';
import {Buffer} from 'node:buffer';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
export async function wait(fn,label,timeout=20000){for(let i=0;i<Math.ceil(timeout/100);i++){if(await fn())return;await delay(100);}throw Error('Deadline: '+label);}
export async function openEditor({workspace,root,tmp,user,stage,installed=false}){
 const listener=net.createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');const port=listener.address().port;await new Promise(r=>listener.close(r));
 const log=fs.openSync(path.join(tmp,stage+'.log'),'w'),child=spawn('/usr/share/code/code',[workspace,'--user-data-dir',user,'--extensions-dir',path.join(tmp,'extensions'),...(installed?[]:['--extensionDevelopmentPath',root,'--disable-extensions']),'--disable-gpu',...(process.env.AS_HEADLESS==='1'?['--ozone-platform=headless']:[]),'--skip-welcome','--skip-release-notes','--disable-workspace-trust','--password-store=basic','--new-window',`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1'],{stdio:['ignore',log,log]});fs.closeSync(log);let cdp,sessionId;
 try{
  let version;await wait(async()=>{try{version=await(await globalThis.fetch(`http://127.0.0.1:${port}/json/version`)).json();return !!version.webSocketDebuggerUrl;}catch{return false;}},'normal editor');cdp=await connectCdp(version.webSocketDebuggerUrl);
  let target;await wait(async()=>{target=(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.type==='page'&&t.url.includes('workbench'));return !!target;},'workbench target');({sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));await cdp.send('Runtime.enable',{},sessionId);
  // A screenless window opens at 400x240; AS_HEADLESS also works while the desktop is locked.
  if(process.env.AS_HEADLESS==='1')await cdp.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
  const evaluate=expression=>evaluateCdp(cdp,sessionId,undefined,expression),key=async(key,code=key,modifiers=0)=>{await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers,windowsVirtualKeyCode:({Enter:13,Escape:27,a:65,P:80,q:81})[key]??0},sessionId);await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers,windowsVirtualKeyCode:({Enter:13,Escape:27,a:65,P:80,q:81})[key]??0},sessionId);},type=async text=>{await key('a','KeyA',2);await cdp.send('Input.insertText',{text},sessionId);};
  const pick=async(text,label)=>{await wait(()=>evaluate(`(()=>{let w=document.querySelector('.quick-input-widget');return !!w&&w.getBoundingClientRect().height>0&&(w.innerText+' '+w.querySelector('input')?.placeholder).includes(${JSON.stringify(label)})})()`),'input '+label);await evaluate("document.querySelector('.quick-input-widget input')?.focus()");await wait(()=>evaluate("document.activeElement===document.querySelector('.quick-input-widget input')"),'focused input '+label);await type(text);await key('Enter');await delay(150);};
  await wait(()=>evaluate("document.readyState==='complete'&&!!document.querySelector('.monaco-workbench')"),'workbench DOM');await delay(1500);
  const command=async (title,exact=false)=>{await evaluate("document.body.tabIndex=-1;document.body.focus()");await key('P','KeyP',10);await wait(()=>evaluate("(()=>{const w=document.querySelector('.quick-input-widget');return !!w&&w.getBoundingClientRect().height>0;})()"),'command palette');await evaluate("document.querySelector('.quick-input-widget input')?.focus()");await wait(()=>evaluate("document.activeElement===document.querySelector('.quick-input-widget input')"),'command palette focus');await type('>'+(exact?title:'Agent Studio: '+title));await delay(150);await key('Enter');await delay(200);};
  const modal=async label=>{await wait(()=>evaluate(`(()=>{const b=[...document.querySelectorAll('.monaco-dialog-box button,.dialog-buttons .monaco-button')].find(b=>b.textContent.replaceAll('&','').trim()===${JSON.stringify(label)});if(!b)return false;b.click();return true;})()`),'approval '+label);await delay(150);};
  return {command,pick,modal,key,evaluate,port,async resize(width,height){await cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);},async screenshot(file){const shot=await cdp.send('Page.captureScreenshot',{format:'png'},sessionId);fs.writeFileSync(file,Buffer.from(shot.data,'base64'));},async close(){await delay(1000);await key('q','KeyQ',2).catch(()=>{});await Promise.race([once(child,'exit'),delay(8000)]);if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(5000)]);}if(child.exitCode===null)child.kill('SIGKILL');cdp.close();}};
 }catch(error){cdp?.close();child.kill('SIGTERM');throw error;}
}
