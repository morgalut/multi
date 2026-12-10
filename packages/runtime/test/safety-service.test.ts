import { describe, expect, it } from "vitest";
import { SafetyService } from "../src/workflow/safety-service.js";
import type { RuntimeService } from "../src/application/runtime-service.js";

describe("safety boundary without a trusted native configuration", () => {
  const session = { id: "00000000-0000-4000-8000-000000000001", workspaceId: "w", mode: "CODE", policy: "AUTO", policyVersion: 0, status: "active", createdAt: "2026-12-08T12:00:00.000Z" } as const;
  const service = new SafetyService({ getSession: () => session } as unknown as RuntimeService);
  it("fails closed instead of falling back to host execution", async () => {
    await expect(service.handle("safety.prepare", { sessionId: session.id })).rejects.toMatchObject({ code: "UNSUPPORTED_ISOLATION" });
  });
  it("rejects unknown operations and malformed input", async () => {
    await expect(service.handle("safety.shell", {})).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(service.handle("safety.prepare", { sessionId: session.id, trusted: true })).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });
});
