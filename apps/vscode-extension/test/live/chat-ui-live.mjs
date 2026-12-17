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
const theme = `:root { color-scheme: dark; --vscode-foreground:#ddd; --vscode-font-family:system-ui; --vscode-font-size:13px; --vscode-sideBar-background:#18181b; --vscode-editor-background:#18181b; --vscode-input-background:#252529; --vscode-input-foreground:#eee; --vscode-input-border:#41414a; --vscode-panel-border:#38383f; --vscode-descriptionForeground:#aaa; --vscode-button-secondaryForeground:#ddd; --vscode-button-secondaryBackground:#303038; --vscode-button-secondaryHoverBackground:#41414a; --vscode-button-foreground:#fff; --vscode-button-background:#2563eb; --vscode-button-hoverBackground:#1d4ed8; --vscode-focusBorder:#60a5fa; --vscode-textCodeBlock-background:#101014; --vscode-editorGroupHeader-tabsBackground:#28282e; --vscode-editor-font-family:monospace; --vscode-editor-font-size:12px; --vscode-errorForeground:#f87171; --vscode-charts-blue:#60a5fa; --vscode-charts-green:#4ade80; --vscode-charts-purple:#c084fc; --vscode-charts-yellow:#facc15; --vscode-charts-orange:#fb923c; --vscode-testing-iconPassed:#4ade80; } body { background:var(--vscode-sideBar-background); }`;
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
  const state={project:{name:"Example project",root:"/tmp/ui-project"},contextAttachment:null,process:null,runtime:{status:"ready"},modelLabel:"Qwen · local",model:{label:"Qwen · local",providerKind:"ollama",billing:"local",dataPolicy:"local_only",fallback:null},session:{id:"ui-test",mode:"PLAN",policy:"MANUAL",policyVersion:0,status:"active"},transcript:[],activity:[],historyWindowed:false,activeRun:null};
  const update=async()=>{await evaluate(`window.postMessage(${JSON.stringify({type:"state",state})},'*')`);await new Promise(r=>setTimeout(r,60));};
  await update();
  await check("project picker emits a path-free intent", "(()=>{document.querySelector('.project-header button').click();return sent.at(-1).type==='selectProject'&&Object.keys(sent.at(-1)).length===1})()");
  await check("tool buttons start folded and leave room for the conversation", "(()=>{const d=document.querySelector('.project-tools');return !d.open&&document.querySelector('.conversation').getBoundingClientRect().height>200})()");
  await check("code context collaboration and process buttons emit named actions", "(()=>{for(let button of document.querySelectorAll('.project-bar button'))button.click();return ['attachContext','codeTask','multiModelTask','taskControls','runCommand','processes'].every(action=>sent.some(m=>m.type==='projectAction'&&m.action===action))})()");
  const planColor=await evaluate("getComputedStyle(document.querySelector('[data-mode=PLAN]')).backgroundColor");
  state.session.mode="CODE";await update();
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('[data-mode=CODE]')).backgroundColor"),planColor);checks.push("mode accents use different theme colors");
  state.session.mode="PLAN";
  state.contextAttachment={digest:"a".repeat(64),paths:["src/example.ts"],model:"Qwen",valid:true};await update();
  await check("approved context appears with file count and next-message scope", "!document.querySelector('.context-tag').hidden&&document.querySelector('.context-tag').textContent.includes('1 file(s)')");
  state.contextAttachment.valid=false;await update();
  await check("stale context has an explicit warning label", "document.querySelector('.context-tag').textContent.includes('Stale context')");
  state.contextAttachment=null;
  state.process={sessionId:"ui-test",argv:["/bin/busybox","printf","hello"],run:{state:"running",stdout:"hello",stderr:"",exitCode:null,cancelled:false,timedOut:false,outputExceeded:false,error:null}};await update();
  await check("running process output and stop control are visible", "!document.querySelector('.process-panel').hidden&&document.querySelector('.process-output').textContent.includes('hello')&&[...document.querySelectorAll('.process-actions button,.process-panel button')].some(b=>b.textContent==='Stop process'&&!b.disabled)");
  state.process.run={...state.process.run,state:"finished",exitCode:0};await update();
  await check("completed process keeps output and disables stop", "document.querySelector('.process-panel summary').textContent.includes('exit 0')&&[...document.querySelectorAll('.process-panel button')].some(b=>b.textContent==='Stop process'&&b.disabled)");
  state.process.uncertain=true;state.process.run={...state.process.run,state:"running",exitCode:null};await update();
  await check("lost process outcome remains explicit and cannot stop a stale process", "document.querySelector('.process-panel summary').textContent.includes('outcome unconfirmed')&&[...document.querySelectorAll('.process-panel button')].some(b=>b.textContent==='Stop process'&&b.disabled)");
  state.process=null;await update();
  state.session.mode="CODE";await update();
  state.session.mode="ORCHESTRATOR";await update();
  await check("orchestrator defaults to project editing without a toggle", "document.querySelector('.edit-mode-button').getAttribute('aria-pressed')==='true'&&document.querySelector('textarea').placeholder.includes('project')");
  await check("default project editing sends an edit intent without file paths or commands", "(()=>{let input=document.querySelector('textarea');input.value='Create hello.sh';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));let message=sent.at(-1);return message.type==='edit'&&message.text==='Create hello.sh'&&Object.keys(message).length===2})()");
  state.editBusy=true;await update();
  await check("chat stays usable while files are prepared", "(()=>{const n=sent.length,input=document.querySelector('textarea');if(input.disabled||document.querySelector('.chat-mode-button').getAttribute('aria-pressed')!=='true')return false;input.value='question';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return sent.length===n+1&&sent.at(-1).type==='send'&&input.value===''})()");
  await evaluate("document.querySelector('textarea').value='half a question'");state.editBusy=false;await update();
  await check("a half-typed chat message never turns into an edit", "document.querySelector('.chat-mode-button').getAttribute('aria-pressed')==='true'");
  await evaluate("window.postMessage({type:'restore',text:'refused text'},'*')");await new Promise(r=>setTimeout(r,60));
  await check("a refused message returns to the composer with the newer draft", "document.querySelector('textarea').value==='refused text\\nhalf a question'");
  await evaluate("document.querySelector('textarea').value='';document.querySelector('.edit-mode-button').click()");state.editBusy=true;await update();state.editBusy=false;await update();
  await check("an untouched composer returns to editing", "document.querySelector('.edit-mode-button').getAttribute('aria-pressed')==='true'");
  state.editBusy=true;await update();await evaluate("document.querySelector('.edit-mode-button').click()");
  await check("active editing blocks duplicate composer requests", "(()=>{let n=sent.length;let input=document.querySelector('textarea');input.value='duplicate';input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return sent.length===n&&document.querySelector('.composer-actions button.primary').disabled})()");
  state.editBusy=false;
  const editId="00000000-0000-4000-8000-000000000001";
  state.edit={requestId:editId,sessionId:editId,planRevisionId:editId,planDigest:'a'.repeat(64),taskId:editId,patchRevisionId:editId,instruction:'Create hello.sh',paths:['hello.sh'],model:'Qwen',state:'review_pending',busy:false,stale:false,uncertain:false,editCount:1,verification:'pending',testsRequired:true,error:null};await update();
  const readyEdit={...state.edit};
  state.edit={...readyEdit,state:'locating',paths:[],busy:true,progressStartedAt:new Date(Date.now()-2100).toISOString(),progressDetail:'Finding relevant files (12 filenames mapped)'};await update();
  await check("processing is visible before file discovery finishes", "document.querySelector('.edit-card').getAttribute('aria-busy')==='true'&&!document.querySelector('.edit-progress').hidden&&document.querySelector('.edit-progress [role=status]').textContent.includes('Finding relevant files')&&parseInt(document.querySelector('.edit-elapsed').textContent)>=2");
  const timerStart=await evaluate("document.querySelector('.edit-elapsed').textContent");for(let i=0;i<30&&await evaluate("document.querySelector('.edit-elapsed').textContent")===timerStart;i++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.notEqual(await evaluate("document.querySelector('.edit-elapsed').textContent"),timerStart);checks.push("processing elapsed time advances while no messages arrive");
  const processingPreview=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"edit-processing.png"),Buffer.from(processingPreview.data,"base64"));
  state.edit={...readyEdit,state:'generating',busy:true,progressDetail:'Model generating proposed changes'};await update();
  await check("processing follows generation and blocks duplicate apply", "document.querySelector('.edit-progress').textContent.includes('Model generating proposed changes')&&document.querySelector('[data-edit-action=apply]').disabled");
  state.edit=readyEdit;await update();
  await check("progress ends when exact diff is ready for review", "document.querySelector('.edit-progress').hidden&&document.querySelector('.edit-card').getAttribute('aria-busy')==='false'");
  await check("edit card shows real scope and source approval boundary", "!document.querySelector('.edit-card').hidden&&document.querySelector('.edit-card').textContent.includes('hello.sh')&&document.querySelector('.edit-card').textContent.includes('project files unchanged')");
  await check("apply emits the exact immutable request task and revision anchor", "(()=>{document.querySelector('[data-edit-action=apply]').click();let m=sent.at(-1);return m.type==='editAction'&&m.action==='apply'&&m.requestId==='00000000-0000-4000-8000-000000000001'&&m.planDigest==='a'.repeat(64)&&m.patchRevisionId===m.taskId&&!('path' in m)&&!('argv' in m)})()");
  for(const [changeKind,label] of [['create','Create files in project'],['update','Save changes to project'],['delete','Apply changes (deletes files)']]){state.edit={...readyEdit,changeKind};await update();await check(`${changeKind} edits have one clear enabled button before the check`,`(()=>{const b=document.querySelector('[data-edit-action=apply]');return !b.hidden&&!b.disabled&&b.textContent===${JSON.stringify(label)}})()`);}
  state.edit={...readyEdit,changeKind:'create',verification:'failed'};await update();await check('a failed check blocks creating files',"document.querySelector('[data-edit-action=apply]').disabled");
  state.edit={...readyEdit,changeKind:'create'};await update();
  const editPreview=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"edit-ready.png"),Buffer.from(editPreview.data,"base64"));
  state.edit={...readyEdit,uncertain:true};await update();
  await check("unknown edit outcome requires read-only reconciliation", "document.querySelector('[data-edit-action=apply]').disabled&&!document.querySelector('[data-edit-action=refresh]').disabled&&document.querySelector('.edit-card').textContent.includes('unconfirmed')");
  for(const failure of ['failed','refused']){state.edit={...readyEdit,state:failure,taskId:null,patchRevisionId:null,planRevisionId:null,planDigest:null,uncertain:false,error:'Request failed before a task was created'};await update();await check(`${failure} with no runtime task hides unavailable diff/refresh buttons`,"document.querySelector('[data-edit-action=review]').hidden&&document.querySelector('[data-edit-action=refresh]').hidden");}
  state.edit={...readyEdit,state:'unknown',taskId:null,patchRevisionId:null,planRevisionId:null,planDigest:null,uncertain:true};await update();await check('unknown outcomes keep Refresh without inventing a diff',"!document.querySelector('[data-edit-action=refresh]').hidden&&document.querySelector('[data-edit-action=review]').hidden");
  state.edit=readyEdit;await update();await check('file comment button emits the exact file and immutable revision',"(()=>{document.querySelector('.edit-files button').click();const m=sent.at(-1);return m.type==='editFileComment'&&m.path==='hello.sh'&&m.patchRevisionId==='00000000-0000-4000-8000-000000000001'})()");
  state.edit=null;state.session.mode='PLAN';await update();
  await evaluate("document.querySelector('.chat-mode-button').click()");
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
  await check("active run exposes cancel and blocks duplicate sends", "(()=>{let n=sent.filter(m=>m.type==='send').length;let i=document.querySelector('textarea');i.value='duplicate';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));return sent.filter(m=>m.type==='send').length===n&&[...document.querySelectorAll('button')].some(b=>b.textContent==='Stop answer'&&!b.hidden&&!b.disabled)})()");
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
  await evaluate("document.querySelector('textarea').value='';");
  const screenshot=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"chat-wide.png"),Buffer.from(screenshot.data,"base64"));
  await call("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:false});
  const narrow=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,"chat-narrow.png"),Buffer.from(narrow.data,"base64"));
  const palettes={
    light:{"--vscode-foreground":"#222222","--vscode-sideBar-background":"#ffffff","--vscode-editor-background":"#ffffff","--vscode-input-background":"#f3f3f3","--vscode-input-foreground":"#222222","--vscode-input-border":"#777777","--vscode-descriptionForeground":"#555555","--vscode-button-secondaryForeground":"#222222","--vscode-button-secondaryBackground":"#e6e6e6","--vscode-button-secondaryHoverBackground":"#cccccc","--vscode-panel-border":"#999999","--vscode-textCodeBlock-background":"#f4f4f4","--vscode-editorGroupHeader-tabsBackground":"#eeeeee","--vscode-charts-blue":"#005fb8","--vscode-charts-green":"#18752c","--vscode-charts-purple":"#7430a5","--vscode-charts-yellow":"#785500","--vscode-charts-orange":"#a33700"},
    contrast:{"--vscode-foreground":"#ffffff","--vscode-sideBar-background":"#000000","--vscode-editor-background":"#000000","--vscode-input-background":"#000000","--vscode-input-foreground":"#ffffff","--vscode-input-border":"#ffffff","--vscode-descriptionForeground":"#ffffff","--vscode-button-secondaryForeground":"#ffffff","--vscode-button-secondaryBackground":"#000000","--vscode-button-secondaryHoverBackground":"#222222","--vscode-panel-border":"#ffffff","--vscode-textCodeBlock-background":"#000000","--vscode-editorGroupHeader-tabsBackground":"#000000","--vscode-charts-blue":"#00ffff","--vscode-charts-green":"#00ff00","--vscode-charts-purple":"#ff99ff","--vscode-charts-yellow":"#ffff00","--vscode-charts-orange":"#ffbb66"},
  };
  for(const [name,palette] of Object.entries(palettes)){
    await evaluate(`(()=>{let rules=document.querySelector('style').sheet;rules.insertRule(':root { '+Object.entries(${JSON.stringify(palette)}).map(([key,value])=>key+':'+value+' !important').join(';')+' }',rules.cssRules.length)})()`);
    await check(`readable text and distinct mode accents in ${name} palette`,"(()=>{let luminance=color=>{let rgb=color.match(/[0-9.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4});return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722};for(let selector of ['body','.code-block pre','.composer-box']){let node=document.querySelector(selector),style=getComputedStyle(node),a=luminance(style.color),b=luminance(style.backgroundColor);if((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)<4.5)return false;}return getComputedStyle(document.querySelector('[data-mode=PLAN]')).backgroundColor!==getComputedStyle(document.querySelector('[data-mode=CODE]')).backgroundColor&&document.documentElement.scrollWidth===innerWidth})()");
    const themed=await call("Page.captureScreenshot",{format:"png"});writeFileSync(join(evidence,`chat-${name}.png`),Buffer.from(themed.data,"base64"));
  }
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
