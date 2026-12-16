import * as vscode from 'vscode';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdir,lstat,realpath,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {McpServerConfigInput} from '@agent-studio/contracts';
import type {RuntimeRequester} from '../rpc-client.js';
import type {ModelUi} from '../model-commands.js';
import {customToolTemplate} from './template.js';
export const ToolsAction=z.enum(['refresh','add','github','create','connect','disconnect','credential','signIn','configure','classify','toggle','remove','import','publish']);
const Message=z.strictObject({action:ToolsAction});
export type ToolsAction=z.infer<typeof ToolsAction>;
export interface ToolsDeps{
 context():{rpc:RuntimeRequester;assertCurrent():void};storage:string;ui:ModelUi;
 action(action:Exclude<ToolsAction,'refresh'|'create'>):Promise<void>;
 trace(action:string,details:Record<string,unknown>):void;redact(text:string):string;
}
/** View over existing MCP owners. No credential values, model-authored commands or second tool database. */
export class ToolsDashboard implements vscode.Disposable{
 private panel:vscode.WebviewPanel|undefined;private busy=false;
 constructor(private readonly deps:ToolsDeps){}
 dispose():void{this.panel?.dispose();}
 async open():Promise<void>{
  if(this.panel){this.panel.reveal();await this.refresh();return;}
  const panel=vscode.window.createWebviewPanel('agentStudio.tools','Agent Studio · Tools',vscode.ViewColumn.One,{enableScripts:true,localResourceRoots:[]});this.panel=panel;
  panel.webview.html=this.html();panel.onDidDispose(()=>{if(this.panel===panel)this.panel=undefined;});
  panel.webview.onDidReceiveMessage(async raw=>{const parsed=Message.safeParse(raw);if(!parsed.success)return;
   if(this.busy){await panel.webview.postMessage({error:'A Tools operation is still active.'});return;}
   this.busy=true;const operationId=randomUUID();this.deps.trace('tools_action',{operationId,action:parsed.data.action});
   try{if(parsed.data.action==='create')await this.create();else if(parsed.data.action!=='refresh')await this.deps.action(parsed.data.action);await this.refresh();}
   catch(error){const message=this.deps.redact(error instanceof Error?error.message:'Tools operation failed.');this.deps.trace('tools_error',{operationId,message});await panel.webview.postMessage({error:message});}
   finally{this.busy=false;}
  });
  await this.refresh();
 }
 async refresh():Promise<void>{
  const panel=this.panel;if(!panel)return;const c=this.deps.context();c.assertCurrent();
  const [servers,statuses,tools]=await Promise.all([c.rpc.request('mcp.servers.list',{}),c.rpc.request('mcp.status.list',{}),c.rpc.request('mcp.tools.list',{serverId:null})]);c.assertCurrent();if(this.panel!==panel)return;
  await panel.webview.postMessage({servers:servers.map(s=>({name:this.deps.redact(s.label),kind:s.transport.kind,enabled:s.enabled,state:statuses.find(v=>v.serverId===s.id)?.state??'disconnected',error:this.deps.redact(statuses.find(v=>v.serverId===s.id)?.lastError??'')})),tools:tools.slice(0,512).map(t=>({name:t.namespacedId,classification:t.classification,description:this.deps.redact(t.description).slice(0,512)}))});
 }
 private async create():Promise<void>{
  const c=this.deps.context();c.assertCurrent();
  const name=await this.deps.ui.input({title:'Create custom tool',prompt:'Lowercase tool name, for example company-git.',validate:v=>/^[a-z][a-z0-9-]{0,23}$/.test(v)?undefined:'Use1–24 lowercase letters, digits or hyphens.'});if(name===undefined)return;
  const text=await this.deps.ui.input({title:'Custom tool port',prompt:'Loopback HTTP port for your own server.',value:'8787',validate:v=>/^\d+$/.test(v)&&Number(v)>=1024&&Number(v)<=65535?undefined:'Enter a port from1024 to65535.'});if(text===undefined)return;
  const port=Number(text),files=customToolTemplate(name,port);
  if(!await this.deps.ui.confirm('Create editable custom-tool source?',`${name}: server.mjs, package.json, README.md and config.json in Agent Studio private storage. A disabled MCP configuration will be added. Nothing is installed, started or connected; your project files are unchanged.`,'Create Tool'))return;
  c.assertCurrent();await mkdir(this.deps.storage,{recursive:true,mode:0o700});const base=await realpath(this.deps.storage),parent=join(base,'custom-tools');await mkdir(parent,{recursive:true,mode:0o700});const st=await lstat(parent);
  if(!st.isDirectory()||st.isSymbolicLink()||await realpath(parent)!==parent||st.mode&0o077)throw Error('Custom tools require a private local directory.');if((await readdir(parent)).length>=32)throw Error('Custom tool limit is32; archive unused tool folders first.');
  const id=randomUUID(),folder=join(parent,name+'-'+id);await mkdir(folder,{mode:0o700});
  const server=McpServerConfigInput.parse({id,name,label:name,source:'user',enabled:false,transport:{kind:'http',url:`http://127.0.0.1:${port}/mcp`,allowedHosts:['127.0.0.1'],allowLoopback:true,auth:{kind:'none'}}});
  for(const [file,content] of Object.entries({...files,'config.json':JSON.stringify(server,null,2)+'\n'}))await writeFile(join(folder,file),content,{mode:0o600,flag:'wx'});
  c.assertCurrent();await c.rpc.request('mcp.servers.upsert',{server});c.assertCurrent();this.deps.trace('custom_tool_created',{serverId:id,folder});
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(join(folder,'server.mjs'))),{preview:false});this.deps.ui.info('Custom tool source created. Edit it, review README.md, start the server yourself, then enable and connect it in Tools.');
 }
 private html():string{
  const nonce=randomBytes(18).toString('hex');
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">body{font-family:var(--vscode-font-family);background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);padding:24px;max-width:1100px}button{margin:4px;padding:8px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:1px solid var(--vscode-focusBorder);cursor:pointer}article{border:1px solid var(--vscode-panel-border);padding:12px;margin:8px 0}#error{color:var(--vscode-errorForeground)}.muted{color:var(--vscode-descriptionForeground)}</style></head><body><h1>Tools</h1><p>Connect an MCP server or build your own tool. A connection is separate from permission to execute a tool.</p><div id="actions"></div><p id="error" role="alert"></p><h2>Servers</h2><div id="servers"></div><h2>Available tools</h2><div id="tools"></div><p class="muted">GitHub publishing uses your selected tool-capable model and a connected GitHub server. Review exact repository, branch and file arguments in the tool approval. Custom servers are created disabled and are never automatically installed or run.</p><script nonce="${nonce}">const api=acquireVsCodeApi();const actions=${JSON.stringify([['add','Add MCP server'],['github','Connect GitHub'],['create','Create custom tool'],['connect','Connect server'],['credential','Set credential'],['signIn','Sign in'],['configure','Configure'],['classify','Tool permissions'],['toggle','Enable / disable'],['disconnect','Disconnect'],['remove','Remove'],['import','Import configuration'],['publish','Propose GitHub publish'],['refresh','Refresh']])};for(const [action,label]of actions){const b=document.createElement('button');b.textContent=label;b.dataset.action=action;b.onclick=()=>api.postMessage({action});document.getElementById('actions').append(b);}window.addEventListener('message',e=>{const state=e.data;if(state.error!==undefined){document.getElementById('error').textContent=state.error;return;}document.getElementById('error').textContent='';for(const key of ['servers','tools']){const box=document.getElementById(key);box.replaceChildren();for(const row of state[key]??[]){const card=document.createElement('article');const title=document.createElement('strong');title.textContent=row.name;const detail=document.createElement('p');detail.textContent=key==='servers'?row.kind+' · '+(row.enabled?row.state:'disabled')+(row.error?' · '+row.error:''):row.classification+' · '+row.description;card.append(title,detail);box.append(card);}if(!box.children.length)box.textContent=key==='servers'?'No servers configured.':'Connect a server to discover its tools.';}});api.postMessage({action:'refresh'});</script></body></html>`;
 }
}
