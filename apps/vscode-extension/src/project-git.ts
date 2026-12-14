/** Human project-management operation. Never a model tool or authority to stage, commit or push. */
export interface ProjectGitScope {root:string;sessionId:string|null;trusted:boolean;busy:boolean}
export interface ProjectGitInfo {kind:'missing'|'repository'|'parent'|'worktree';root:string;hasCommit:boolean;changes:number}
export interface ProjectGitAudit {phase:'decision'|'initialize_requested'|'initialized'|'reused';scope:ProjectGitScope;approved?:boolean}
export interface ProjectGitPort {
 audit?:(event:ProjectGitAudit)=>void;
 scope():ProjectGitScope;inspect(root:string):Promise<ProjectGitInfo>;
 confirm(root:string):Promise<boolean>;initialize(root:string):Promise<void>;
 openSourceControl():Promise<void>;info(message:string):void;
}
export async function prepareProjectGit(port:ProjectGitPort):Promise<void>{
 const pin=port.scope();
 const check=()=>{const now=port.scope();if(!now.trusted)throw Error('Trust this local workspace before Git setup.');if(now.busy)throw Error('Finish or cancel active work before Git setup.');if(now.root!==pin.root||now.sessionId!==pin.sessionId)throw Error('The project or session changed during Git setup.');};
 check();let info=await port.inspect(pin.root);check();
 const supported=()=>{if(info.kind==='parent')throw Error('This folder already belongs to a parent Git repository. Open its root in Source Control; no nested repository was created.');if(info.kind==='worktree')throw Error('Existing worktree/submodule metadata was preserved. Native snapshots currently require a standalone local Git clone.');if(info.root!==pin.root)throw Error('Git returned a different project root. No initialization was requested.');};
 supported();
 if(info.kind==='missing'){
  const approved=await port.confirm(pin.root);port.audit?.({phase:'decision',scope:pin,approved});if(!approved)return;check();
  // A repository created while the prompt was open belongs to the user; never reinitialize it.
  info=await port.inspect(pin.root);check();supported();
  if(info.kind==='missing'){
   port.audit?.({phase:'initialize_requested',scope:pin});await port.initialize(pin.root);check();info=await port.inspect(pin.root);check();supported();
   if(info.kind!=='repository')throw Error('Git initialization was not confirmed. Inspect Source Control before trying again; nothing was retried.');
   port.audit?.({phase:'initialized',scope:pin});
  }
 }
 port.audit?.({phase:'reused',scope:pin});await port.openSourceControl();check();
 port.info(info.hasCommit?`Using the existing local Git repository. ${info.changes} pending change(s). Review and commit changes in Source Control before native editing; your task remains available.`:'Local Git repository is ready. Review files in Source Control and create the first local commit to establish a baseline. Keep credentials excluded. Your task remains available for planning or explicit retry.');
}
