/** Real SQLite/session owner with an explicit native-grant test double. */
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {type Session,TASK_CONTEXT_PREFIX} from '@agent-studio/contracts';
import {RuntimeService} from '../src/application/runtime-service.js';
import {CodeService} from '../src/workflow/code-service.js';
import {SqliteUnitOfWork} from '../src/persistence/sqlite.js';
import {fixedClock,seqIds,tempDir,type TempDir} from './helpers.js';
let tmp:TempDir,uow:SqliteUnitOfWork,service:RuntimeService,code:CodeService,session:Session,live:boolean;
const ids=seqIds(991),clock=fixedClock(),grantId=randomUUID();
const review={handle:vi.fn(async(method:string)=>{if(!live)throw Object.assign(Error('Grant revoked'),{code:'APPROVAL_REQUIRED'});if(method==='patch.autonomy.revoke'){live=false;return {revoked:true};}if(method==='patch.autonomy.check')return {active:true};throw Error(method);})};
const note=(version=1)=>({id:randomUUID(),version,body:'Keep the public API stable.',createdAt:new Date().toISOString()});
const request=(method:string,extra:object={})=>code.handle(method,{sessionId:session.id,grantId,...extra});
beforeEach(async()=>{tmp=tempDir();uow=SqliteUnitOfWork.open(tmp.db,{ids,clock});service=new RuntimeService({allowTestModels:true,uow,ids,clock});session=await service.handle('session.create',{workspaceId:'context-fixture',mode:'CODE',policy:'AUTO'}) as Session;live=true;review.handle.mockClear();code=new CodeService({service,review,uow,ids,clock});});
afterEach(async()=>{await code.close();await service.dispose();uow.close();tmp.cleanup();});
it('persists ordered, idempotent notes across a real SQLite close and reopen',async()=>{
 const first=note(),second=note(2);await request('workflow.agent.context.add',{note:first});await request('workflow.agent.context.add',{note:first});await request('workflow.agent.context.add',{note:second});
 expect(uow.read(tx=>[...tx.events.backward(session.id)]).filter(e=>e.payload.kind==='log'&&e.payload.message.startsWith(TASK_CONTEXT_PREFIX))).toHaveLength(2);
 await code.close();await service.dispose();uow.close();uow=SqliteUnitOfWork.open(tmp.db,{ids,clock});service=new RuntimeService({allowTestModels:true,uow,ids,clock});code=new CodeService({service,review,uow,ids,clock});
 expect(await request('workflow.agent.context.list')).toEqual([first,second]);
 const other=await service.handle('session.create',{workspaceId:'other',mode:'CODE',policy:'AUTO'}) as Session;
 expect(service.taskContext(other.id,grantId)).toEqual([]);expect(service.taskContext(session.id,randomUUID())).toEqual([]);
});
it('refuses gaps, changed note identities, extra authority and oversized notes',async()=>{
 const first=note();await expect(request('workflow.agent.context.add',{note:note(2)})).rejects.toMatchObject({code:'CONFLICT'});
 await request('workflow.agent.context.add',{note:first});
 await expect(request('workflow.agent.context.add',{note:{...first,body:'Changed text'}})).rejects.toMatchObject({code:'CONFLICT'});
 await expect(request('workflow.agent.context.add',{note:{...note(2),scope:['other.txt']}})).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 await expect(request('workflow.agent.context.add',{note:{...note(2),body:'x'.repeat(1025)}})).rejects.toMatchObject({code:'INVALID_MESSAGE'});
 expect(await request('workflow.agent.context.list')).toEqual([first]);
});
it('returns newer context instead of closing a run based on an outdated version',async()=>{
 const first=note();await request('workflow.agent.context.add',{note:first});
 expect(await request('workflow.agent.context.finish',{expectedVersion:0})).toEqual({closed:false,contextUpdates:[first]});expect(live).toBe(true);
 expect(await request('workflow.agent.context.finish',{expectedVersion:1})).toEqual({closed:true,contextUpdates:[first]});expect(live).toBe(false);
 await expect(request('workflow.agent.context.add',{note:note(2)})).rejects.toMatchObject({code:'APPROVAL_REQUIRED'});expect(await request('workflow.agent.context.list')).toEqual([first]);
});
it('serializes finalization against context addition without discarding accepted notes',async()=>{
 let release!:()=>void;const wait=new Promise<void>(resolve=>release=resolve),base=review.handle.getMockImplementation()!;
 review.handle.mockImplementationOnce(async(method)=>{expect(method).toBe('patch.autonomy.revoke');await wait;return base(method);});
 const closing=request('workflow.agent.context.finish',{expectedVersion:0});
 await expect(request('workflow.agent.context.add',{note:note()})).rejects.toMatchObject({code:'CONFLICT'});release();expect(await closing).toEqual({closed:true,contextUpdates:[]});expect(live).toBe(false);
});
it('enforces the finite note cap and preserves all eight versions',async()=>{
 for(let version=1;version<=8;version++)await request('workflow.agent.context.add',{note:note(version)});
 await expect(request('workflow.agent.context.add',{note:note(9)})).rejects.toMatchObject({code:'INVALID_MESSAGE'});expect(await request('workflow.agent.context.list')).toHaveLength(8);
});

it('refuses credential-bearing context before storing any note',async()=>{
 const secret='context-private-fixture-value';await service.handle('models.credentials.provide',{connectionId:service.workflowModel(session.id).model.connectionId,secret});
 await expect(request('workflow.agent.context.add',{note:{...note(),body:'Use '+secret}})).rejects.toMatchObject({code:'POLICY_DENIED'});
 await expect(request('workflow.agent.context.add',{note:{...note(),body:'Bearer context-private-token'}})).rejects.toMatchObject({code:'POLICY_DENIED'});expect(await request('workflow.agent.context.list')).toEqual([]);
});

it('reports uncertainty rather than a retryable conflict when policy changes after native closure',async()=>{
 const base=review.handle.getMockImplementation()!;
 review.handle.mockImplementationOnce(async(method)=>{const result=await base(method);await service.handle('session.setMode',{sessionId:session.id,mode:'PLAN',expectedPolicyVersion:session.policyVersion});return result;});
 await expect(request('workflow.agent.context.finish',{expectedVersion:0})).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});expect(live).toBe(false);
});
