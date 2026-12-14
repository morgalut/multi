/** Bounded native file selection shared by context preview and user-requested edits. */
import * as vscode from 'vscode';
import {setTimeout,clearTimeout} from 'node:timers';
import {PatchPath} from '@agent-studio/contracts';
import type {WorkflowContext} from './workflow/editor.js';
import type {ModelUi} from './model-commands.js';
export async function selectProjectFiles(context:()=>WorkflowContext,ui:ModelUi,scripted:boolean,edit=false):Promise<string[]|undefined>{
 const scope=context();scope.assertCurrent();
 if(scripted){const text=await ui.input({title:edit?'Choose files to edit':'Choose project files',prompt:'Select 1–8 project-relative files as a JSON array.',value:'["README.md"]'});scope.assertCurrent();if(text===undefined)return;const paths:unknown=JSON.parse(text);if(!Array.isArray(paths)||paths.length<1||paths.length>8||paths.some(path=>!PatchPath.safeParse(path).success)||new Set(paths).size!==paths.length)throw Error('Select 1–8 unique portable project paths.');return paths as string[];}
 const cancellation=new vscode.CancellationTokenSource(),deadline=setTimeout(()=>cancellation.cancel(),5000);
 let candidates:vscode.Uri[];
 try{candidates=await vscode.workspace.findFiles(new vscode.RelativePattern(scope.workspaceRoot,'**/*'),'{**/{.git,node_modules,target,dist,build,out,.venv,venv,__pycache__,.aws,.ssh,.codex,.claude}/**,**/.env*,**/*.{pem,key,p12,pfx,db,sqlite,log}}',257,cancellation.token);if(cancellation.token.isCancellationRequested)throw Error('Project map timed out. Choose a smaller project folder.');}finally{clearTimeout(deadline);cancellation.dispose();}
 scope.assertCurrent();
 const rows:Array<{label:string;choice:'file'|'browse'|'new';uri?:vscode.Uri}>=candidates.slice(0,256).map(uri=>({label:vscode.workspace.asRelativePath(uri,false),choice:'file' as const,uri})).filter(row=>/\.(?:[cm]?[jt]sx?|rs|py|go|java|kt|c|h|cpp|hpp|json|toml|ya?ml|md|txt|css|html|sh|sql)$/i.test(row.label)).sort((a,b)=>a.label.localeCompare(b.label));
 rows.push({label:'Browse other project files…',choice:'browse'});if(edit)rows.push({label:'Create a new file…',choice:'new'});
 const picks=await vscode.window.showQuickPick(rows,{title:edit?'Files this request may edit':'Project context files',placeHolder:'Choose 1–8 files. New files need an existing parent directory. Native path checks still apply.',canPickMany:true,ignoreFocusOut:true});scope.assertCurrent();
 if(!picks?.length)return;
 if(picks.some(row=>row.choice!=='file')&&picks.length!==1)throw Error('Choose Browse or New file alone, or select existing project files.');
 if(picks[0]?.choice==='new'){
  const path=await ui.input({title:'New project file',prompt:'Enter one portable project-relative path in an existing directory.',value:'hello-world.js',validate:value=>PatchPath.safeParse(value).success?undefined:'Enter a safe project-relative file path.'});scope.assertCurrent();return path===undefined?undefined:[PatchPath.parse(path)];
 }
 const selected=picks[0]?.choice==='browse'?await vscode.window.showOpenDialog({title:'Choose up to eight project files',canSelectFiles:true,canSelectFolders:false,canSelectMany:true,defaultUri:vscode.Uri.file(scope.workspaceRoot),openLabel:edit?'Select files to edit':'Preview context'}):picks.flatMap(row=>row.uri?[row.uri]:[]);scope.assertCurrent();
 if(!selected)return;
 if(selected.length<1||selected.length>8||selected.some(uri=>uri.scheme!=='file'||vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath!==scope.workspaceRoot))throw Error('Select 1–8 files inside this project only.');
 return selected.map(uri=>PatchPath.parse(vscode.workspace.asRelativePath(uri,false)));
}
