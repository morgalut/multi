import { z } from "zod";

/**
 * Runtime <-> native core broker methods (v1). Stage 01 ships only a fake broker:
 * it negotiates and reports capabilities but exposes NO privileged operations.
 */
export const NativeMethods = {
  "broker.capabilities": {
    params: z.strictObject({}),
    result: z.strictObject({
      fake: z.boolean(),
      strictExecution: z.literal(false),
      reason: z.string().max(1024),
    }),
  },
} as const;
export type NativeMethod = keyof typeof NativeMethods;
