import { describe, expect, it } from "vitest";
import { McpRuntimeMethods } from "@agent-studio/contracts";
import { previewMcpImport, validateMcpServerInput } from "../src/mcp/config.js";

const id = "00000000-0000-4000-8000-000000000004";
const http = (url = "https://mcp.example.invalid/mcp", allowLoopback = false) => ({
  id, name: "fake", label: "Fake", source: "user", enabled: true,
  transport: { kind: "http", url, allowedHosts: [new URL(url).hostname], allowLoopback, auth: { kind: "none" } },
});

describe("MCP configuration validation and import preview", () => {
  it("requires TLS, exact-host authorization and explicit loopback permission", () => {
    expect(validateMcpServerInput(http()).transport.kind).toBe("http");
    expect(() => validateMcpServerInput(http("http://mcp.example.invalid/mcp"))).toThrow();
    expect(() => validateMcpServerInput(http("http://127.0.0.1:3456/mcp"))).toThrow();
    expect(validateMcpServerInput(http("http://127.0.0.1:3456/mcp", true)).transport.kind).toBe("http");
    for (const url of ["https://user:password@mcp.example.invalid/mcp", "https://mcp.example.invalid/mcp?token=inline-secret", "https://mcp.example.invalid/mcp#fragment"]) {
      expect(() => validateMcpServerInput(http(url))).toThrow();
    }
  });

  it("never persists inline secret environment values or accepts an empty executable", () => {
    const stdio = { ...http(), transport: { kind: "stdio", argv: ["/tools/server"], env: {}, secretEnv: {}, mounts: [], workspaceAccess: "none" } };
    expect(validateMcpServerInput(stdio).transport.kind).toBe("stdio");
    for (const env of [{ API_KEY: "secret-value" }, { LD_PRELOAD: "/work/evil.so" }, { NODE_OPTIONS: "--require=/work/evil.js" }]) {
      expect(() => validateMcpServerInput({ ...stdio, transport: { ...stdio.transport, env } })).toThrow();
    }
    expect(() => validateMcpServerInput({ ...stdio, transport: { ...stdio.transport, argv: [""] } })).toThrow();
  });

  it("returns a disabled preview with secrets omitted and no implicit mounts or workspace access", () => {
    const content = JSON.stringify({ mcpServers: {
      local: { command: "/tools/server", args: ["--stdio"], env: { API_KEY: "secret-sentinel", LOG_LEVEL: "info" }, cwd: "/original" },
      remote: { url: "https://mcp.example.invalid/mcp", headers: { Authorization: "Bearer secret-sentinel" } },
    } });
    let sequence = 4;
    const result = previewMcpImport(".mcp.json", content, () => `00000000-0000-4000-8000-${(++sequence).toString().padStart(12, "0")}`);
    expect(McpRuntimeMethods["mcp.import.preview"].result.safeParse(result).success).toBe(true);
    expect(result.items).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain("secret-sentinel");
    expect(result.items.every(item => !item.server.enabled && item.server.source === "imported")).toBe(true);
    expect(result.items[0]!.server.transport).toMatchObject({ kind: "stdio", mounts: [], workspaceAccess: "none", env: { LOG_LEVEL: "info" }, secretEnv: {} });
    expect(result.items[0]!.warnings.length).toBeGreaterThan(0);
    expect(result.items[1]!.warnings.length).toBeGreaterThan(0);
  });

  it("fails closed on malformed, oversized or unsafe imports without echoing their contents", () => {
    for (const content of ["not JSON secret-sentinel", "x".repeat(256 * 1024 + 1), '{"mcpServers":{"unsafe":{"url":"http://127.0.0.1:1234"}}}', '{"mcpServers":{"unsafe":{"command":"run --shell-command secret-sentinel"}}}']) {
      const result = previewMcpImport(".mcp.json", content, () => id);
      expect(result.items).toEqual([]);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(JSON.stringify(result)).not.toContain("secret-sentinel");
    }
    const collision = previewMcpImport(".mcp.json", '{"mcpServers":{"a b":{"command":"/tools/server"},"a_b":{"command":"/tools/server"}}}', () => id);
    expect(collision.errors.length).toBeGreaterThan(0);
  });
});
