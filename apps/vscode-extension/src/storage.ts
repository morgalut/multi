/**
 * Per-workspace session database location. No vscode import. The single-writer guarantee is enforced by
 * the runtime (SQLite exclusive lock for the worker's lifetime), not by a lock file (review R-01).
 * DB: <globalStorage>/sessions/<sha256(workspace folder URI) | "no-workspace">.db
 */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export const NO_WORKSPACE_KEY = "no-workspace";

/** Stable, path-free key for a workspace folder URI (also used as the session workspaceId). */
export function workspaceKey(folderUri: string | undefined): string {
  if (!folderUri) return NO_WORKSPACE_KEY;
  return createHash("sha256").update(folderUri, "utf8").digest("hex");
}

export function sessionDbPath(globalStoragePath: string, key: string): string {
  return join(globalStoragePath, "sessions", `${key}.db`);
}

export function ensureSessionDir(globalStoragePath: string): void {
  mkdirSync(join(globalStoragePath, "sessions"), { recursive: true, mode: 0o700 });
}
