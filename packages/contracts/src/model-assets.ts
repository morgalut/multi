import { z } from 'zod';
import { Uuid } from './entities.js';
const Hash = z.string().regex(/^[a-f0-9]{64}$/);
export const MODEL_ASSET_PROTOCOL_VERSION = 11 as const;
export const LocalModelName = z.string().min(1).max(128).regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*(?::[a-zA-Z0-9][a-zA-Z0-9._-]*)?$/).refine(v => !/(?:[:_-]cloud)(?:$|:)/i.test(v), 'Choose a local model, not a cloud alias.');
const common = { sessionId: Uuid, connectionId: Uuid, model: LocalModelName };
export const ModelAssetRequest = z.discriminatedUnion('operation', [
    z.strictObject({ ...common, operation: z.literal('pull') }),
    z.strictObject({ ...common, operation: z.literal('import'), path: z.string().min(1).max(4096) }),
]);
export type ModelAssetRequest = z.infer<typeof ModelAssetRequest>;
export const ModelAssetState = z.strictObject({ ...common, id: Uuid, operation: z.enum(['pull', 'import']), requestHash: Hash, phase: z.enum(['prepared', 'running', 'succeeded', 'failed', 'unknown']), message: z.string().max(512), fileBytes: z.number().int().nonnegative().nullable(), expiresAt: z.number().int().positive(), error: z.string().max(512).nullable() });
export type ModelAssetState = z.infer<typeof ModelAssetState>;
const identity = { sessionId: Uuid, id: Uuid };
export const ModelAssetRuntimeMethods = {
    'modelAssets.prepare': { params: ModelAssetRequest, result: ModelAssetState },
    'modelAssets.start': { params: z.strictObject({ ...identity, requestHash: Hash }), result: ModelAssetState },
    'modelAssets.status': { params: z.strictObject(identity), result: ModelAssetState },
    'modelAssets.cancel': { params: z.strictObject(identity), result: ModelAssetState },
} as const;
