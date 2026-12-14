/** v15: a user edit request may discover bounded file scope inside the open project. */
import {z} from 'zod';
import {Uuid} from './entities.js';
import {PatchPath} from './patch.js';
export const PROJECT_EDIT_PROTOCOL_VERSION=15 as const;
export const ProjectEditScope=z.strictObject({paths:z.array(PatchPath).min(1).max(8)}).refine(v=>new Set(v.paths).size===v.paths.length);
export const ProjectEditOutputJsonSchema = /* @__PURE__ */ z.toJSONSchema(z.strictObject({paths:z.array(PatchPath).max(8)}));
export const ProjectEditRuntimeMethods={
 'workflow.edit.locate':{params:z.strictObject({sessionId:Uuid,expectedModelDigest:z.string().regex(/^[a-f0-9]{64}$/),instruction:z.string().min(1).max(4096),candidates:z.array(PatchPath).max(256),activePath:PatchPath.nullable()}).refine(v=>new Set(v.candidates).size===v.candidates.length&&(v.activePath===null||v.candidates.includes(v.activePath))&&new TextEncoder().encode(JSON.stringify(v)).byteLength<=24*1024),result:ProjectEditScope},
} as const;
