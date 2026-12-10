import { describe, expect, it } from "vitest";
import { NO_WORKSPACE_KEY, sessionDbPath, workspaceKey } from "../../src/storage.js";

describe("per-workspace storage", () => {
  it("derives a path-free sha256 key per workspace folder URI", () => {
    const k = workspaceKey("file:///home/user/project");
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(workspaceKey("file:///home/user/project")).toBe(k);
    expect(workspaceKey("file:///home/user/other")).not.toBe(k);
    expect(workspaceKey(undefined)).toBe(NO_WORKSPACE_KEY);
    expect(sessionDbPath("/g", k)).toBe(`/g/sessions/${k}.db`);
  });
});
