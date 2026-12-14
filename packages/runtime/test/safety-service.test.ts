import { describe, expect, it, vi } from "vitest";
import { SafetyService } from "../src/workflow/safety-service.js";
import { NativeSafetyConnection } from "../src/adapters/native-safety.js";
import type { NativeSafetyConfig, Session } from "@agent-studio/contracts";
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

describe("shared native ownership for MCP", () => {
  const session: Session = { id: "00000000-0000-4000-8000-000000000001", workspaceId: "w", mode: "REVIEWER", policy: "AUTO", policyVersion: 0, status: "active", createdAt: "2026-12-08T12:00:00.000Z" };
  const config: NativeSafetyConfig = { workspaceRoot: "/workspace", scratchParent: "/private", corePath: "/core", shimPath: "/shim", coreDigest: "a".repeat(64), shimDigest: "b".repeat(64), workspaceTrusted: true };
  it("shares one broker connection without granting read-only sessions command permission", async () => {
    const native = { request: vi.fn(async (method: string) => method === "process.poll" ? { state: "idle", stdout: "", stderr: "", exitCode: null, cancelled: false, timedOut: false, outputExceeded: false, error: null } :
      ({ snapshotDigest: "c".repeat(64), workspaceId: "w", baseCommit: "a".repeat(40), strictExecution: true, reason: "verified", identity: { target: "x86_64-unknown-linux-gnu", sha256: "a".repeat(64) } })), close: vi.fn() };
    const spy = vi.spyOn(NativeSafetyConnection, "open").mockResolvedValue(native as unknown as NativeSafetyConnection);
    const service = new SafetyService({ getSession: () => session } as unknown as RuntimeService, config);
    try {
      const first = await service.acquireMcp(session.id);
      const second = await service.acquireMcp(session.id);
      expect(first.native).toBe(second.native);
      expect(first.snapshotDigest).toBe("c".repeat(64));
      expect(spy).toHaveBeenCalledTimes(1);
      await expect(service.handle("safety.prepare", { sessionId: session.id })).rejects.toMatchObject({ code: "CONFLICT" });
      first.release(); first.release(); second.release();
      await expect(service.handle("safety.prepare", { sessionId: session.id })).rejects.toMatchObject({ code: "POLICY_DENIED" });
    } finally { service.dispose(); spy.mockRestore(); }
  });

  it("keeps a single preparation lease and refuses scope changes under active MCP connections", async () => {
    let resolve!: (value: NativeSafetyConnection) => void;
    const native = { request: vi.fn(async () => ({ snapshotDigest: "c".repeat(64), workspaceId: "w", baseCommit: "a".repeat(40), strictExecution: true, reason: "verified", identity: { target: "x86_64-unknown-linux-gnu", sha256: "a".repeat(64) } })), close: vi.fn() };
    const spy = vi.spyOn(NativeSafetyConnection, "open").mockReturnValue(new Promise(r => { resolve = r; }));
    let current = session;
    const service = new SafetyService({ getSession: () => current } as unknown as RuntimeService, config);
    try {
      const preparing = service.acquireMcp(session.id);
      await expect(service.acquireMcp(session.id)).rejects.toMatchObject({ code: "CONFLICT" });
      resolve(native as unknown as NativeSafetyConnection);
      const lease = await preparing;
      current = { ...session, policyVersion: 1 };
      await expect(service.acquireMcp(session.id)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(native.close).not.toHaveBeenCalled();
      lease.release();
    } finally { service.dispose(); spy.mockRestore(); }
  });

  it("refuses ordinary process controls while a patch lease owns the native broker, and recovers after release", async () => {
    const code: Session = { ...session, mode: "CODE" };
    let current = code;
    const idle = { state: "idle", stdout: "", stderr: "", exitCode: null, cancelled: false, timedOut: false, outputExceeded: false, error: null };
    const prepared = { snapshotDigest: "c".repeat(64), workspaceId: "w", baseCommit: "a".repeat(40), strictExecution: true, reason: "verified", identity: { target: "x86_64-unknown-linux-gnu", sha256: "a".repeat(64) } };
    const fake = () => ({ isClosed: false, request: vi.fn(async (method: string) => method === "process.poll" ? idle : method === "process.cancel" ? { cancelled: true } : prepared), close: vi.fn() });
    const patchNative = fake(), commandNative = fake();
    const spy = vi.spyOn(NativeSafetyConnection, "open")
      .mockResolvedValueOnce(patchNative as unknown as NativeSafetyConnection)
      .mockResolvedValueOnce(commandNative as unknown as NativeSafetyConnection);
    const service = new SafetyService({ getSession: () => current } as unknown as RuntimeService, config);
    const request = { id: "00000000-0000-4000-8000-0000000000a1", sessionId: session.id, taskId: "00000000-0000-4000-8000-0000000000a2", agentId: "stale-ui", modelId: "human", mode: "CODE", policyVersion: 0, workspaceId: "w", snapshotDigest: "c".repeat(64), argv: ["/bin/true"], cwd: ".", network: "denied", timeoutMs: 5000, maxOutputBytes: 1024, expiresAt: Date.now() + 60000 };
    try {
      const lease = await service.acquirePatch(session.id);
      expect(lease.native).toBe(patchNative);
      patchNative.request.mockClear();
      // A stale ordinary scope for the same session must not observe, cancel or authorize on the patch-owned broker.
      for (const [method, params] of [["safety.poll", {}], ["safety.cancel", {}], ["safety.assess", { request }], ["safety.decide", { request, shownDigest: "d".repeat(64), decision: "approve" }]] as const) {
        await expect(service.handle(method, { sessionId: session.id, ...params })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("patch") });
      }
      current = { ...code, mode: "PLAN" };
      await expect(service.handle("safety.cancel", { sessionId: session.id })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(patchNative.request).not.toHaveBeenCalled();
      expect(patchNative.close).not.toHaveBeenCalled();
      // The dedicated patch route still owns its process.
      expect(await lease.native.request("process.poll", {})).toEqual(idle);
      lease.release();
      expect(patchNative.close).toHaveBeenCalledOnce();
      patchNative.request.mockClear();
      // After release no stale control can reach a closed or future broker without a new prepare.
      await expect(service.handle("safety.poll", { sessionId: session.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(patchNative.request).not.toHaveBeenCalled();
      // A newly prepared ordinary command is controllable again, including cancellation after a mode change.
      current = code;
      await service.handle("safety.prepare", { sessionId: session.id });
      expect(await service.handle("safety.poll", { sessionId: session.id })).toEqual(idle);
      current = { ...code, mode: "PLAN" };
      expect(await service.handle("safety.cancel", { sessionId: session.id })).toEqual({ cancelled: true });
      expect(commandNative.request.mock.calls.map(c => c[0])).toEqual(["snapshot.create", "process.poll", "process.cancel"]);
      expect(patchNative.request).not.toHaveBeenCalled();
    } finally { service.dispose(); spy.mockRestore(); }
  });
});
