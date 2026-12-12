/** Stage08 bounded text-only orchestration. Model output never carries approval authority. */
import {z} from 'zod';
import {Uuid,UtcTimestamp} from './entities.js';
import {DataPolicy,ModelBinding,ModelRef,Pricing,Usage} from './models.js';
import {WorkflowFile,WorkflowEdit} from './workflow.js';
import {PatchPath} from './patch.js';
import {ErrorCode} from './errors.js';
import {ExecutionPolicy,Mode} from './modes.js';
export const ORCHESTRATOR_PROTOCOL_VERSION=8 as const;
const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const TaskId=z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/);
export const OrchestratorTarget=z.strictObject({model:ModelBinding,modelDigest:Hash,pricing:Pricing.nullable(),resourceKey:z.string().min(1).max(128),contextTokens:z.number().int().positive().nullable(),maxOutputTokens:z.number().int().positive().nullable()}).refine(t=>t.model.fallback===null);
export type OrchestratorTarget=z.infer<typeof OrchestratorTarget>;
export const OrchestratorPolicy=z.strictObject({maxConcurrency:z.number().int().min(1).max(3),maxPerProvider:z.number().int().min(1).max(3),maxPerResource:z.number().int().min(1).max(3),maxCalls:z.number().int().min(1).max(36),maxTokens:z.number().int().min(1).max(2_000_000),maxCostMicroUsd:z.number().int().min(0).max(1_000_000_000),unknownCost:z.enum(['deny','reserve']),unknownCostReserveMicroUsd:z.number().int().min(1).max(1_000_000_000),timeoutMs:z.number().int().min(1000).max(120000),maxAttempts:z.number().int().min(1).max(3),dataPolicy:DataPolicy,providerLimits:z.array(z.strictObject({connectionId:Uuid,maxCalls:z.number().int().min(1).max(36),maxTokens:z.number().int().min(1).max(2_000_000)})).max(36).optional()});
export type OrchestratorPolicy=z.infer<typeof OrchestratorPolicy>;
const taskShape={id:TaskId,role:z.enum(['reader','writer','judge']),dependsOn:z.array(TaskId).max(11),readPaths:z.array(PatchPath).max(8),writePaths:z.array(PatchPath).max(8),instruction:z.string().min(1).max(2048),priority:z.number().int().min(-100).max(100),maxOutputTokens:z.number().int().min(256).max(4096),maxContextBytes:z.number().int().min(1024).max(32768)};
export const OrchestratorTaskInput=z.strictObject({...taskShape,models:z.array(ModelRef).min(1).max(3)});
export type OrchestratorTaskInput=z.infer<typeof OrchestratorTaskInput>;
export const OrchestratorTaskSpec=z.strictObject({...taskShape,models:z.array(OrchestratorTarget).min(1).max(3)});
export type OrchestratorTaskSpec=z.infer<typeof OrchestratorTaskSpec>;
export const OrchestratorPlan=z.strictObject({id:Uuid,sessionId:Uuid,workspaceId:z.string().min(1).max(256),baseCommit:z.string().regex(/^[a-f0-9]{40}$/),baseManifestHash:Hash,mode:z.literal('ORCHESTRATOR'),policyVersion:z.number().int().nonnegative(),executionPolicy:ExecutionPolicy,instruction:z.string().min(1).max(4096),scope:z.array(PatchPath).min(1).max(8),files:z.array(WorkflowFile).min(1).max(8),tasks:z.array(OrchestratorTaskSpec).min(1).max(12),policy:OrchestratorPolicy,createdAt:UtcTimestamp}).refine(p=>new TextEncoder().encode(JSON.stringify(p)).byteLength<=32768);
export type OrchestratorPlan=z.infer<typeof OrchestratorPlan>;
export const OrchestratorModelOutput=z.strictObject({summary:z.string().min(1).max(2048),edits:z.array(WorkflowEdit).max(8),verdict:z.enum(['accept','reject']).nullable()});
export type OrchestratorModelOutput=z.infer<typeof OrchestratorModelOutput>;
export const OrchestratorTaskResult=z.strictObject({id:TaskId,state:z.enum(['pending','running','succeeded','failed','blocked','cancelled']),attempts:z.number().int().min(0).max(3),modelDigest:Hash.nullable(),routingReason:z.string().max(1024),summary:z.string().max(2048),edits:z.array(WorkflowEdit).max(8),verdict:z.enum(['accept','reject']).nullable(),usage:Usage.nullable(),startedAt:UtcTimestamp.nullable(),finishedAt:UtcTimestamp.nullable(),error:z.strictObject({code:ErrorCode,message:z.string().max(1024)}).nullable()});
export type OrchestratorTaskResult=z.infer<typeof OrchestratorTaskResult>;
export const OrchestratorLedger=z.strictObject({reservedTokens:z.number().int().nonnegative(),chargedTokens:z.number().int().nonnegative(),reservedCostMicroUsd:z.number().int().nonnegative(),chargedCostMicroUsd:z.number().int().nonnegative(),calls:z.number().int().min(0).max(36),unknownCalls:z.number().int().min(0).max(36),providers:z.array(z.strictObject({connectionId:Uuid,calls:z.number().int().min(0).max(36),reservedTokens:z.number().int().nonnegative(),chargedTokens:z.number().int().nonnegative()})).max(36).optional()});
export type OrchestratorLedger=z.infer<typeof OrchestratorLedger>;
export const OrchestratorRun=z.strictObject({plan:OrchestratorPlan,planDigest:Hash,patchId:Uuid,state:z.enum(['proposed','approved','running','paused','waiting_approval','review_pending','failed','cancelled','interrupted']),tasks:z.array(OrchestratorTaskResult).max(12),ledger:OrchestratorLedger,edits:z.array(WorkflowEdit).max(8),editsDigest:Hash.nullable(),patchRevisionId:Uuid.nullable(),reviewerReviewId:Uuid.nullable(),error:z.strictObject({code:ErrorCode,message:z.string().max(1024)}).nullable(),startedAt:UtcTimestamp.nullable(),finishedAt:UtcTimestamp.nullable()}).refine(r=>new TextEncoder().encode(JSON.stringify(r)).byteLength<=48*1024);
export type OrchestratorRun=z.infer<typeof OrchestratorRun>;
export const OrchestratorApprovalRequest=z.strictObject({id:Uuid,sessionId:Uuid,workspaceId:z.string().min(1).max(256),runId:Uuid,planDigest:Hash,editsDigest:Hash.nullable(),phase:z.enum(['plan','edits']),mode:Mode,policyVersion:z.number().int().nonnegative(),expiresAt:z.number().int().positive()});
export type OrchestratorApprovalRequest=z.infer<typeof OrchestratorApprovalRequest>;
export const OrchestratorApprovalRecord=z.strictObject({request:OrchestratorApprovalRequest,requestDigest:Hash,approvedAt:UtcTimestamp,consumedAt:UtcTimestamp.nullable()});
export type OrchestratorApprovalRecord=z.infer<typeof OrchestratorApprovalRecord>;
const Session={sessionId:Uuid},Run={...Session,runId:Uuid},Pinned={...Run,planDigest:Hash};
export const OrchestratorRunSummary=z.strictObject({id:Uuid,state:z.string().max(32),planDigest:Hash,createdAt:UtcTimestamp,taskCount:z.number().int().max(12),completedTasks:z.number().int().max(12),patchRevisionId:Uuid.nullable()});
export const OrchestratorRuntimeMethods={
 'orchestrator.models':{params:z.strictObject({...Session,models:z.array(ModelRef).min(1).max(36)}),result:z.array(OrchestratorTarget).max(36)},
 'orchestrator.create':{params:z.strictObject({...Session,instruction:z.string().min(1).max(4096),scope:z.array(PatchPath).min(1).max(8),tasks:z.array(OrchestratorTaskInput).min(1).max(12),policy:OrchestratorPolicy,expectedModelDigests:z.array(Hash).min(1).max(36)}),result:OrchestratorRun},
 'orchestrator.get':{params:z.strictObject(Run),result:OrchestratorRun},
 'orchestrator.list':{params:z.strictObject({...Session,afterId:Uuid.nullable(),limit:z.number().int().min(1).max(16)}),result:z.strictObject({items:z.array(OrchestratorRunSummary).max(16),nextCursor:Uuid.nullable()})},
 'orchestrator.assess':{params:z.strictObject({...Run,phase:z.enum(['plan','edits'])}),result:z.strictObject({request:OrchestratorApprovalRequest,requestDigest:Hash,run:OrchestratorRun})},
 'orchestrator.decide':{params:z.strictObject({...Session,request:OrchestratorApprovalRequest,shownDigest:Hash,decision:z.enum(['approve','deny'])}),result:z.strictObject({accepted:z.boolean(),run:OrchestratorRun})},
 'orchestrator.start':{params:z.strictObject(Pinned),result:OrchestratorRun},
 'orchestrator.pause':{params:z.strictObject(Pinned),result:OrchestratorRun},
 'orchestrator.resume':{params:z.strictObject(Pinned),result:OrchestratorRun},
 'orchestrator.cancel':{params:z.strictObject(Pinned),result:OrchestratorRun},
 'orchestrator.integrate':{params:z.strictObject({...Pinned,editsDigest:Hash}),result:OrchestratorRun},
 'orchestrator.reviewerGate':{params:z.strictObject({...Run,reviewId:Uuid}),result:OrchestratorRun},
} as const;
export type OrchestratorRuntimeMethod=keyof typeof OrchestratorRuntimeMethods;
