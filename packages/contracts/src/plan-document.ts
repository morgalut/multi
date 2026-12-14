/** A bounded read-only projection of the first complete PLAN answer in one session.
 * The existing immutable event log is the sole source of truth; later questions never replace it.
 * No new wire schema, approval, database writer or source-file authority is introduced.
 */
import type { Event } from './events.js';
export const PLAN_DOCUMENT_MARKER='agentstudio.plan-document.v1:';
export const PLAN_DOCUMENT_MAX_BYTES = 16 * 1024;
export interface SessionPlanDocument { readonly sessionId: string; readonly runId: string; readonly markdown: string }
export function sessionPlanDocument(backward: Iterable<Event>, sessionId: string, limits = {events:100_000,bytes:64*1024*1024}): SessionPlanDocument | null {
 const encoder=new TextEncoder();let scanned=0,bytes=0;
 const pending=new Map<string,{chunks:string[];bytes:number;plan:boolean;complete:boolean}>();
 let candidate:{document:SessionPlanDocument;oversized:boolean}|null=null;
 for(const event of backward){
  bytes+=encoder.encode(JSON.stringify(event)).byteLength;
  if(++scanned>Math.min(limits.events,100_000)||bytes>Math.min(limits.bytes,64*1024*1024))throw Error('Saved plan history read budget exceeded; nothing was sent.');
  if(event.sessionId!==sessionId)throw Error('Saved plan history belongs to another session.');
  const p=event.payload;
  if(p.kind==='log'&&candidate&&p.message===PLAN_DOCUMENT_MARKER+candidate.document.runId){
   if(candidate.oversized)throw Error('The saved plan exceeds 16 KiB. Start a new session with a shorter plan; nothing was sent.');
   return candidate.document;
  }else if(p.kind==='model.stream_finished'){
   if(pending.size>=4)throw Error('Saved plan history contains incomplete run records.');
   pending.set(p.runId,{chunks:[],bytes:0,plan:false,complete:false});
  }else if(p.kind==='model.finish_reason'){
   const turn=pending.get(p.runId);if(turn)turn.complete=p.reason==='stop';
  }else if(p.kind==='model.text_delta'){
   const turn=pending.get(p.runId);if(turn){turn.bytes+=encoder.encode(p.text).byteLength;if(turn.bytes<=PLAN_DOCUMENT_MAX_BYTES)turn.chunks.push(p.text);}
  }else if(p.kind==='model.stream_started'){
   const turn=pending.get(p.runId);if(turn)turn.plan=p.mode==='PLAN';
  }else if(p.kind==='chat.user_message'){
   const turn=pending.get(p.runId);pending.delete(p.runId);
   if(turn?.plan&&turn.complete&&turn.bytes)candidate={oversized:turn.bytes>PLAN_DOCUMENT_MAX_BYTES,document:{sessionId,runId:p.runId,markdown:turn.chunks.reverse().join('')}};
  }
 }
 return null;
}
