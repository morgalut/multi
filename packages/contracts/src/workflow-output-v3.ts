/** Version 3 inference output only. Public v1-v15 RPC schemas stay frozen.
 * Models propose content; the trusted workflow attaches hashes from its pinned current virtual files.
 */
import {z} from 'zod';
import {WorkflowEdit,WorkflowReplacementEdit} from './workflow.js';
export const WorkflowCodeOutputV3=z.strictObject({version:z.literal(3),edits:z.array(z.union([WorkflowEdit.omit({beforeHash:true}),WorkflowReplacementEdit.omit({beforeHash:true})])).max(16),done:z.boolean()}).refine(v=>new Set(v.edits.map(e=>e.path)).size===v.edits.length);
export const WorkflowCodeOutputV3JsonSchema=/* @__PURE__ */z.toJSONSchema(WorkflowCodeOutputV3);
