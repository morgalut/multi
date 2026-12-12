import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, McpToolCallRequest, McpNativeMethods } from "../src/index.js";

const request = {
  argumentsDigest: "d".repeat(64), classification: "unknown", expiresAt: 1100,
  id: "00000000-0000-4000-8000-000000000001", mode: "CODE",
  namespacedToolId: "mcp__fake__echo", policyVersion: 7,
  runId: "00000000-0000-4000-8000-000000000003", schemaHash: "c".repeat(64),
  serverId: "00000000-0000-4000-8000-000000000004", sessionId: "00000000-0000-4000-8000-000000000002",
};

describe("MCP broker contracts", () => {
  it("shares the canonical request shape with Rust without accepting server hints", () => {
    expect(canonicalJson(McpToolCallRequest.parse(request))).toBe(JSON.stringify(request));
    expect(createHash("sha256").update(canonicalJson(request)).digest("hex")).toBe("5fbda31889b06e234f61f5965955c080a9160a2934ac49067ed0345e09997cba");
    expect(McpToolCallRequest.safeParse({ ...request, readOnlyHint: true }).success).toBe(false);
  });

  it("requires schema-bound explicit classification and validates every dispatch/outcome", () => {
    const classify = { serverId: request.serverId, namespacedToolId: request.namespacedToolId,
      schemaHash: request.schemaHash, classification: "read_only" };
    expect(McpNativeMethods["mcp.tool.classify"].params.safeParse(classify).success).toBe(true);
    expect(McpNativeMethods["mcp.tool.register"].params.safeParse(classify).success).toBe(false);
    expect(McpNativeMethods["mcp.dispatch"].params.safeParse({ request, token: null }).success).toBe(true);
    expect(McpNativeMethods["mcp.outcome"].params.safeParse({ request, outcome: "ok" }).success).toBe(true);
    expect(McpNativeMethods["mcp.outcome"].params.safeParse({ request, outcome: "denied" }).success).toBe(false);
    expect(McpNativeMethods["mcp.dispatch"].result.safeParse({ authorized: true }).success).toBe(true);
    expect(McpNativeMethods["mcp.dispatch"].result.safeParse({ authorized: false }).success).toBe(false);
  });
});
