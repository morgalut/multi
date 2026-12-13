import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonicalJson, type McpToolCallRequest } from "@agent-studio/contracts";
import { NativeMcpDispatchAuthority } from "../src/adapters/native-mcp.js";

const request: McpToolCallRequest = {
  id: "00000000-0000-4000-8000-000000000001", sessionId: "00000000-0000-4000-8000-000000000002",
  runId: "00000000-0000-4000-8000-000000000003", serverId: "00000000-0000-4000-8000-000000000004",
  namespacedToolId: "mcp__fake__echo", schemaHash: "c".repeat(64), argumentsDigest: "d".repeat(64),
  classification: "unknown", mode: "CODE", policyVersion: 7, expiresAt: 1100,
};
const digest = createHash("sha256").update(canonicalJson(request)).digest("hex");
function make(result: unknown) {
  const native = { request: vi.fn().mockResolvedValue(result), close: vi.fn() };
  return { native, authority: new NativeMcpDispatchAuthority(native) };
}

describe("native MCP dispatch adapter", () => {
  it("uses only the broker for assessment and exact request-bound approval", async () => {
    const { native, authority } = make({ requestDigest: digest, decision: "approval_required", reason: "manual" });
    await expect(authority.assessToolCall(request)).resolves.toMatchObject({ requestDigest: digest, decision: "approval_required" });
    native.request.mockResolvedValue({ receipt: { token: "a".repeat(64), requestDigest: digest, expiresAt: 1100, singleUse: true } });
    await expect(authority.decideToolCall(request, digest, "approve")).resolves.toMatchObject({ requestDigest: digest });
    expect(native.request.mock.calls).toEqual([
      ["mcp.assess", { request }],
      ["mcp.decide", { request, shownDigest: digest, decision: "approve" }],
    ]);
    expect(native.close).not.toHaveBeenCalled();
  });

  it("never retries dispatch or outcome after transport loss", async () => {
    const { native, authority } = make(null);
    const loss = new Error("lost");
    native.request.mockRejectedValue(loss);
    await expect(authority.authorizeDispatch(request, "a".repeat(64))).rejects.toBe(loss);
    await expect(authority.recordOutcome(request, "unknown")).rejects.toBe(loss);
    expect(native.request).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed or mismatched approval results and closes the connection", async () => {
    for (const receipt of [
      { token: "a".repeat(64), requestDigest: "e".repeat(64), expiresAt: 1100, singleUse: true },
      { token: "a".repeat(64), requestDigest: digest, expiresAt: 1101, singleUse: true },
      { token: "a".repeat(64), requestDigest: digest, expiresAt: 1100, singleUse: false },
    ]) {
      const { native, authority } = make({ receipt });
      await expect(authority.decideToolCall(request, digest, "approve")).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
      expect(native.close).toHaveBeenCalledTimes(1);
      expect(native.request).toHaveBeenCalledTimes(1);
    }
  });

  it("does not dispatch locally when input, response or digest is invalid", async () => {
    const { native, authority } = make({ authorized: false });
    await expect(authority.authorizeDispatch(request, "invalid")).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect(native.request).not.toHaveBeenCalled();
    await expect(authority.authorizeDispatch(request, null)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(native.close).toHaveBeenCalledTimes(1);
    const other = make({ requestDigest: "a".repeat(64), decision: "allow", reason: "wrong scope" });
    await expect(other.authority.assessToolCall(request)).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
    expect(other.native.close).toHaveBeenCalledTimes(1);
  });

  it("keeps discovery and explicit classification as separate broker mutations", async () => {
    const { native, authority } = make({ recorded: true });
    const { serverId, namespacedToolId, schemaHash } = request;
    await authority.registerTool(serverId, namespacedToolId, schemaHash);
    await authority.classifyTool(serverId, namespacedToolId, schemaHash, "read_only");
    await authority.removeServer(serverId);
    expect(native.request.mock.calls).toEqual([
      ["mcp.tool.register", { serverId, namespacedToolId, schemaHash }],
      ["mcp.tool.classify", { serverId, namespacedToolId, schemaHash, classification: "read_only" }],
      ["mcp.server.remove", { serverId }],
    ]);
  });
});
