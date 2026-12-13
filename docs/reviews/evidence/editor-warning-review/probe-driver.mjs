import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,openSync,closeSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const root=mkdtempSync(join(tmpdir(),'agentstudio-editor-warning-'));
const environment={};for(const key of ['PATH','HOME','USER','LOGNAME','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS','TMPDIR'])if(process.env[key]!==undefined)environment[key]=process.env[key];
const results=[];
for(const [name,extra] of [['baseline',{}],['builtin-ai-disabled',{'chat.disableAIFeatures':true}]]){
 const dir=join(root,name),profile=join(dir,'profile'),workspace=join(dir,'workspace');mkdirSync(join(profile,'User'),{recursive:true});mkdirSync(workspace,{recursive:true});
 writeFileSync(join(profile,'User/settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,'workbench.startupEditor':'none','update.mode':'none','extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'telemetry.telemetryLevel':'off','window.restoreWindows':'none',...extra},null,2));
 const path=join(dir,'console.log'),fd=openSync(path,'wx',0o600);const child=spawn('/usr/share/code/code',[workspace,'--user-data-dir',profile,'--extensions-dir',join(dir,'extensions'),'--disable-extensions','--disable-gpu','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--new-window','--password-store=basic','--log','trace','--verbose'],{env:environment,stdio:['ignore',fd,fd],detached:true});
 let expired=false;const stop=()=>{try{process.kill(-child.pid,'SIGTERM')}catch(e){if(e.code!=='ESRCH')throw e}};
 const timer=setTimeout(()=>{expired=true;stop()},10000);let killer;const result=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('spawn',()=>{killer=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL')}catch(e){if(e.code!=='ESRCH')reject(e)}},15000)});child.once('close',(code,signal)=>resolve({code,signal}));});clearTimeout(timer);clearTimeout(killer);closeSync(fd);
 const consoleText=readFileSync(path,'utf8');results.push({name,profile,path,...result,scheduledStop:expired,sdkWarnings:consoleText.split('Unable to load session-bound SDK installation receipts').length-1,clipboardErrors:(consoleText.match(/Add application\/vnd\.portal\./g)||[]).length,bytes:Buffer.byteLength(consoleText)});
}
writeFileSync(join(root,'summary.json'),JSON.stringify({root,agentStudioLoaded:false,results},null,2)+'\n');console.log(JSON.stringify({root,agentStudioLoaded:false,results}));
