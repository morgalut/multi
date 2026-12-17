/** Version 3 inference output only. Public v1-v15 RPC schemas stay frozen.
 * Models propose content; the trusted workflow attaches hashes from its pinned current virtual files.
 */
import {z} from 'zod';
import {WorkflowEdit,WorkflowReplacementEdit} from './workflow.js';
export const WorkflowCodeOutputV3=z.strictObject({version:z.literal(3),edits:z.array(z.union([WorkflowEdit.omit({beforeHash:true}),WorkflowReplacementEdit.omit({beforeHash:true})])).max(16),done:z.boolean()}).refine(v=>new Set(v.edits.map(e=>e.path)).size===v.edits.length);
export const WorkflowCodeOutputV3JsonSchema=/* @__PURE__ */z.toJSONSchema(WorkflowCodeOutputV3);
/** The same format, limited to the approved files: a model that follows the schema cannot invent or misspell a path. Output is still validated. */
export function workflowCodeOutputV3JsonSchemaFor(paths:readonly string[]):Record<string,unknown>{
 const schema=structuredClone(WorkflowCodeOutputV3JsonSchema) as unknown as {properties:{edits:{maxItems:number;items:{anyOf:{properties:Record<string,unknown>}[]}}}};
 schema.properties.edits.maxItems=Math.min(schema.properties.edits.maxItems,paths.length);
 for(const form of schema.properties.edits.items.anyOf)form.properties['path']={type:'string',enum:[...paths]};
 return schema as unknown as Record<string,unknown>;
}
