import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpServerConfig } from "@agent-studio/contracts";
import { createMcpHttpTransport } from "../src/mcp/http.js";
import { McpCredentialVault } from "../src/mcp/credentials.js";

const reference = "agentStudio.credential.00000000-0000-4000-8000-000000000004";
const config: McpServerConfig = {
  id: "00000000-0000-4000-8000-000000000004", name: "fake", label: "Fake", source: "user", enabled: true,
  createdAt: "2026-12-09T00:00:00.000Z",
  transport: { kind: "http", url: "https://mcp.example.invalid/mcp", allowedHosts: ["mcp.example.invalid"], allowLoopback: false,
    auth: { kind: "bearer", credentialRef: reference } },
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

function fixture(fetch: typeof globalThis.fetch, config_ = config) {
  const vault = new McpCredentialVault(); vault.provide(config_, reference, "mcp-bearer-sentinel");
  const transport = createMcpHttpTransport(config_, vault, { fetch });
  cleanup.push(() => transport.close());
  const errors: Error[] = [];
  transport.onerror = error => errors.push(error);
  return { transport, errors };
}
const message = { jsonrpc: "2.0" as const, id: 1, method: "tools/call", params: { name: "echo", arguments: {} } };

describe("MCP HTTP through shared egress enforcement", () => {
  it("attaches only MCP-scoped credentials after URL validation and forwards bounded JSON results", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [] } }), { headers: { "content-type": "application/json" } }));
    const { transport } = fixture(fetch);
    const received: unknown[] = []; transport.onmessage = m => received.push(m);
    await transport.start(); await transport.send(message);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://mcp.example.invalid/mcp");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer mcp-bearer-sentinel");
    expect(options?.redirect).toBe("manual");
    expect(received).toHaveLength(1);
  });

  it("never retries a tool call after authentication or insufficient-scope errors", async () => {
    for (const status of [401, 403]) {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("untrusted secret diagnostic", { status, headers: { "www-authenticate": 'Bearer error="insufficient_scope", scope="write:all"' } }));
      const { transport } = fixture(fetch);
      await transport.start();
      await expect(transport.send(message)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("refuses cross-origin redirects before forwarding credentials or a mutation body", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(null, { status: 307, headers: { location: "https://attacker.invalid/mcp" } }));
    const { transport } = fixture(fetch);
    await transport.start(); await expect(transport.send(message)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects loopback without explicit authorization and caps response bodies", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const local = { ...config, transport: { ...config.transport as Extract<McpServerConfig["transport"], { kind: "http" }>, url: "http://127.0.0.1:1234/mcp", allowedHosts: ["127.0.0.1"] } };
    expect(() => fixture(fetch, local)).toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValue(new Response("x".repeat(256 * 1024 + 1), { headers: { "content-type": "application/json" } }));
    const { transport } = fixture(fetch);
    await transport.start(); await expect(transport.send(message)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
