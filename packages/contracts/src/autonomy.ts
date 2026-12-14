/** v16 additive scoped test delegation and user-authored scratch correction. Old maps stay frozen. */
import {z} from 'zod';
import type {Event} from './events.js';
import {Uuid,UtcTimestamp} from './entities.js';
import {Mode} from './modes.js';
import {PatchPath} from './patch.js';
import {ActionRequestV2,ApprovalReceiptV2} from './safety.js';
import {OrchestratorTaskInput} from './orchestrator.js';
import {DirectEditRuntimeMethods,DirectEditRecord} from './direct-edit.js';
export const AUTONOMY_PROTOCOL_VERSION=16 as const;
const Hash=z.string().regex(/^[a-f0-9]{64}$/);
export const AgentArgv=ActionRequestV2.shape.argv.refine(argv=>argv[0]!.startsWith('/')&&!argv.some(v=>v.startsWith('--command')||(v.startsWith('-')&&!v.startsWith('--')&&v.slice(1).includes('c'))),'Use an absolute executable and argv; command strings are unavailable');
export const AutonomyGrant=z.strictObject({id:Uuid,sessionId:Uuid,workspaceId:z.string().min(1).max(256),mode:Mode,policyVersion:z.number().int().nonnegative(),snapshotDigest:Hash,brokerNonce:Hash,modelId:Hash,scope:z.array(PatchPath).min(1).max(8),argv:AgentArgv,maxAttempts:z.number().int().min(1).max(3),maxOutputTokens:z.number().int().min(256).max(4096),maxContextBytes:z.number().int().min(1024).max(32768),expiresAt:z.number().int().positive()}).refine(g=>new Set(g.scope).size===g.scope.length&&new TextEncoder().encode(JSON.stringify(g)).byteLength<=16*1024);
export type AutonomyGrant=z.infer<typeof AutonomyGrant>;
export const AutonomyNativeMethods={
 'patch.autonomy.challenge':{params:z.strictObject({}),result:z.strictObject({brokerNonce:Hash})},
 'patch.autonomy.decide':{params:z.strictObject({grant:AutonomyGrant,shownDigest:Hash,decision:z.enum(['approve','deny'])}),result:z.strictObject({accepted:z.boolean()})},
 'patch.autonomy.check':{params:z.strictObject({grantId:Uuid}),result:z.strictObject({active:z.literal(true)})},
 'patch.autonomy.reserve':{params:z.strictObject({grantId:Uuid,scope:AutonomyGrant.shape.scope,modelId:Hash,maxOutputTokens:AutonomyGrant.shape.maxOutputTokens,maxContextBytes:AutonomyGrant.shape.maxContextBytes}),result:z.strictObject({reserved:z.literal(true),expiresAt:z.number().int().positive()})},
 'patch.autonomy.revoke':{params:z.strictObject({grantId:Uuid}),result:z.strictObject({revoked:z.literal(true)})},
 'patch.autonomy.authorize':{params:z.strictObject({grantId:Uuid,revisionId:Uuid,request:ActionRequestV2}),result:z.strictObject({receipt:ApprovalReceiptV2})},
} as const;
const Session={sessionId:Uuid};
export const AutonomyPatchRuntimeMethods={
 'patch.autonomy.challenge':{params:z.strictObject(Session),result:AutonomyNativeMethods['patch.autonomy.challenge'].result},
 'patch.autonomy.decide':{params:AutonomyNativeMethods['patch.autonomy.decide'].params.extend(Session),result:AutonomyNativeMethods['patch.autonomy.decide'].result},
 'patch.autonomy.check':{params:AutonomyNativeMethods['patch.autonomy.check'].params.extend(Session),result:AutonomyNativeMethods['patch.autonomy.check'].result},
 'patch.autonomy.reserve':{params:AutonomyNativeMethods['patch.autonomy.reserve'].params.extend(Session),result:AutonomyNativeMethods['patch.autonomy.reserve'].result},
 'patch.autonomy.revoke':{params:AutonomyNativeMethods['patch.autonomy.revoke'].params.extend(Session),result:AutonomyNativeMethods['patch.autonomy.revoke'].result},
 'patch.autonomy.authorize':{params:AutonomyNativeMethods['patch.autonomy.authorize'].params.extend(Session),result:z.strictObject({accepted:z.literal(true)})},
} as const;
export const AgentContextUpdate=z.strictObject({id:Uuid,version:z.number().int().min(1).max(8),body:z.string().min(1).max(1024),createdAt:UtcTimestamp});
export type AgentContextUpdate=z.infer<typeof AgentContextUpdate>;
export const AgentContextUpdates=z.array(AgentContextUpdate).max(8).refine(notes=>notes.every((n,i)=>n.version===i+1)&&new Set(notes.map(n=>n.id)).size===notes.length);
export const TASK_CONTEXT_PREFIX='agentstudio.task-context.v1:';
export function readTaskContext(events:Iterable<Event>,sessionId:string,runId:string):AgentContextUpdate[]{
 const result:AgentContextUpdate[]=[];let count=0,bytes=0;
 for(const event of events){
  if(event.sessionId!==sessionId)throw Error('Task context crossed its session boundary.');
  if(++count>100000||(bytes+=new TextEncoder().encode(JSON.stringify(event)).byteLength)>64*1024*1024)throw Error('Task context replay exceeded its read budget. Open a new session; no context was silently omitted.');
  if(event.payload.kind!=='log'||!event.payload.message.startsWith(TASK_CONTEXT_PREFIX))continue;
  const value=JSON.parse(event.payload.message.slice(TASK_CONTEXT_PREFIX.length)) as {runId?:unknown;note?:unknown};if(value.runId!==runId)continue;
  const note=AgentContextUpdate.parse(value.note);result.push(note);if(note.version===1)break;if(result.length>8)throw Error('Task context history exceeded its version limit.');
 }
 return AgentContextUpdates.parse(result.reverse());
}
export const AutonomyEditRuntimeMethods={
 'workflow.agent.context.list':{params:z.strictObject({...Session,grantId:Uuid}),result:AgentContextUpdates},
 'workflow.agent.context.add':{params:z.strictObject({...Session,grantId:Uuid,note:AgentContextUpdate}),result:AgentContextUpdate},
 'workflow.agent.context.finish':{params:z.strictObject({...Session,grantId:Uuid,expectedVersion:z.number().int().min(0).max(8)}),result:z.strictObject({closed:z.boolean(),contextUpdates:AgentContextUpdates})},
 'workflow.agent.edit':{params:DirectEditRuntimeMethods['workflow.edit.request'].params.extend({grantId:Uuid,parentRevisionId:Uuid.nullable()}),result:DirectEditRecord.extend({contextVersion:z.number().int().min(0).max(8)})},
} as const;
export const AgentTemplate=z.strictObject({version:z.literal(1),id:z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),name:z.string().min(1).max(80),role:z.enum(['reader','writer','judge']),prompt:z.string().min(1).max(4096),skill:z.string().max(8192),tools:z.array(z.enum(['project_context','propose_edits','verify','review'])).max(4),processes:z.array(z.strictObject({name:z.string().min(1).max(80),argv:AgentArgv})).max(4)}).refine(t=>new Set(t.tools).size===t.tools.length&&new Set(t.processes.map(p=>p.name)).size===t.processes.length&&new TextEncoder().encode(JSON.stringify(t)).byteLength<=16*1024);
export type AgentTemplate=z.infer<typeof AgentTemplate>;

export const AgentAllocation=z.strictObject({summary:z.string().min(1).max(1024),agents:z.array(OrchestratorTaskInput.omit({models:true,priority:true,maxOutputTokens:true,maxContextBytes:true})).min(2).max(12)}).refine(value=>new TextEncoder().encode(JSON.stringify(value)).byteLength<=16*1024);
export type AgentAllocation=z.infer<typeof AgentAllocation>;
/** Portable sampler hint; runtime topology/path/role validation remains authoritative. */
export const AgentAllocationSamplingSchema={type:'object',properties:{summary:{type:'string'},agents:{type:'array',minItems:2,maxItems:12,items:{type:'object',properties:{id:{type:'string'},role:{type:'string',enum:['reader','writer','judge']},dependsOn:{type:'array',items:{type:'string'}},readPaths:{type:'array',items:{type:'string'}},writePaths:{type:'array',items:{type:'string'}},instruction:{type:'string'}},required:['id','role','dependsOn','readPaths','writePaths','instruction'],additionalProperties:false}}},required:['summary','agents'],additionalProperties:false};
export const AgentOrchestratorRuntimeMethods={
 'orchestrator.suggest':{params:z.strictObject({...Session,expectedModelDigest:Hash,instruction:z.string().min(1).max(4096),scope:z.array(PatchPath).min(1).max(8),maxAgents:z.number().int().min(2).max(12)}),result:AgentAllocation},
} as const;
export const AutonomyRuntimeMethods={...AutonomyPatchRuntimeMethods,...AutonomyEditRuntimeMethods,...AgentOrchestratorRuntimeMethods} as const;
