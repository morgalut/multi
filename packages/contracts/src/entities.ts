import { z } from "zod";
import { ExecutionPolicy, Mode } from "./modes.js";

export const Uuid = z.uuid();
export const UtcTimestamp = z.iso.datetime({ offset: false });

export const SessionStatus = z.enum(["active", "running", "closed"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.strictObject({
  id: Uuid,
  workspaceId: z.string().min(1).max(256),
  mode: Mode,
  policy: ExecutionPolicy,
  /** Incremented on every mode/policy change; active runs are pinned to the version they started with. */
  policyVersion: z.number().int().nonnegative(),
  status: SessionStatus,
  createdAt: UtcTimestamp,
});
export type Session = z.infer<typeof Session>;
