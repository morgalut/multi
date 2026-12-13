import { describe, expect, it } from "vitest";
import { PatchRevision, PatchView } from "../src/patch.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const revision = {
  id: id(1), patchId: id(2), sessionId: id(3), revision: 1, workspaceId: "fixture",
  baseCommit: "a".repeat(40), baseManifestHash: "b".repeat(64),
  files: [{ path: "a.ts", beforeHash: "c".repeat(64), afterHash: "d".repeat(64),
    beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 }],
  scope: ["a.ts"], requiredTests: [id(4)],
};
const passed = { actionId: id(4), state: "passed", exitCode: 0, requestDigest: "e".repeat(64) };
const view = { revision, patchDigest: "f".repeat(64), state: "review_pending", tests: [passed] };

describe("immutable patch contracts", () => {
  it("requires one result for every reserved test and rejects substituted or duplicate evidence", () => {
    expect(PatchView.safeParse(view).success).toBe(true);
    for (const tests of [[], [passed, passed], [{ ...passed, actionId: id(5) }]]) {
      expect(PatchView.safeParse({ ...view, tests }).success).toBe(false);
    }
    expect(PatchView.safeParse({ ...view, tests: [{ ...passed, exitCode: 1 }] }).success).toBe(false);
    expect(PatchView.safeParse({ ...view, tests: [{ ...passed, requestDigest: null }] }).success).toBe(false);
    expect(PatchView.safeParse({ ...view, tests: [{ actionId: id(4), state: "pending", exitCode: null, requestDigest: null }] }).success).toBe(true);
  });

  it("rejects duplicate scope paths, duplicate test IDs and scope omission", () => {
    expect(PatchRevision.safeParse({ ...revision, scope: ["a.ts", "unchanged.ts"] }).success).toBe(true);
    expect(PatchRevision.safeParse({ ...revision, scope: ["a.ts", "a.ts"] }).success).toBe(false);
    expect(PatchRevision.safeParse({ ...revision, requiredTests: [id(4), id(4)] }).success).toBe(false);
    expect(PatchRevision.safeParse({ ...revision, scope: ["b.ts"] }).success).toBe(false);
    expect(PatchRevision.safeParse({ ...revision, files: [...revision.files, ...revision.files] }).success).toBe(false);
  });
});
