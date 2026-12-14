/** Real Chromium rendering of the shipped browser bundle; no model requests or workspace writes.
 * Run after build: node apps/vscode-extension/test/live/chat-ui-live.mjs
 * Requires CHROME_EXECUTABLE or /usr/bin/google-chrome. Evidence stays in a disposable /tmp folder.
 */
import assert from "node:assert/strict";
import process from "node:process";
import { Buffer } from "node:buffer";
import { setTimeout, clearTimeout } from "node:timers";
import console from "node:console";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidence = mkdtempSync(join(tmpdir(), "agentstudio-chat-ui-live-"));
const style = /const STYLE = `([\s\S]*?)`;/u.exec(readFileSync(join(root, "src/webview/provider.ts"), "utf8"))?.[1];
assert.ok(style);
const script = readFileSync(join(root, "dist/webview.js"), "utf8").replace(/<\/script/gi, "<\\/script");
const theme = `:root { color-scheme: dark; --vscode-foreground:#ddd; --vscode-font-family:system-ui; --vscode-font-size:13px; --vscode-sideBar-background:#18181b; --vscode-editor-background:#18181b; --vscode-input-background:#252529; --vscode-input-foreground:#eee; --vscode-input-border:#41414a; --vscode-panel-border:#38383f; --vscode-descriptionForeground:#aaa; --vscode-button-secondaryForeground:#ddd; --vscode-button-secondaryBackground:#303038; --vscode-button-secondaryHoverBackground:#41414a; --vscode-button-foreground:#fff; --vscode-button-background:#2563eb; --vscode-button-hoverBackground:#1d4ed8; --vscode-focusBorder:#60a5fa; --vscode-textCodeBlock-background:#101014; --vscode-editorGroupHeader-tabsBackground:#28282e; --vscode-editor-font-family:monospace; --vscode-editor-font-size:12px; --vscode-errorForeground:#f87171; } body { background:#18181b; }`;
const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-ui'; style-src 'nonce-ui'"><meta name="viewport" content="width=device-width, initial-scale=1"><style nonce="ui">${theme}${style}</style></head><body><div id="app"></div><script nonce="ui">window.sent=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m)});</script><script nonce="ui">${script}</script></body></html>`;
const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); });
await new Promise(r => server.listen(0, "127.0.0.1", r));
const chrome = spawn(process.env.CHROME_EXECUTABLE ?? "/usr/bin/google-chrome", ["--headless=new", "--disable-gpu", "--remote-debugging-pipe", `--user-data-dir=${join(evidence,"profile")}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-extensions"], {stdio:["ignore","ignore","ignore","pipe","pipe"]});
const pending = new Map(); let next = 1, buffer = "";
chrome.stdio[4].on("data", data => {
  buffer += data.toString(); let index;
  while ((index = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index+1);
    if (message.id && pending.has(message.id)) {
      const task = pending.get(message.id); pending.delete(message.id); clearTimeout(task.timer);
      if (message.error) task.reject(Error(JSON.stringify(message.error))); else task.resolve(message.result);
    }
  }
});
function cdp(method, params = {}, sessionId) {
  return new Promise((resolveResult, reject) => {
    const id=next++;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error(`CDP timeout: ${method}`));},15000);
    pending.set(id,{resolve:resolveResult,reject,timer});
    chrome.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+"\0");
  });
}
const checks=[];
try {
  const {targetId}=await cdp("Target.createTarget",{url:"about:blank"});
  const {sessionId}=await cdp("Target.attachToTarget",{targetId,flatten:true});
  const call=(method,params)=>cdp(method,params,sessionId);
  const evaluate=async expression=>{
    const result=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.text+": "+result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  const check=async(name,expression)=>{assert.equal(await evaluate(expression),true,name);checks.push(name);};
  await call("Page.enable",{});
  await call("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
  await call("Page.navigate",{url:`http://127.0.0.1:${server.address().port}`});
  for(let i=0;i<100;i++){if(await evaluate("window.sent?.some(m=>m.type==='ready')"))break;await new Promise(r=>setTimeout(r,25));}
  const state={runtime:{status:"ready"},modelLabel:"Qwen · local",model:{label:"Qwen · local",providerKind:"ollama",billing:"local",dataPolicy:"local_only",fallback:null},session:{id:"ui-test",mode:"PLAN",policy:"MANUAL",policyVersion:0,status:"active"},transcript:[],activity:[],historyWindowed:false,activeRun:null};
  const update=async()=>{await evaluate(`window.postMessage(${JSON.stringify({type:"state",state})},'*')`);await new Promise(r=>setTimeout(r,60));};
  await update();
  await check("welcome and composer visible on narrow screen", "!document.querySelector('.welcome').hidden && document.querySelector('textarea').getBoundingClientRect().bottom < innerHeight");
  await check("suggestion fills draft without sending", "(()=>{let n=sent.length;document.querySelector('.suggestion').click();return document.querySelector('textarea').value.length>0&&sent.length===n})()");
  await check("settings model history use existing messages", "(()=>{for(let name of ['Model settings','Change model'])document.querySelector(`[aria-label=\"${name}\"]`).click();[...document.querySelectorAll('button')].find(b=>b.textContent==='History').click();return ['openModelSettings','selectModel','showSessionHistory'].every(type=>sent.some(m=>m.type===type))})()");
  await check("Ctrl Enter sends one trimmed prompt", "(()=>{let n=sent.filter(m=>m.type==='send').length;let i=document.querySelector('textarea');i.value=' hello ';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return sent.filter(m=>m.type==='send').length===n+1&&sent.at(-1).text==='hello'&&i.value==='';})()");
  state.transcript=[{kind:"user",key:"u1",text:"Create a hello world example."},{kind:"assistant",key:"a1",mode:"PLAN",policyVersion:0,state:"finished",model:"Qwen · local",text:"Here is a JavaScript example:\n```js\nconsole.log('Hello, world!');\n```\n<script>window.injected=true</script>"}];
  await update();
  await check("fenced code is inert and has copy control", "document.querySelector('.code-block code').textContent===\"console.log('Hello, world!');\\n\" && [...document.querySelectorAll('.code-header button')].some(b=>b.textContent==='Copy code') && !window.injected && document.querySelector('.prose').textContent.includes('JavaScript')");
  await cdp("Browser.grantPermissions",{origin:`http://127.0.0.1:${server.address().port}`,permissions:["clipboardReadWrite","clipboardSanitizedWrite"]});
  await evaluate("document.querySelector('.code-header button').click()");
  await new Promise(r=>setTimeout(r,60));
  await check("copy button writes actual code to browser clipboard", "navigator.clipboard.readText().then(text=>text===\"console.log('Hello, world!');\\n\")");
  await check("no horizontal overflow at 390 pixels", "document.documentElement.scrollWidth===innerWidth");
  state.activeRun={runId:"run1",mode:"PLAN",policyVersion:0};
  await update();
  await check("active run exposes cancel and blocks duplicate sends", "(()=>{let n=sent.filter(m=>m.type==='send').length;let i=document.querySelector('textarea');i.value='duplicate';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return sent.filter(m=>m.type==='send').length===n&&[...document.querySelectorAll('button')].some(b=>b.textContent==='Cancel'&&!b.hidden&&!b.disabled)})()");
  state.activity=[{id:"failure1",timestamp:new Date().toISOString(),seq:1,eventId:"event1",runId:"run1",category:"system",status:"error",title:"Provider unavailable",detail:"Request failed. Review configuration; no automatic retry."}];
  await update();
  await check("new errors expand activity and retain failure text", "document.querySelector('.activity').open&&document.querySelector('.activity-card').open&&document.querySelector('.activity-detail').textContent.includes('Request failed')");
  state.activity=[{...state.activity[0],id:"approval1",status:"waiting",category:"approval",title:"Approval needed",detail:"Review the exact command before approving."}];
  await evaluate("document.querySelector('.activity').open=false");await update();
  await check("new approval requests open details with visible waiting count", "document.querySelector('.activity').open&&document.querySelector('.activity > summary').textContent.includes('awaiting approval')");
  state.activeRun=null; state.activity=[];
  state.transcript[1].text="Scrollable conversation.\n".repeat(160)+"\n```js\nconsole.log('Hello, world!');\n```";
  await update();
  await evaluate("document.querySelector('.conversation').scrollTop=0");
  state.transcript[1].text+="\nStream update"; await update();
  await check("stream update respects reader scroll position", "document.querySelector('.conversation').scrollTop===0");
  await evaluate("document.querySelector('.jump-latest').click()");
  await check("jump to latest scrolls only conversation", "(()=>{let c=document.querySelector('.conversation');return c.scrollHeight-c.scrollTop-c.clientHeight<45&&window.scrollY===0})()");
  for(const width of [320,390,900]){
    await call("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:false});
    await check(`composer fits viewport ${width}px`,"document.querySelector('.composer').getBoundingClientRect().bottom<=innerHeight+1&&document.documentElement.scrollWidth===innerWidth");
  }
  state.transcript[1].text="Here is a JavaScript example:\n```js\nconsole.log('Hello, world!');\n```\nReview the change before applying it.";await update();
  await evaluate("document.querySelector('.activity').open=false; document.querySelector('textarea').value='';");
  const screenshot=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"chat-wide.png"),Buffer.from(screenshot.data,"base64"));
  await call("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
  const narrow=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"chat-narrow.png"),Buffer.from(narrow.data,"base64"));
  state.model=null;await update();
  await check("missing model cannot submit through keyboard", "(()=>{let n=sent.filter(m=>m.type==='send').length;let i=document.querySelector('textarea');i.value='blocked';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return i.disabled&&sent.filter(m=>m.type==='send').length===n})()");
  console.log(JSON.stringify({status:"passed",checks:checks.length,evidence}));
} catch(error){writeFileSync(join(evidence,"failure.txt"),String(error));throw error;}
finally{
  writeFileSync(join(evidence,"results.json"),JSON.stringify({checks},null,2)+"\n");
  try{await cdp("Browser.close");}catch{chrome.kill("SIGTERM");}
  for(const task of pending.values()){clearTimeout(task.timer);task.reject(Error("browser closed"));}pending.clear();
  server.close();
}
