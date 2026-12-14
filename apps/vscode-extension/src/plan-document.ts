/** App-owned immutable Markdown projection. No project writes or inference occur here. */
import {sessionPlanDocument,PLAN_DOCUMENT_MARKER,type Event,type SessionPlanDocument} from '@agent-studio/contracts';
import type {RuntimeRequester} from './rpc-client.js';
import {performance} from 'node:perf_hooks';
export async function readSessionPlan(rpc:RuntimeRequester,sessionId:string):Promise<SessionPlanDocument|null>{
 let pending:Event[]=[],pendingId:string|null=null,retained=0,afterSeq=0,bytes=0,count=0;const start=performance.now();
 for(let page=0;page<1000;page++){
  if(performance.now()-start>30000)throw Error('Saved plan read deadline exceeded.');
  const batch=await rpc.request('events.replay',{sessionId,afterSeq,limit:1000});
  if(!batch.length)return null;
  for(const e of batch){
   if(e.sessionId!==sessionId||e.seq<=afterSeq)throw Error('Saved plan replay did not advance in this session.');
   afterSeq=e.seq;const size=Buffer.byteLength(JSON.stringify(e));bytes+=size;
   if(++count>100000||bytes>64*1024*1024)throw Error('Saved plan read budget exceeded.');
   const p=e.payload;
   if(p.kind==='log'&&p.message.startsWith(PLAN_DOCUMENT_MARKER)){pendingId=p.message.slice(PLAN_DOCUMENT_MARKER.length);pending=[e];retained=size;}
   else if(pendingId&&'runId' in p&&p.runId===pendingId){
    retained+=size;if(retained>8*1024*1024)throw Error('Saved plan projection memory budget exceeded.');
    pending.push(e);
    if(p.kind==='model.stream_finished'){
     const doc=sessionPlanDocument(pending.reverse(),sessionId);if(doc)return doc;
     pending=[];pendingId=null;retained=0;
    }else if(p.kind==='model.stream_cancelled'||p.kind==='model.stream_failed'){pending=[];pendingId=null;retained=0;}
   }
  }
 }
 throw Error('Saved plan replay page limit exceeded.');
}
