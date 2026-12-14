import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import type {Session} from '@agent-studio/contracts';
import {RuntimeService} from '../src/application/runtime-service.js';
import {CodeService} from '../src/workflow/code-service.js';
import {SqliteUnitOfWork} from '../src/persistence/sqlite.js';
import {DomainError} from '../src/domain/errors.js';
import {fixedClock,seqIds,tempDir,type TempDir} from './helpers.js';
let tmp:TempDir,uow:SqliteUnitOfWork,service:RuntimeService,code:CodeService,session:Session;
const review={handle:vi.fn(async()=>{throw Error('Discovery must not access native files or patches');})};
beforeEach(async()=>{tmp=tempDir();const ids=seqIds(97),clock=fixedClock();uow=SqliteUnitOfWork.open(tmp.db,{ids,clock});service=new RuntimeService({allowTestModels:true,uow,ids,clock});session=await service.handle('session.create',{workspaceId:'project-scope',mode:'CODE',policy:'MANUAL'}) as Session;code=new CodeService({service,review,uow,ids,clock});review.handle.mockClear();});
afterEach(async()=>{await code.close();await service.dispose();uow.close();tmp.cleanup();vi.restoreAllMocks();});
const params=()=>({sessionId:session.id,expectedModelDigest:service.workflowModel(session.id).modelDigest,instruction:'Fix the greeting',candidates:['README.md','src/main.ts'],activePath:'src/main.ts'});
const locate=()=>code.handle('workflow.edit.locate',params());
it('uses the existing model gateway for bounded names-only discovery, records usage and writes no patch/task',async()=>{
 const infer=vi.spyOn(service,'workflowInfer');expect(await locate()).toEqual({paths:['src/main.ts']});
 expect(infer).toHaveBeenCalledTimes(1);expect(infer.mock.calls[0]![0]).toMatchObject({projectScope:true,maxOutputTokens:2048,maxContextBytes:32768,packet:{candidates:['README.md','src/main.ts'],activePath:'src/main.ts'}});
 expect(review.handle).not.toHaveBeenCalled();expect(uow.read(tx=>tx.workflow.tasks(session.id))).toEqual([]);
 const events=uow.read(tx=>tx.events.replay(session.id,0,100));expect(events.some(e=>e.payload.kind==='workflow.model_result'&&e.payload.phase==='plan')).toBe(true);expect(events.some(e=>e.payload.kind==='workflow.decision')).toBe(false);
});
it.each(['PLAN','REVIEWER'] as const)('refuses %s discovery before inference',async mode=>{
 await service.handle('session.setMode',{sessionId:session.id,mode,expectedPolicyVersion:session.policyVersion});const infer=vi.spyOn(service,'workflowInfer');await expect(locate()).rejects.toMatchObject({code:'POLICY_DENIED'});expect(infer).not.toHaveBeenCalled();expect(review.handle).not.toHaveBeenCalled();
});
it.each(['not JSON',JSON.stringify({paths:['../private.ts']}),JSON.stringify({paths:[]}),JSON.stringify({paths:['a.ts','a.ts']})])('refuses malformed model scope without native reads: %s',async text=>{
 vi.spyOn(service,'workflowInfer').mockResolvedValue({text,usage:{inputTokens:1,outputTokens:1,costMicroUsd:0,billing:'local'}});await expect(locate()).rejects.toThrow();expect(review.handle).not.toHaveBeenCalled();
});
it('rejects stale model and mode changes instead of authorizing discovered paths',async()=>{
 await expect(code.handle('workflow.edit.locate',{...params(),expectedModelDigest:'0'.repeat(64)})).rejects.toMatchObject({code:'STALE_BASE'});
 vi.spyOn(service,'workflowInfer').mockImplementation(async()=>{await service.handle('session.setMode',{sessionId:session.id,mode:'PLAN',expectedPolicyVersion:session.policyVersion});return {text:JSON.stringify({paths:['main.ts']}),usage:{inputTokens:1,outputTokens:1,costMicroUsd:0,billing:'local'}};});
 await expect(locate()).rejects.toMatchObject({code:'CONFLICT'});expect(review.handle).not.toHaveBeenCalled();
});
it('records durable intent before dispatch and allocates no timer if recording fails',async()=>{
 vi.useFakeTimers();try{vi.spyOn(service,'recordEvent').mockImplementation(()=>{throw new DomainError('PERSISTENCE_UNAVAILABLE','fixture intent unavailable');});const infer=vi.spyOn(service,'workflowInfer');await expect(locate()).rejects.toMatchObject({code:'PERSISTENCE_UNAVAILABLE'});expect(infer).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);}finally{vi.useRealTimers();}
});
it('aborts at its deadline and removes the observer timer',async()=>{
 vi.useFakeTimers();try{vi.spyOn(service,'workflowInfer').mockImplementation((_input,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DomainError('CANCELLED','fixture deadline')),{once:true})));const pending=locate();const outcome=expect(pending).rejects.toMatchObject({code:'CANCELLED'});await vi.advanceTimersByTimeAsync(30000);await outcome;expect(vi.getTimerCount()).toBe(0);}finally{vi.useRealTimers();}
});
