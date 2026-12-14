import {expect,it} from 'vitest';
import {sessionPlanDocument,PLAN_DOCUMENT_MARKER,type Event} from '../src/index.js';
const sid='11111111-1111-4111-8111-111111111111';
function turn(runId:string,mode='PLAN',text='Build Pong',finish='stop',terminal='model.stream_finished'):Event[]{return [
 {kind:'log',level:'info',message:PLAN_DOCUMENT_MARKER+runId},{kind:'chat.user_message',runId,text:'plan it'}, {kind:'model.stream_started',runId,mode,policyVersion:0}, {kind:'model.text_delta',runId,text}, {kind:'model.finish_reason',runId,reason:finish},{kind:terminal,runId}
].map((payload,seq)=>({sessionId:sid,seq,payload}) as Event);}
it('pins the first complete PLAN answer across questions and CODE transitions',()=>{
 const events=[...turn('plan'),...turn('question','PLAN','It takes 3 steps').slice(1),...turn('code','CODE','code')];
 expect(sessionPlanDocument(events.reverse(),sid)).toEqual({sessionId:sid,runId:'plan',markdown:'Build Pong'});
});
it('does not save cancelled, failed or truncated answers',()=>{
 expect(sessionPlanDocument([...turn('a','PLAN','partial','length'),...turn('b','PLAN','partial','stop','model.stream_failed')].reverse(),sid)).toBeNull();
});
it('refuses oversized plans, cross-session data and exhausted scans',()=>{
 expect(()=>sessionPlanDocument(turn('a','PLAN','é'.repeat(8193)).reverse(),sid)).toThrow(/16 KiB/);
 expect(()=>sessionPlanDocument(turn('a').reverse(),'other')).toThrow(/another session/);
 expect(()=>sessionPlanDocument(turn('a').reverse(),sid,{events:2,bytes:100000})).toThrow(/budget/);
});
it('reconstructs chunk order and remains isolated per session',()=>{
 const events=turn('a');events.splice(4,0,{sessionId:sid,payload:{kind:'model.text_delta',runId:'a',text:'\nTest it'}} as Event);
 expect(sessionPlanDocument(events.reverse(),sid)?.markdown).toBe('Build Pong\nTest it');
 expect(sessionPlanDocument([],sid)).toBeNull();
});

it('does not reinterpret old unmarked conversations as plan documents',()=>{expect(sessionPlanDocument(turn('a').slice(1).reverse(),sid)).toBeNull();});
