import { z } from "zod";

/** Four product modes (DESIGN §1.2). */
export const Mode = z.enum(["PLAN", "CODE", "ORCHESTRATOR", "REVIEWER"]);
export type Mode = z.infer<typeof Mode>;

/** Execution policy is orthogonal to mode and never expands mode capabilities. */
export const ExecutionPolicy = z.enum(["MANUAL", "AUTO"]);
export type ExecutionPolicy = z.infer<typeof ExecutionPolicy>;

export interface ModeCapabilities {
  readonly readWorkspace: boolean;
  /** Proposed edits in an isolated scratch workspace only. */
  readonly writeScratch: boolean;
  /** Always false: original source is changed only by the patch gateway after exact-revision approval. */
  readonly writeOriginal: false;
  readonly delegateTasks: boolean;
}

/** Immutable mode limits. Policy (MANUAL/AUTO) cannot override these. */
export const MODE_CAPABILITIES: Readonly<Record<Mode, ModeCapabilities>> = Object.freeze({
  PLAN: Object.freeze({ readWorkspace: true, writeScratch: false, writeOriginal: false, delegateTasks: false }),
  CODE: Object.freeze({ readWorkspace: true, writeScratch: true, writeOriginal: false, delegateTasks: false }),
  ORCHESTRATOR: Object.freeze({ readWorkspace: true, writeScratch: true, writeOriginal: false, delegateTasks: true }),
  REVIEWER: Object.freeze({ readWorkspace: true, writeScratch: false, writeOriginal: false, delegateTasks: false }),
});
