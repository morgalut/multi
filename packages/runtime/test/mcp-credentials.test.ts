import { describe, expect, it } from "vitest";
import type { McpServerConfig } from "@agent-studio/contracts";
import { McpCredentialVault } from "../src/mcp/credentials.js";

const ref = "agentStudio.credential.00000000-0000-4000-8000-000000000004";
const config: McpServerConfig = {
  id: "00000000-0000-4000-8000-000000000004", name: "fake", label: "Fake", source: "user", enabled: true,
  createdAt: "2026-12-09T00:00:00.000Z",
  transport: { kind: "http", url: "https://mcp.example.invalid/mcp", allowedHosts: ["mcp.example.invalid"], allowLoopback: false,
    auth: { kind: "bearer", credentialRef: ref } },
};
describe("MCP-only credential scope", () => {
  it("accepts only declared references and never shares a secret between server identities", () => {
    const vault = new McpCredentialVault();
    vault.provide(config, ref, "mcp-secret-sentinel");
    expect(vault.httpVault(config).get(config.id)).toBe("mcp-secret-sentinel");
    const other = { ...config, id: "00000000-0000-4000-8000-000000000005" };
    expect(() => vault.httpVault(other)).toThrow();
    expect(() => vault.provide(config, "agentStudio.credential.00000000-0000-4000-8000-000000000009", "bad")).toThrow();
    vault.clearServer(config.id);
    expect(() => vault.httpVault(config)).toThrow();
    expect(vault.redact("echo mcp-secret-sentinel")).toBe("echo [REDACTED]");
  });

  it("provides only explicitly named secret environment values", () => {
    const vault = new McpCredentialVault();
    const local: McpServerConfig = { ...config, transport: { kind: "stdio", argv: ["/tools/server"], env: {}, secretEnv: { ACCESS_TOKEN: ref }, mounts: [], workspaceAccess: "none" } };
    expect(() => vault.secretEnvironment(local)).toThrow();
    vault.provide(local, ref, "local-secret");
    expect(vault.secretEnvironment(local)).toEqual({ ACCESS_TOKEN: "local-secret" });
    expect(() => vault.httpVault(local)).toThrow();
  });

  it("keeps OAuth token sets private and redacts individual tokens after rotation", () => {
    const vault = new McpCredentialVault();
    const oauth: McpServerConfig = { ...config, transport: { ...config.transport as Extract<McpServerConfig["transport"], { kind: "http" }>, auth: { kind: "oauth", credentialRef: ref } } };
    vault.provide(oauth, ref, JSON.stringify({ access_token: "access-sentinel", refresh_token: "refresh-sentinel", token_type: "Bearer" }));
    expect(vault.httpVault(oauth).get(config.id)).toBe("access-sentinel");
    expect(vault.redact("access-sentinel refresh-sentinel")).toBe("[REDACTED] [REDACTED]");
    expect(() => vault.provide(oauth, ref, '{"access_token":"bad\\nheader"}')).toThrow();
    expect(() => vault.provide(config, ref, "bad\r\nheader")).toThrow();
  });
});
