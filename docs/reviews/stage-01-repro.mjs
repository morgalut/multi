/* global Buffer, console, process, setImmediate */
// Review evidence only: logs observed behaviors; not a passing conformance suite.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { acquireWorkspaceLock } from '../../apps/vscode-extension/src/storage.ts';
import { RuntimeService, SqliteUnitOfWork, FakeModel, randomIds, systemClock, createWorker } from '../../packages/runtime/src/index.ts';
import { encodeFrame, FrameDecoder } from '../../packages/contracts/src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'agent-studio-review-'));
const uow = SqliteUnitOfWork.open(join(dir, 'review.db'), {clock:systemClock, ids:randomIds});
const service = new RuntimeService({uow, clock:systemClock, ids:randomIds, model:new FakeModel({chunkSize:20000})});
const session = await service.handle('session.create', {workspaceId:'review', mode:'PLAN', policy:'MANUAL'});
const text = '\u0000'.repeat(9600);
const request = {type:'request', id:1, method:'chat.send', params:{sessionId:session.id,text}};
const run = await service.handle(request.method,request.params);
await service.settled(run.runId);
const raw = uow.read(tx=>tx.events.replay(session.id,1,1000));
const replay = await service.handle('events.replay',{sessionId:session.id,afterSeq:1,limit:1000});
console.log(JSON.stringify({case:'replay_starvation', requestFrameBody:encodeFrame(request).length-4, nextEventBytes:Buffer.byteLength(JSON.stringify(raw[0])), storedEventsAfterSeq1:raw.length, replayPageLength:replay.length}));

const input=new PassThrough(), output=new PassThrough(), decoder=new FrameDecoder();
const messages=[];
output.on('data', chunk=>messages.push(...decoder.push(chunk)));
const worker=createWorker({input,output,service});
input.write(encodeFrame({type:'hello', protocol:'agentstudio.rpc',versions:[1],peer:{name:'review',build:'test'}}));
const duplicate={type:'request',id:77,method:'session.create',params:{workspaceId:'duplicate',mode:'PLAN',policy:'MANUAL'}};
input.write(encodeFrame(duplicate));
await new Promise(r=>setImmediate(r));
input.write(encodeFrame(duplicate));
await new Promise(r=>setImmediate(r));
console.log(JSON.stringify({case:'duplicate_mutation',responses:messages.filter(m=>m.type==='response'&&m.id===77).map(m=>m.result?.id??m.error),sessionCount:service.listSessions('duplicate').length}));

// The byte budget is reached before the SQL 1000-row limit.
for(let n=0;n<400;n++) await service.handle('session.create',{workspaceId:'many',mode:'PLAN',policy:'MANUAL'});
const all=uow.read(tx=>tx.sessions.listByWorkspace('many',1000));
const listed=service.listSessions('many');
console.log(JSON.stringify({case:'resume_latest',created:all.length,returned:listed.length,containsNewest:listed.some(s=>s.id===all.at(-1)?.id)}));

// Deterministic scheduling of two stale-lock reapers. B acquires after A inspected stale
// ownership and before A unlinks. A must not unlink B's replacement live lock.
const lockDb=join(dir,'locking.db'), lockPath=lockDb+'.lock';
fs.writeFileSync(lockPath,JSON.stringify({pid:2147483647}));
const unlink=fs.unlinkSync;
let other;
let injected=false;
fs.unlinkSync=((path)=>{
  if(path===lockPath&&!injected){
    injected=true;
    unlink(path);
    other=acquireWorkspaceLock(lockDb,process.pid);
  }
  unlink(path);
});
syncBuiltinESMExports();
const first=acquireWorkspaceLock(lockDb,process.pid+1000000);
fs.unlinkSync=unlink;
syncBuiltinESMExports();
console.log(JSON.stringify({case:'stale_lock_race',bothAcquired:!!first&&!!other,ownerOnDisk:JSON.parse(fs.readFileSync(lockPath,'utf8')).pid,displacedLiveOwner:process.pid}));
worker.close(0);
await service.dispose();
uow.close();
