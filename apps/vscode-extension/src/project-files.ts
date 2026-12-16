/** Bounded native file selection shared by context preview and user-requested edits. */
import * as vscode from 'vscode';
import {setTimeout,clearTimeout} from 'node:timers';
import {PatchPath,PROJECT_EDIT_PROTOCOL_VERSION} from '@agent-studio/contracts';
import {referencedCandidates,locateValidatedPaths,narrowCreateScope} from './workflow/project-scope.js';
import type {WorkflowContext} from './workflow/editor.js';
import type {ModelUi} from './model-commands.js';
const PROJECT_FILE_EXCLUDE='{**/{.git,node_modules,target,dist,build,out,.venv,venv,__pycache__,.aws,.ssh,.codex,.claude}/**,**/.env*,**/*.{pem,key,p12,pfx,db,sqlite,log}}';
/** Ticked files are kept and one helper step (New before Browse) may add to them. */
export function filePicks<T extends {choice:'file'|'browse'|'new'}>(rows:readonly T[]):{files:T[];extra:'new'|'browse'|null}{return {files:rows.filter(row=>row.choice==='file'),extra:rows.some(row=>row.choice==='new')?'new':rows.some(row=>row.choice==='browse')?'browse':null};}
export async function selectProjectFiles(context:()=>WorkflowContext,ui:ModelUi,scripted:boolean,edit=false):Promise<string[]|undefined>{
 const scope=context();scope.assertCurrent();
 if(scripted){const text=await ui.input({title:edit?'Choose files to edit':'Choose project files',prompt:'Select 1–8 project-relative files as a JSON array.',value:'["README.md"]'});scope.assertCurrent();if(text===undefined)return;const paths:unknown=JSON.parse(text);if(!Array.isArray(paths)||paths.length<1||paths.length>8||paths.some(path=>!PatchPath.safeParse(path).success)||new Set(paths).size!==paths.length)throw Error('Select 1–8 unique portable project paths.');return paths as string[];}
 const candidates=await projectFileMap(scope);
 scope.assertCurrent();
 const rows:Array<{label:string;choice:'file'|'browse'|'new';uri?:vscode.Uri}>=candidates.slice(0,256).map(uri=>({label:vscode.workspace.asRelativePath(uri,false),choice:'file' as const,uri})).filter(row=>/\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|c|h|cpp|hpp|json|toml|ya?ml|md|txt|css|html|sh|sql)$/i.test(row.label)).sort((a,b)=>a.label.localeCompare(b.label));
 rows.push({label:'Browse other project files…',choice:'browse'});if(edit)rows.push({label:'Create a new file…',choice:'new'});
 const chosen=await vscode.window.showQuickPick(rows,{title:edit?'Files this request may edit':'Project context files',placeHolder:'Choose 1–8 files. Missing parent folders are created with the approved files. Native path checks still apply.',canPickMany:true,ignoreFocusOut:true});scope.assertCurrent();
 if(!chosen?.length)return;
 const {files,extra}=filePicks(chosen),ticked=files.flatMap(row=>row.uri?[PatchPath.parse(vscode.workspace.asRelativePath(row.uri,false))]:[]);
 const merge=(paths:string[])=>{const all=[...new Set([...ticked,...paths])];if(all.length<1||all.length>8)throw Error('Select 1–8 files inside this project only.');return all;};
 if(extra==='new'){
  const path=await ui.input({title:'New project file',prompt:'Enter one portable project-relative path. Missing folders are created on approval.',value:'hello-world.js',validate:value=>PatchPath.safeParse(value).success?undefined:'Enter a safe project-relative file path.'});scope.assertCurrent();return path===undefined?undefined:merge([PatchPath.parse(path)]);
 }
 if(extra===null)return merge([]);
 const selected=await vscode.window.showOpenDialog({title:'Choose up to eight project files',canSelectFiles:true,canSelectFolders:false,canSelectMany:true,defaultUri:vscode.Uri.file(scope.workspaceRoot),openLabel:edit?'Select files to edit':'Preview context'});scope.assertCurrent();
 if(!selected)return;
 if(selected.length<1||selected.length>8||selected.some(uri=>uri.scheme!=='file'||vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath!==scope.workspaceRoot))throw Error('Select 1–8 files inside this project only.');
 return merge(selected.map(uri=>PatchPath.parse(vscode.workspace.asRelativePath(uri,false))));
}

/** Names only; source bodies are captured later by the existing native workflow. */
async function projectFileMap(scope:WorkflowContext):Promise<vscode.Uri[]>{
 const cancellation=new vscode.CancellationTokenSource(),deadline=setTimeout(()=>cancellation.cancel(),5000);
 let candidates:vscode.Uri[];
 try{candidates=await vscode.workspace.findFiles(new vscode.RelativePattern(scope.workspaceRoot,'**/*'),PROJECT_FILE_EXCLUDE,257,cancellation.token);if(cancellation.token.isCancellationRequested)throw Error('Project map timed out. Choose a smaller project folder.');}finally{clearTimeout(deadline);cancellation.dispose();}
 return candidates;
}
export async function automaticEditFiles(context:()=>Promise<WorkflowContext>,instruction:string,report?:(detail:string)=>void,trace:(fields:{proposed:string[];used:string[];dropped:string[]})=>void=()=>undefined):Promise<string[]>{
 const scope=await context();scope.assertCurrent();
 report?.('Reading the open project file map');
 const uris=await projectFileMap(scope);scope.assertCurrent();
 const initial=uris.map(uri=>vscode.workspace.asRelativePath(uri,false)).filter(p=>PatchPath.safeParse(p).success).sort().slice(0,256);
 const active=vscode.window.activeTextEditor?.document.uri;
 const activePath=active?.scheme==='file'&&vscode.workspace.getWorkspaceFolder(active)?.uri.fsPath===scope.workspaceRoot?vscode.workspace.asRelativePath(active,false):null;
 const cancellation=new vscode.CancellationTokenSource(),deadline=setTimeout(()=>cancellation.cancel(),5000);
 const lookup=async(pattern:string)=>{
  const matches=await vscode.workspace.findFiles(new vscode.RelativePattern(scope.workspaceRoot,pattern),PROJECT_FILE_EXCLUDE,3,cancellation.token);scope.assertCurrent();
  if(cancellation.token.isCancellationRequested)throw Error('Targeted project lookup timed out. Use Choose files.');
  return matches.map(uri=>vscode.workspace.asRelativePath(uri,false));
 };
 let all:string[];
 try{
  all=await referencedCandidates(instruction,initial,lookup);
  if(activePath&&!all.includes(activePath)){const matches=await lookup(activePath);if(matches.includes(activePath))all.unshift(activePath);}
  if(activePath&&all.includes(activePath))all=[activePath,...all.filter(path=>path!==activePath)];
 }finally{clearTimeout(deadline);cancellation.dispose();}
 const candidates=all.slice(0,256);
 if((scope.version??0)<PROJECT_EDIT_PROTOCOL_VERSION)throw Error('Automatic project discovery needs the updated runtime. Reload the window, or use Choose files.');
 if(!scope.modelDigest)throw Error('Choose a real model before requesting a project edit.');
 const params={sessionId:scope.session.id,expectedModelDigest:scope.modelDigest,instruction,candidates,activePath:activePath&&candidates.includes(activePath)?activePath:null};
 while(params.candidates.length&&new TextEncoder().encode(JSON.stringify(params)).byteLength>24*1024)params.candidates.pop();
 if(params.activePath&&!params.candidates.includes(params.activePath))params.activePath=null;
 if(new TextEncoder().encode(JSON.stringify(params)).byteLength>24*1024)throw Error('Shorten this request or use Choose files.');
 return locateValidatedPaths(instruction,params.candidates,async text=>{
  const {paths}=await scope.request('workflow.edit.locate',{...params,instruction:text});scope.assertCurrent();const narrowed=narrowCreateScope(instruction,paths,params.candidates);if(narrowed.dropped.length)trace({proposed:paths,used:narrowed.paths,dropped:narrowed.dropped});return narrowed.paths;
 },async path=>{
  const uri=vscode.Uri.joinPath(vscode.Uri.file(scope.workspaceRoot),...path.split('/').filter(Boolean));
  try{const stat=await vscode.workspace.fs.stat(uri);scope.assertCurrent();return (stat.type&vscode.FileType.SymbolicLink)!==0?'file':(stat.type&vscode.FileType.Directory)!==0?'directory':'file';}
  catch(error){scope.assertCurrent();if(error instanceof vscode.FileSystemError&&error.code==='FileNotFound')return 'absent';throw error;}
 },detail=>report?.(`${detail} (${params.candidates.length} filenames mapped)`));

}
