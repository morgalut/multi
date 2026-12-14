/** v13 adds exact, approved project-context chat; v1 chat.send and v9 retrieval stay frozen. */
import { z } from "zod";
import { ContextRuntimeMethods, ContextDispatch } from "./context.js";
import { PatchPath } from "./patch.js";
import { Uuid } from "./entities.js";
export const PROJECT_CONTEXT_PROTOCOL_VERSION = 13 as const;
export const ProjectContextRuntimeMethods = {
  "context.chat": {
    params: ContextRuntimeMethods["context.pack"].params.extend({
      requiredPaths:z.array(PatchPath).min(1).max(8),
      expectedPackDigest: z.string().regex(/^[a-f0-9]{64}$/),
      text: z.string().trim().min(1).max(16384),
    }).refine(value => value.budget.reservedOutputTokens > 0),
    result: z.strictObject({runId:Uuid}),
  },
} as const;
export const ProjectContextDispatch = ContextDispatch.extend({kind:z.literal("context.chat_prepared"),purpose:z.literal("chat")});
export type ProjectContextDispatch = z.infer<typeof ProjectContextDispatch>;
