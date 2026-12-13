import { it, expect } from 'vitest';
import { RuntimeService } from '../src/application/runtime-service.js';
import { SqliteUnitOfWork } from '../src/persistence/sqlite.js';
import { tempDir, fixedClock, seqIds } from './helpers.js';
import type { Session } from '@agent-studio/contracts';
it('shutdown cancels chat immediately even while model-asset cleanup is pending',async()=>{
 const tmp=tempDir(),ids=seqIds(902),clock=fixedClock(),uow=SqliteUnitOfWork.open(tmp.db,{ids,clock}),service=new RuntimeService({allowTestModels:true,uow,ids,clock});
 const session=await service.handle('session.create',{workspaceId:'shutdown',mode:'PLAN',policy:'MANUAL'}) as Session;
 const run=await service.handle('chat.send',{sessionId:session.id,text:'active fixture'}) as {runId:string};
 const internals=service as unknown as {runs:Map<string,{controller:AbortController}>;modelAssets:{close:()=>Promise<void>}};
 const controller=internals.runs.get(run.runId)!.controller;let release!:()=>void;internals.modelAssets.close=()=>new Promise<void>(r=>{release=r;});
 const closing=service.dispose(),aborted=controller.signal.aborted;release();await closing;uow.close();tmp.cleanup();expect(aborted).toBe(true);
});
it('production has no implicit fake chat, fake selections or fake inference fallback', async () => {
    const tmp = tempDir(), ids = seqIds(901), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock });
    const service = new RuntimeService({ uow, ids, clock });
    try {
        const session = await service.handle('session.create', { workspaceId: 'prod', mode: 'PLAN', policy: 'MANUAL' }) as Session;
        expect(await service.handle('models.connections.list', {})).toEqual([]);
        expect(await service.handle('models.list', {})).toEqual([]);
        const before = await service.handle('events.replay', { sessionId: session.id, afterSeq: 0, limit: 100 });
        await expect(service.handle('chat.send', { sessionId: session.id, text: 'must not echo' })).rejects.toMatchObject({ code: 'CAPABILITY_UNSUPPORTED' });
        await expect(service.handle('session.setModel', { sessionId: session.id, model: { connectionId: 'fa4e0000-0000-4000-8000-000000000001', modelId: 'fake-echo-v1' }, fallback: null })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
        expect(await service.handle('events.replay', { sessionId: session.id, afterSeq: 0, limit: 100 })).toEqual(before);
    }
    finally {
        await service.dispose();
        uow.close();
        tmp.cleanup();
    }
});
