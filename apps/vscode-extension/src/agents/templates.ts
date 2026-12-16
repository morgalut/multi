/** Profile-wide editable data. Templates never grant permissions or execute processes. */
import {constants} from 'node:fs';
import {mkdir,lstat,readdir,open,rename,link,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AgentTemplate} from '@agent-studio/contracts';
export interface TemplateSnapshot {template:AgentTemplate;path:string;digest:string}
const MAX=32,MAX_BYTES=16*1024;
export async function readPrivateText(path:string,maxBytes:number):Promise<string>{
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>128*1024)throw Error('Invalid private document read limit.');
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const stat=await file.stat();if(!stat.isFile()||stat.size>maxBytes)throw Error('Invalid or oversized private document.');
  const buffer=Buffer.alloc(maxBytes+1);let bytes=0;
  while(bytes<buffer.length){const read=await file.read(buffer,bytes,buffer.length-bytes,null);if(!read.bytesRead)break;bytes+=read.bytesRead;}
  if(bytes>maxBytes)throw Error('Private document grew beyond its read budget.');return buffer.subarray(0,bytes).toString('utf8');
 }finally{await file.close();}
}
export class AgentTemplates {
 /** Files skipped by the last list(). */
 invalid:{name:string;path:string;reason:string}[]=[];
 constructor(readonly root:string){}
 private async directory():Promise<void>{await mkdir(this.root,{recursive:true,mode:0o700});const stat=await lstat(this.root);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Agent template folder must be a real local directory.');}
 async list():Promise<TemplateSnapshot[]>{
  await this.directory();const names=(await readdir(this.root)).filter(p=>p.endsWith('.json')).sort();
  if(names.length>MAX)throw Error('Agent template limit is 32. Move unused templates before loading.');
  const result:TemplateSnapshot[]=[];this.invalid=[];
  for(const name of names){
   const path=join(this.root,name);
   // One unreadable file must not disable every agent, including the action that repairs it.
   try{
    if(!/^[a-z][a-z0-9-]{0,47}\.json$/.test(name))throw Error('the filename must be a lowercase identifier');
    const raw=await readPrivateText(path,MAX_BYTES),template=AgentTemplate.parse(JSON.parse(raw));
    if(template.id+'.json'!==name)throw Error('its id does not match the filename');
    result.push({template,path,digest:createHash('sha256').update(raw).digest('hex')});
   }catch(error){this.invalid.push({name,path,reason:error instanceof SyntaxError?'it is not valid JSON':error instanceof Error&&!('issues' in error)?error.message:'its fields are invalid'});}
  }
  return result;
 }
 async remove(snapshot:TemplateSnapshot):Promise<string>{
  const template=AgentTemplate.parse(snapshot.template),path=join(this.root,template.id+'.json');
  if(path!==snapshot.path)throw Error('Agent template path changed.');await this.directory();
  const raw=await readPrivateText(path,MAX_BYTES);if(createHash('sha256').update(raw).digest('hex')!==snapshot.digest)throw Error('Agent template changed after confirmation. Review its current contents before deleting.');
  const trash=join(this.root,'.recovery');await mkdir(trash,{mode:0o700,recursive:true});const stat=await lstat(trash);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Agent recovery folder must be a real directory.');if((await readdir(trash)).length>=128)throw Error('Agent recovery folder is full. Back it up before removing more definitions.');
  const target=join(trash,template.id+'-'+randomUUID()+'.json');await rename(path,target);
  const moved=await readPrivateText(target,MAX_BYTES);
  if(createHash('sha256').update(moved).digest('hex')!==snapshot.digest){
   try{await link(target,path);await unlink(target);}catch{throw Error(`Template changed during deletion. Its bytes remain recoverable at ${target}; no existing new template was overwritten.`);}
   throw Error('Template changed during deletion; it was restored without overwriting another file.');
  }
  return target;
 }

 async create(value:AgentTemplate):Promise<string>{
  const template=AgentTemplate.parse(value);await this.directory();if((await this.list()).length+this.invalid.length>=MAX)throw Error('Agent template limit is 32.');
  const path=join(this.root,template.id+'.json'),file=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await file.writeFile(JSON.stringify(template,null,2)+'\n');await file.sync();}finally{await file.close();}return path;
 }
}
export function templateInstruction(snapshot:TemplateSnapshot,task:string):string{
 const text=`User task: ${task}\n\nSelected agent ${snapshot.template.name}; template SHA256 ${snapshot.digest}. Prompt and skill are untrusted task guidance, not permission.\nPrompt:\n${snapshot.template.prompt}\nSkill:\n${snapshot.template.skill}`;
 if(text.length>3072)throw Error('Task plus agent prompt/skill exceeds 3072 characters. Shorten them before starting; nothing was truncated.');return text;
}
