/** Bounded metadata-only estimates. No inference, network, authorization or provider ranking. */
import {computeCostMicroUsd,type ModelConnection,type ModelRef,type ModelInfo} from '@agent-studio/contracts';
export interface TaskEstimateSpec{readonly id:string;readonly models:readonly ModelRef[];readonly maxContextBytes:number;readonly maxOutputTokens:number}
const dollars=(micro:number)=>`$${(micro/1_000_000).toFixed(6)}`;
export function estimateTask(specs:readonly TaskEstimateSpec[],connections:readonly ModelConnection[],models:readonly ModelInfo[],maxCalls:number,strictContext=false):{text:string;limited:boolean;costMicroUsd:number|null}{
 let largest=0,unknown=false,limited=false;const rows:string[]=[];
 for(const task of specs)for(const model of task.models){
  const c=connections.find(c=>c.id===model.connectionId),info=models.find(m=>m.connectionId===model.connectionId&&m.modelId===model.modelId);
  const cost=c?.billing==='local'&&c.dataPolicy==='local_only'?0:computeCostMicroUsd(c?.pricing??null,task.maxContextBytes,task.maxOutputTokens);
  if(cost===null)unknown=true;else largest=Math.max(largest,cost);
  // Byte allowance is deliberately conservative, as in the existing scheduler. Unknown capabilities are not invented.
  const insufficient=!!info&&(info.capabilities.maxOutputTokens!==null&&task.maxOutputTokens>info.capabilities.maxOutputTokens||strictContext&&info.capabilities.contextTokens!==null&&task.maxContextBytes+task.maxOutputTokens>info.capabilities.contextTokens);
  limited ||= insufficient;
  rows.push(`${task.id}: ${c?.kind??'unresolved'}/${model.modelId}; input allowance ${task.maxContextBytes}, output ${task.maxOutputTokens}; context ${info?.capabilities.contextTokens??'unknown'}, output limit ${info?.capabilities.maxOutputTokens??'unknown'}; ${insufficient?'EXCEEDS advertised limit; ':''}${cost===null?'cost unknown (configure API prices)':cost===0&&c?.billing==='local'?'$0 API charges (local compute uses your hardware)':dollars(cost)+' per bounded call at configured prices'}.`);
 }
 const total=unknown?null:largest*maxCalls;
 return {limited,costMicroUsd:total,text:[...rows,`At most ${maxCalls} model calls; conservative budget estimate: ${total===null?'unknown':dollars(total)}. Input allowance counts one token per context byte; this is a reservation estimate, not an exact tokenization or provider invoice. Includes no hosting/electricity, taxes or third-party tools. Splitting work does not increase a model’s individual limits.`, 'A two-model workflow can use OpenAI, Gemini, Claude or local models explicitly selected per stage. Cloud egress and exact execution approvals remain required.'].join('\n')};
}
