/** Profile-wide connection configuration in the existing encrypted SecretStorage.
 * Runtime databases stay per workspace and remain their sole writers. No keys, sessions,
 * model selections, approvals or project contents are copied into connection metadata.
 */
import {z} from 'zod';
import {canonicalJson,ModelConnection,ModelRuntimeMethods,type ModelConnection as Connection} from '@agent-studio/contracts';
import {type SecretStore,type CredentialVault,refBelongsTo} from './credentials.js';
import {listModelConnections} from './model-catalog.js';
import {RpcRequestError,type RuntimeRequester} from './rpc-client.js';
export const SHARED_CONNECTION_PREFIX='agentStudio.sharedConnection.v1.';
const Entry=z.strictObject({version:z.literal(1),connection:ModelConnection.nullable()});
interface ProfileSecrets extends Pick<SecretStore,'get'|'store'>{keys():PromiseLike<string[]>;}
const inputOf=({createdAt:_,...input}:Connection)=>{void _;return input;};
const usable=(c:Connection)=>c.kind!=='fake'&&(c.credentialRef===null||refBelongsTo(c));
export class SharedModels{
 constructor(private readonly store:ProfileSecrets){}
 private async entries():Promise<Map<string,Connection|null>>{
  const keys=(await this.store.keys()).filter(k=>k.startsWith(SHARED_CONNECTION_PREFIX));
  if(keys.length>256)throw Error('Shared connection metadata limit exceeded.');
  const rows=new Map<string,Connection|null>();
  for(const key of keys){
   const id=key.slice(SHARED_CONNECTION_PREFIX.length);
   if(!z.string().uuid().safeParse(id).success)throw Error('Invalid shared connection identity.');
   const raw=await this.store.get(key);if(raw===undefined)continue;
   if(raw.length>8192)throw Error('Shared connection metadata limit exceeded.');
   let entry:z.infer<typeof Entry>;try{entry=Entry.parse(JSON.parse(raw));}catch{throw Error('Invalid shared connection configuration.');}
   if(entry.connection&&(entry.connection.id!==id||!usable(entry.connection)))throw Error('Shared connection identity or credential reference mismatch.');
   rows.set(id,entry.connection);
  }
  return rows;
 }
 async publish(connection:Connection):Promise<void>{
  const c=ModelConnection.parse(connection);if(!usable(c))throw Error('Invalid shared provider connection.');
  // New keyless local servers stay project-local. A shared connection may explicitly become keyless.
  if(c.credentialRef===null&&await this.store.get(SHARED_CONNECTION_PREFIX+c.id)===undefined)return;
  if(await this.store.get(SHARED_CONNECTION_PREFIX+c.id)===undefined&&(await this.store.keys()).filter(k=>k.startsWith(SHARED_CONNECTION_PREFIX)).length>=256)throw Error('Shared connection metadata limit exceeded.');
  const raw=JSON.stringify({version:1,connection:c});if(raw.length>8192)throw Error('Shared connection metadata limit exceeded.');
  await this.store.store(SHARED_CONNECTION_PREFIX+c.id,raw);
 }
 private async remove(id:string):Promise<void>{await this.store.store(SHARED_CONNECTION_PREFIX+id,JSON.stringify({version:1,connection:null}));}
 wrap(rpc:RuntimeRequester):RuntimeRequester{
  return {...(rpc.version===undefined?{}:{version:rpc.version}),request:async(method,params)=>{
   const result=await rpc.request(method,params);
   try{
    if(method==='models.connections.upsert')await this.publish(ModelConnection.parse(result));
    if(method==='models.connections.remove'){const p=ModelRuntimeMethods['models.connections.remove'].params.parse(params);await this.remove(p.connectionId);}
   }catch{throw new RpcRequestError('remote','UNKNOWN_OUTCOME','The local connection changed but profile sharing was not confirmed. Refresh saved settings before retrying.',method);}
   return result;
  }};
 }
 async reconcile(rpc:RuntimeRequester,vault:CredentialVault):Promise<void>{
  const rows=await this.entries(),local=await listModelConnections(rpc);
  // Migrate existing saved keys when their original project is opened. Tombstones always win.
  for(const c of local)if(usable(c)&&c.credentialRef!==null&&!rows.has(c.id)&&await vault.has(c)){
   const latest=await this.store.get(SHARED_CONNECTION_PREFIX+c.id);
   if(latest===undefined){await this.publish(c);rows.set(c.id,c);}
  }
  const current=new Map(local.map(c=>[c.id,c]));
  for(const [id,connection] of rows){
   if(connection===null){if(current.has(id))await rpc.request('models.connections.remove',{connectionId:id});continue;}
   const previous=current.get(id);
   if(!previous||canonicalJson(inputOf(previous))!==canonicalJson(inputOf(connection))){
    await rpc.request('models.credentials.clear',{connectionId:id});
    await rpc.request('models.connections.upsert',{connection:inputOf(connection)});
   }
  }
  for(const c of await listModelConnections(rpc))if(c.kind!=='fake'&&(c.credentialRef===null||!await vault.has(c)))await rpc.request('models.credentials.clear',{connectionId:c.id});
 }
}

/** Coalesce events at the owner; make at most one catch-up pass when a key changes during a refresh. */
export async function refreshStableSettings(refresh:()=>Promise<void>,revision:()=>number):Promise<void>{
 for(let pass=0;pass<2;pass++){const before=revision();await refresh();if(revision()===before)return;}
 throw Error('Shared settings changed repeatedly during refresh. Retry the action explicitly.');
}
