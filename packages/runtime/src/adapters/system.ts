import { randomUUID } from "node:crypto";
import type { Clock, IdGenerator } from "../ports/index.js";

export const systemClock: Clock = { nowIso: () => new Date().toISOString() };
export const randomIds: IdGenerator = { uuid: () => randomUUID() };
