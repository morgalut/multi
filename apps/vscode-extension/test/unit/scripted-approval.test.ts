import { describe, expect, it } from "vitest";
import { ScriptedApprovals } from "../../src/scripted-approval.js";

describe("scripted approvals (E2E-only test hook)", () => {
  it("fails closed when nothing is scripted", () => {
    const s = new ScriptedApprovals();
    expect(s.takeArgv()).toBeUndefined();
    expect(s.takeDecision("detail")).toBeUndefined();
    expect(s.prompts()).toEqual(["detail"]);
  });

  it("answers one invocation and records the exact approval text", () => {
    const s = new ScriptedApprovals();
    s.enqueue({ argv: '["/bin/busybox","true"]', decision: "approve" });
    expect(s.takeArgv()).toBe('["/bin/busybox","true"]');
    expect(s.takeDecision("Exact argv: [...]")).toBe("approve");
    expect(s.takeArgv()).toBeUndefined();
    expect(s.takeDecision("second")).toBeUndefined();
    expect(s.prompts()).toEqual(["Exact argv: [...]", "second"]);
  });

  it("maps deny and dismiss to the modal answers", () => {
    const s = new ScriptedApprovals();
    s.enqueue({ argv: "[]", decision: "deny" });
    s.takeArgv();
    expect(s.takeDecision("d")).toBe("deny");
    s.enqueue({ argv: "[]", decision: "dismiss" });
    s.takeArgv();
    expect(s.takeDecision("d")).toBeUndefined();
  });

  it("does not carry an earlier unused answer into a later invocation", () => {
    const s = new ScriptedApprovals();
    s.enqueue({ argv: "[]", decision: "approve" });
    s.enqueue({ argv: "[]", decision: "deny" });
    s.takeArgv();
    expect(s.takeDecision("d")).toBe("deny");
  });
});
