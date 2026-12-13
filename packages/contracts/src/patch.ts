import { z } from "zod";
import { Uuid } from "./entities.js";
import { Mode } from "./modes.js";
import { ActionRequestV2 } from "./safety.js";
import { SafetyRunState, SafetyPrepared, SafetyRuntimeMethods } from "./safety-wire.js";
import { McpApprovalReceipt } from "./mcp.js";
export const PATCH_PROTOCOL_VERSION = 5 as const;
const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const Text=z.string().refine(s=>!s.includes("\0")&&!/[\uD800-\uDFFF]/u.test(s)&&new TextEncoder().encode(s).byteLength<=16384);
export const PatchPath=z.string().min(1).max(512).regex(/^[\x20-\x7e]+$/).refine(p=>!p.split('/').some(s=>!s||s==='.'||s==='..'||s.toLowerCase()==='.git'||s.endsWith('.')||s.endsWith(' '))&&!/[\\:*?<>|"]/.test(p));
export const PatchFile=z.strictObject({path:PatchPath,beforeHash:Hash.nullable(),afterHash:Hash.nullable(),beforeExecutable:z.boolean().nullable(),afterExecutable:z.boolean().nullable(),beforeMode:z.number().int().min(0).max(511).nullable(),afterMode:z.number().int().min(0).max(511).nullable()});
export const PatchRevision=z.strictObject({id:Uuid,patchId:Uuid,sessionId:Uuid,revision:z.number().int().min(1).max(128),workspaceId:z.string().min(1).max(256),baseCommit:z.string().regex(/^[a-f0-9]{40}$/),baseManifestHash:Hash,files:z.array(PatchFile).min(1).max(64),scope:z.array(PatchPath).min(1).max(64),requiredTests:z.array(Uuid).max(32)}).refine(r=>new Set(r.requiredTests).size===r.requiredTests.length&&new Set(r.scope).size===r.scope.length&&new Set(r.files.map(f=>f.path)).size===r.files.length&&r.files.every(f=>r.scope.includes(f.path)),"patch scope and test identifiers must be complete and unique");
export type PatchRevision=z.infer<typeof PatchRevision>;
export const PatchState=z.enum(["review_pending","changes_requested","rejected","superseded","applied","rolled_back","recovery_required"]);
export const PatchTestResult=z.strictObject({actionId:Uuid,state:z.enum(["pending","passed","failed"]),exitCode:z.number().int().nullable(),requestDigest:Hash.nullable()}).refine(t=>t.state!=="passed"||(t.exitCode===0&&t.requestDigest!==null),"passing verification requires successful native command evidence");
export const PatchView=z.strictObject({revision:PatchRevision,patchDigest:Hash,state:PatchState,tests:z.array(PatchTestResult).max(32)}).refine(v=>v.tests.length===v.revision.requiredTests.length&&new Set(v.tests.map(t=>t.actionId)).size===v.tests.length&&v.tests.every(t=>v.revision.requiredTests.includes(t.actionId)),"verification results must match the revision's required tests exactly");
export type PatchView=z.infer<typeof PatchView>;
export const PatchSummary=z.strictObject({id:Uuid,patchId:Uuid,sessionId:Uuid,revision:z.number().int().positive(),patchDigest:Hash,state:PatchState});
export const PatchStatus=z.strictObject({state:z.enum(["idle","recovery_required"]),transactionId:Uuid.nullable(),revisionId:Uuid.nullable(),observedStateDigest:Hash});
export type PatchStatus=z.infer<typeof PatchStatus>;
export const PatchActionRequest=z.strictObject({id:Uuid,sessionId:Uuid,workspaceId:z.string().min(1).max(256),taskId:Uuid,agentId:z.string().min(1).max(128),modelId:z.string().min(1).max(256),mode:Mode,policyVersion:z.number().int().nonnegative(),revisionId:Uuid,patchDigest:Hash,baseManifestHash:Hash,reviewDigest:Hash,editorDigest:Hash,kind:z.enum(["apply","rollback","finalize"]),transactionId:Uuid.nullable(),observedStateDigest:Hash,expiresAt:z.number().int().positive()});
export type PatchActionRequest=z.infer<typeof PatchActionRequest>;
const Ack=z.strictObject({edited:z.literal(true)});
export const PatchNativeMethods={
 "patch.workspace":{params:z.strictObject({}),result:SafetyPrepared.nullable()},
 "patch.base.content":{params:z.strictObject({path:PatchPath}),result:z.strictObject({text:Text})},
 "patch.test.assess":{params:z.strictObject({revisionId:Uuid,request:ActionRequestV2}),result:z.strictObject({requestDigest:Hash})},
 "patch.test.decide":{params:z.strictObject({revisionId:Uuid,request:ActionRequestV2,shownDigest:Hash,decision:z.enum(["approve","deny"])}),result:z.strictObject({receipt:McpApprovalReceipt.nullable()})},
 "patch.test.start":{params:z.strictObject({revisionId:Uuid,request:ActionRequestV2,token:Hash}),result:SafetyRuntimeMethods["safety.start"].result},
 "patch.test.poll":{params:z.strictObject({}),result:SafetyRunState},
 "patch.test.cancel":{params:z.strictObject({}),result:SafetyRuntimeMethods["safety.cancel"].result},
 "patch.test.attach":{params:z.strictObject({revisionId:Uuid,actionId:Uuid}),result:z.array(PatchTestResult).max(32)},
 "patch.status":{params:z.strictObject({}),result:PatchStatus},
 "patch.revisions":{params:z.strictObject({}),result:z.array(PatchSummary).max(128)},
 "patch.revision.get":{params:z.strictObject({revisionId:Uuid}),result:PatchView},
 "patch.content":{params:z.strictObject({revisionId:Uuid,path:PatchPath,side:z.enum(["old","new"])}),result:z.strictObject({text:Text})},
 "patch.scratch.edit":{params:z.strictObject({path:PatchPath,text:Text.nullable()}),result:Ack},
 "patch.capture":{params:z.strictObject({id:Uuid,patchId:Uuid,scope:z.array(PatchPath).min(1).max(64),requiredTests:z.array(Uuid).max(32)}),result:PatchView},
 "patch.rollback.prepare":{params:z.strictObject({revisionId:Uuid,transactionId:Uuid}),result:PatchStatus},
 "patch.assess":{params:z.strictObject({request:PatchActionRequest}),result:z.strictObject({requestDigest:Hash})},
 "patch.decide":{params:z.strictObject({request:PatchActionRequest,shownDigest:Hash,decision:z.enum(["approve","deny"])}),result:z.strictObject({receipt:McpApprovalReceipt.nullable()})},
 "patch.execute":{params:z.strictObject({request:PatchActionRequest,token:Hash}),result:z.strictObject({state:PatchState,revisionId:Uuid})},
} as const;
export type PatchNativeMethod=keyof typeof PatchNativeMethods;
export type PatchNativeParams<M extends PatchNativeMethod>=z.infer<(typeof PatchNativeMethods)[M]["params"]>;
export type PatchNativeResult<M extends PatchNativeMethod>=z.infer<(typeof PatchNativeMethods)[M]["result"]>;
export const ReviewComment=z.strictObject({id:Uuid,revisionId:Uuid,patchId:Uuid,supersedes:Uuid.nullable(),path:PatchPath,side:z.enum(["old","new"]),startLine:z.number().int().nonnegative(),endLine:z.number().int().nonnegative(),anchorHash:Hash,selectedText:Text,contextBefore:z.array(Text).max(2),contextAfter:z.array(Text).max(2),body:z.string().min(1).max(4096),blocking:z.boolean(),status:z.enum(["open","addressed","resolved","outdated"]),resolution:z.string().max(4096).nullable()});
export type ReviewComment=z.infer<typeof ReviewComment>;
const SessionParam={sessionId:Uuid};
export const PatchRuntimeMethods={
 "patch.workspace":{params:z.strictObject(SessionParam),result:SafetyPrepared.nullable()},
 "patch.base.content":{params:z.strictObject({...SessionParam,path:PatchPath}),result:z.strictObject({text:Text})},
 "patch.test.assess":{params:z.strictObject({...SessionParam,revisionId:Uuid,request:ActionRequestV2}),result:z.strictObject({requestDigest:Hash})},
 "patch.test.decide":{params:z.strictObject({...SessionParam,revisionId:Uuid,request:ActionRequestV2,shownDigest:Hash,decision:z.enum(["approve","deny"])}),result:z.strictObject({accepted:z.boolean()})},
 "patch.test.start":{params:z.strictObject({...SessionParam,revisionId:Uuid,request:ActionRequestV2}),result:SafetyRuntimeMethods["safety.start"].result},
 "patch.test.poll":{params:z.strictObject(SessionParam),result:SafetyRunState},
 "patch.test.cancel":{params:z.strictObject(SessionParam),result:SafetyRuntimeMethods["safety.cancel"].result},
 "patch.test.attach":{params:z.strictObject({...SessionParam,revisionId:Uuid,actionId:Uuid}),result:PatchView},
 "patch.close":{params:z.strictObject(SessionParam),result:z.strictObject({closed:z.literal(true)})},
 "patch.prepare":{params:z.strictObject(SessionParam),result:PatchStatus},
 "patch.list":{params:z.strictObject(SessionParam),result:z.array(PatchSummary).max(128)},
 "patch.get":{params:z.strictObject({...SessionParam,revisionId:Uuid}),result:PatchView},
 "patch.content":{params:z.strictObject({...SessionParam,...PatchNativeMethods["patch.content"].params.shape}),result:PatchNativeMethods["patch.content"].result},
 "patch.edit":{params:z.strictObject({...SessionParam,...PatchNativeMethods["patch.scratch.edit"].params.shape}),result:Ack},
 "patch.capture":{params:z.strictObject({...SessionParam,patchId:Uuid,scope:z.array(PatchPath).min(1).max(64),requiredTests:z.array(Uuid).max(32)}),result:PatchView},
 "patch.review.setState":{params:z.strictObject({...SessionParam,revisionId:Uuid,expectedDigest:Hash,state:z.enum(["changes_requested","rejected"])}),result:PatchView},
 "patch.comments.list":{params:z.strictObject({...SessionParam,revisionId:Uuid,afterId:Uuid.nullable(),limit:z.number().int().min(1).max(32)}),result:z.strictObject({comments:z.array(ReviewComment).max(32),nextCursor:Uuid.nullable()})},
 "patch.comments.add":{params:z.strictObject({...SessionParam,revisionId:Uuid,path:PatchPath,side:z.enum(["old","new"]),startLine:z.number().int().nonnegative(),endLine:z.number().int().nonnegative(),body:z.string().min(1).max(4096),blocking:z.boolean()}),result:ReviewComment},
 "patch.comments.resolve":{params:z.strictObject({...SessionParam,commentId:Uuid,expectedRevisionId:Uuid,resolution:z.string().min(1).max(4096)}),result:ReviewComment},
 "patch.assess":{params:z.strictObject({...SessionParam,revisionId:Uuid,editorDigest:Hash,kind:z.enum(["apply","rollback","finalize"])}),result:z.strictObject({request:PatchActionRequest,requestDigest:Hash,view:PatchView,commentCount:z.number().int().nonnegative(),openBlockingCount:z.number().int().nonnegative()})},
 "patch.decide":{params:z.strictObject({...SessionParam,request:PatchActionRequest,shownDigest:Hash,decision:z.enum(["approve","deny"])}),result:z.strictObject({accepted:z.boolean()})},
 "patch.execute":{params:z.strictObject({...SessionParam,request:PatchActionRequest,editorDigest:Hash}),result:PatchView},
 "patch.status":{params:z.strictObject(SessionParam),result:PatchStatus},
} as const;
export type PatchRuntimeMethod=keyof typeof PatchRuntimeMethods;
