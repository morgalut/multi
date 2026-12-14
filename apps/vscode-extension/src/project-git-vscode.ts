/** Explicit native UI intent delegates local Git management to VS Code's existing Git extension. */
import * as vscode from 'vscode';
import {lstat,realpath} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import type {ModelUi} from './model-commands.js';
import {displayApprovalJson} from './safety-command.js';
import {prepareProjectGit,type ProjectGitScope,type ProjectGitInfo,type ProjectGitAudit} from './project-git.js';
interface Repository {rootUri:vscode.Uri;state:{HEAD?:{commit?:string};indexChanges:readonly unknown[];workingTreeChanges:readonly unknown[];untrackedChanges:readonly unknown[]};status():Promise<void>}
interface GitApi {openRepository(root:vscode.Uri):Promise<Repository|null>;init(root:vscode.Uri,options:{defaultBranch:string}):Promise<Repository|null>}
interface GitExtension {enabled:boolean;getAPI(version:1):GitApi}
async function metadata(root:string):Promise<'directory'|'file'|'missing'>{
 try{const stat=await lstat(join(root,'.git'));if(stat.isSymbolicLink())throw Error('Git metadata is a symlink. Git setup will not follow or replace it.');if(stat.isDirectory())return 'directory';if(stat.isFile())return 'file';throw Error('Unsupported Git metadata. Inspect it in Source Control.');}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'missing';throw error;}
}
export async function openProjectGit(scope:()=>ProjectGitScope,ui:ModelUi,audit?:(event:ProjectGitAudit)=>void):Promise<void>{
 const first=scope();if(!first.trusted||first.busy)throw Error('Use a trusted idle local project for Git setup.');
 const extension=vscode.extensions.getExtension<GitExtension>('vscode.git');if(!extension)throw Error('Enable VS Code’s built-in Git extension and install Git to prepare this project.');
 const exports=await extension.activate();const activated=scope();if(activated.root!==first.root||activated.sessionId!==first.sessionId||!activated.trusted||activated.busy)throw Error('The project or active work changed while loading Git setup.');if(!exports.enabled)throw Error('Enable VS Code’s built-in Git extension to prepare this project.');const api=exports.getAPI(1);
 await prepareProjectGit({scope,...(audit?{audit}:{}),
  inspect:async root=>{
   if(await realpath(root)!==resolve(root))throw Error('Choose the real project directory for Git setup; linked folders are unsupported.');
   const kind=await metadata(root);if(kind==='file')return {kind:'worktree',root,hasCommit:false,changes:0};
   if(kind==='missing'){
    for(let path=dirname(root),depth=0;depth<128;depth++){
     if(await metadata(path)!=='missing')return {kind:'parent',root:path,hasCommit:false,changes:0};
     const parent=dirname(path);if(parent===path)break;path=parent;
    }
    return {kind:'missing',root,hasCommit:false,changes:0};
   }
   const repo=await api.openRepository(vscode.Uri.file(root));if(!repo)throw Error('Git metadata exists but VS Code could not open it. It was preserved; inspect Source Control.');await repo.status();
   const result:ProjectGitInfo={kind:'repository',root:resolve(repo.rootUri.fsPath),hasCommit:!!repo.state.HEAD?.commit,changes:repo.state.indexChanges.length+repo.state.workingTreeChanges.length+repo.state.untrackedChanges.length};return result;
  },
  confirm:root=>ui.confirm('Create local Git repository?',`Project: ${displayApprovalJson(root)}\n\nCreate local .git metadata for this folder. Existing source files remain in place. Next, review files and make the first baseline commit in Source Control. This action does not stage files, commit credentials, configure a remote or publish anything.`,'Create local Git'),
  initialize:async root=>{const repo=await api.init(vscode.Uri.file(root),{defaultBranch:'main'});if(!repo||resolve(repo.rootUri.fsPath)!==root)throw Error('Local Git setup outcome was not confirmed. Inspect the folder before another request.');},
  openSourceControl:async()=>{await vscode.commands.executeCommand('workbench.view.scm');},info:message=>ui.info(message),
 });
}
