/** Actual Agent Studio composer -> real Ollama -> game -> native command test. */
import {startOllamaTrace} from './ollama-trace.mjs';
import {createRequire} from 'node:module';
import {fileURLToPath,URL} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import net from 'node:net';
import {once} from 'node:events';
import console from 'node:console';
import process from 'node:process';
const root=fileURLToPath(new URL('../..',import.meta.url)),req=createRequire(path.join(root,'package.json'));
const pong=process.env.AS_CHAT_TEST==='pong',feedback=process.env.AS_CHAT_TEST==='feedback';
const tmp=fs.mkdtempSync(feedback?'/tmp/agentstudio-feedback-live-':pong?'/tmp/agentstudio-pong-live-':'/tmp/agentstudio-tic-tac-toe-live-'),workspace=path.join(tmp,'workspace'),user=path.join(tmp,'user');fs.mkdirSync(workspace);fs.mkdirSync(path.join(user,'User'),{recursive:true});fs.writeFileSync(path.join(workspace,'README.md'),'Disposable tic-tac-toe chat acceptance project.\n');
const env={PATH:'/usr/bin:/bin',HOME:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Agent Studio test',GIT_AUTHOR_EMAIL:'test@invalid',GIT_COMMITTER_NAME:'Agent Studio test',GIT_COMMITTER_EMAIL:'test@invalid'};
if(feedback)fs.writeFileSync(path.join(workspace,'main.py'),'print("original")\n');
for(const args of [['init','--quiet','--initial-branch=main','--object-format=sha1'],['add',...(feedback?['README.md','main.py']:['README.md'])],['commit','--quiet','--no-gpg-sign','-m','game test base']])cp.execFileSync('/usr/bin/git',args,{cwd:workspace,env});
fs.writeFileSync(path.join(user,'User','settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,'workbench.startupEditor':'none','update.mode':'none','extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'telemetry.telemetryLevel':'off','files.autoSave':'off'}));
const server=net.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(resolve=>server.close(resolve));
const testPath=path.join(tmp,'test.cjs');await req('esbuild').build({entryPoints:[fileURLToPath(new URL(feedback?'./feedback-test.mjs':pong?'./pong-test.mjs':'./tic-tac-toe-test.mjs',import.meta.url))],outfile:testPath,bundle:true,platform:'node',format:'cjs',external:['vscode']});
console.log(JSON.stringify({evidence:tmp,workspace,realPrompt:feedback?'Fix human file and line comments':pong?'create pong game in python':'Create a tic tac toe game',cdpPort:port}));
const trace=await startOllamaTrace(path.join(tmp,'ollama-trace.json'));
try{await req('@vscode/test-electron').runTests({vscodeExecutablePath:'/usr/share/code/code',extensionDevelopmentPath:root,extensionTestsPath:testPath,launchArgs:[workspace,'--user-data-dir',user,'--extensions-dir',path.join(tmp,'extensions'),'--disable-extensions','--disable-gpu','--skip-welcome','--skip-release-notes','--disable-workspace-trust','--password-store=basic','--new-window',`--remote-debugging-port=${port}`,'--remote-debugging-address=127.0.0.1'],extensionTestsEnv:{AS_GAME_WORKSPACE:workspace,AS_GAME_EVIDENCE:tmp,AS_GAME_CDP_PORT:String(port),AS_GAME_OLLAMA_URL:trace.url,AS_GAME_WRITER:process.env.AS_PONG_WRITER??'qwen3:8b'}});}catch(error){console.error(error.message);process.exitCode=1;}finally{await trace.close();}
