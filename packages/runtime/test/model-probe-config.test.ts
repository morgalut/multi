/** Delayed listings use the existing gateway/UOW; no credentials or network are used. */
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ModelConnection,type ModelInfo} from '@agent-studio/contracts';
import {RuntimeService} from '../src/application/runtime-service.js';
import {SqliteUnitOfWork} from '../src/persistence/sqlite.js';
import {ModelGateway} from '../src/models/gateway.js';
import {AdapterRegistry} from '../src/models/registry.js';
import {CredentialVault} from '../src/models/credentials.js';
import {createFakeAdapter} from '../src/models/adapters/fake.js';
import type {DiscoveredModel,ProviderAdapter} from '../src/models/types.js';
import {CLOUD_ID,conn} from './model-helpers.js';
import {fixedClock,seqIds,tempDir,type TempDir} from './helpers.js';
let tmp:TempDir,uow:SqliteUnitOfWork,service:RuntimeService;
let initial:ModelConnection,pending:{connection:ModelConnection;resolve:(models:DiscoveredModel[])=>void}[],inflight:Promise<unknown>[];
const inference=vi.fn(()=>{throw Error('No model inference is authorized by a listing.');});
const network=vi.fn(async()=>{throw Error('No network is permitted in this fixture.');});
beforeEach(async()=>{
 tmp=tempDir();const ids=seqIds(730),clock=fixedClock();uow=SqliteUnitOfWork.open(tmp.db,{ids,clock});pending=[];inflight=[];inference.mockClear();network.mockClear();
 const adapter:ProviderAdapter={kind:'openai_compatible',listModels:context=>new Promise(resolve=>pending.push({connection:structuredClone(context.connection),resolve})),stream:inference};
 const gateway=new ModelGateway({registry:new AdapterRegistry([createFakeAdapter(),adapter]),vault:new CredentialVault(),transport:()=>({request:network})});service=new RuntimeService({allowTestModels:true,uow,ids,clock,gateway});initial=await upsert(conn(CLOUD_ID));
});
afterEach(async()=>{for(const request of pending)request.resolve([]);await Promise.allSettled(inflight);await service.dispose();uow.close();tmp.cleanup();});
async function upsert(connection:ModelConnection){const{createdAt,...input}=connection;void createdAt;return ModelConnection.parse(await service.handle('models.connections.upsert',{connection:input}));}
function probe(){const result=service.handle('models.probe',{connectionId:CLOUD_ID});inflight.push(result);void result.catch(()=>{});return result;}
const models=(modelId:string,contextTokens:number):DiscoveredModel[]=>[{modelId,displayName:modelId,capabilities:{streaming:'supported',contextTokens}}];
const cached=()=>uow.read(tx=>tx.models.listModels(CLOUD_ID));
it.each(['endpoint','configuration'] as const)('refuses delayed old probe results after %s changes without redispatch',async change=>{
 const result=probe();expect(pending).toHaveLength(1);const next=await upsert(change==='endpoint'?{...initial,baseUrl:'https://new.example.invalid/v1',allowedHosts:['new.example.invalid']}:{...initial,pricing:{inputPerMTok:100000,outputPerMTok:500000}});pending[0]!.resolve(models('old-endpoint-model',999999));await expect(result).rejects.toMatchObject({code:'STALE_BASE'});expect(cached()).toEqual([]);expect(uow.read(tx=>tx.models.getConnection(CLOUD_ID))).toEqual(next);expect(pending).toHaveLength(1);expect(inference).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();
});
it('an out-of-order old reply cannot overwrite the fresh cache for a newer configuration',async()=>{
 const old=probe();const current=await upsert({...initial,baseUrl:'https://new.example.invalid/v1',allowedHosts:['new.example.invalid']});const fresh=probe();expect(pending).toHaveLength(2);expect(pending[0]!.connection).toEqual(initial);expect(pending[1]!.connection).toEqual(current);pending[1]!.resolve(models('new-model',2048));const accepted=await fresh as ModelInfo[];expect(accepted[0]?.capabilities.contextTokens).toBe(2048);const before=cached();pending[0]!.resolve(models('old-model',999999));await expect(old).rejects.toMatchObject({code:'STALE_BASE'});expect(cached()).toEqual(before);expect(pending).toHaveLength(2);expect(inference).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();
});
it('accepts unchanged configuration and retains NOT_FOUND when removed during the probe',async()=>{
 const unchanged=probe();await upsert(initial);pending[0]!.resolve(models('current-model',8192));expect((await unchanged as ModelInfo[])[0]?.modelId).toBe('current-model');expect(cached()[0]?.capabilities.contextTokens).toBe(8192);const removed=probe();await service.handle('models.connections.remove',{connectionId:CLOUD_ID});pending[1]!.resolve(models('removed-model',4096));await expect(removed).rejects.toMatchObject({code:'NOT_FOUND'});expect(cached()).toEqual([]);expect(pending).toHaveLength(2);expect(inference).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();
});
