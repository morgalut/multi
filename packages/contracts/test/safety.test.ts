import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ActionRequestV2, ApprovalReceiptV2, canonicalActionRequestV2 } from "../src/safety.js";

const request = {
  id: "00000000-0000-4000-8000-000000000001",
  sessionId: "00000000-0000-4000-8000-000000000002",
  taskId: "00000000-0000-4000-8000-000000000003",
  agentId: "agent",
  modelId: "fake/test",
  mode: "CODE",
  policyVersion: 7,
  workspaceId: "workspace",
  snapshotDigest: "a".repeat(64),
  argv: ["/usr/bin/printf", "%s", "é🙂", ""],
  cwd: "src",
  network: "denied",
  timeoutMs: 1000,
  maxOutputBytes: 4096,
  expiresAt: 1100,
};

describe("broker safety action v2", () => {
  it("canonicalizes any field order and preserves exact UTF-8 argv", () => {
    const reversed = Object.fromEntries(Object.entries(request).reverse());
    const bytes = canonicalActionRequestV2(reversed);
    const text = new TextDecoder().decode(bytes);
    expect(text).toBe('{"agentId":"agent","argv":["/usr/bin/printf","%s","é🙂",""],"cwd":"src","expiresAt":1100,"id":"00000000-0000-4000-8000-000000000001","maxOutputBytes":4096,"mode":"CODE","modelId":"fake/test","network":"denied","policyVersion":7,"sessionId":"00000000-0000-4000-8000-000000000002","snapshotDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","taskId":"00000000-0000-4000-8000-000000000003","timeoutMs":1000,"workspaceId":"workspace"}');
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("75d91612b67994e117f1a6c45f2d5d94918b13f8433f3b83654a434fde654516");
  });

  it.each([
    { approval: true }, { network: "allowed" }, { cwd: "../original" }, { cwd: "/original" }, { cwd: "src//tests" },
    { argv: [] }, { argv: ["", "arg"] }, { argv: ["echo", "a\u0000b"] }, { argv: ["echo", "\ud800"] },
    { argv: ["echo", "é".repeat(2049)] }, { argv: ["echo", ...Array<string>(64).fill("a")] },
    { argv: ["echo", ...Array<string>(9).fill("\\".repeat(4096))] }, { snapshotDigest: "A".repeat(64) },
    { timeoutMs: 60_001 }, { maxOutputBytes: 1_048_577 }, { policyVersion: 2 ** 53 }, { policyVersion: -0 }, { expiresAt: 0 },
  ])("rejects malformed, unauthorized or oversized input %#", (invalid) => {
    expect(ActionRequestV2.safeParse({ ...request, ...invalid }).success).toBe(false);
  });

  it("requires exact receipt fields and a 32-byte hexadecimal token", () => {
    const receipt = { token: "e".repeat(64), requestDigest: "a".repeat(64), expiresAt: 1100, singleUse: true };
    expect(ApprovalReceiptV2.safeParse(receipt).success).toBe(true);
    expect(ApprovalReceiptV2.safeParse({ ...receipt, token: "e".repeat(63) }).success).toBe(false);
    expect(ApprovalReceiptV2.safeParse({ ...receipt, singleUse: false }).success).toBe(false);
    expect(ApprovalReceiptV2.safeParse({ ...receipt, userId: "untrusted" }).success).toBe(false);
  });
});
