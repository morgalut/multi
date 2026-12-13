import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpServerConfig } from "@agent-studio/contracts";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

let tmp: TempDir;
beforeEach(() => { tmp = tempDir(); });
afterEach(() => tmp.cleanup());
const config: McpServerConfig = {
  id: "00000000-0000-4000-8000-000000000004", name: "fake", label: "Fake MCP", source: "user", enabled: true,
  createdAt: "2026-12-09T00:00:00.000Z",
  transport: { kind: "http", url: "https://mcp.example.invalid/mcp", allowedHosts: ["mcp.example.invalid"], allowLoopback: false,
    auth: { kind: "bearer", credentialRef: "agentStudio.credential.00000000-0000-4000-8000-000000000004" } },
};
const open = () => SqliteUnitOfWork.open(tmp.db, { clock: fixedClock(), ids: seqIds(900) });
const tool = "mcp__fake__echo";
describe("MCP persistence through the existing SQLite owner", () => {
  it("persists configuration references and schema-bound user classifications across restart", () => {
    const uow = open();
    uow.write(tx => {
      tx.mcp.upsertServer(config);
      expect(tx.mcp.syncTool(config.id, tool, "a".repeat(64), "b".repeat(64))).toBe("unknown");
      tx.mcp.classifyTool(config.id, tool, "a".repeat(64), "b".repeat(64), "read_only");
    });
    uow.close();
    const restored = open();
    try {
      expect(restored.read(tx => tx.mcp.listServers())).toEqual([config]);
      expect(restored.write(tx => tx.mcp.syncTool(config.id, tool, "a".repeat(64), "b".repeat(64)))).toBe("read_only");
    } finally { restored.close(); }
  });

  it("invalidates classification on schema or config/auth scope change without reviving old hashes", () => {
    const uow = open();
    try {
      uow.write(tx => {
        tx.mcp.upsertServer(config);
        tx.mcp.syncTool(config.id, tool, "a".repeat(64), "b".repeat(64));
        tx.mcp.classifyTool(config.id, tool, "a".repeat(64), "b".repeat(64), "read_only");
        expect(tx.mcp.syncTool(config.id, tool, "c".repeat(64), "b".repeat(64))).toBe("unknown");
        expect(tx.mcp.syncTool(config.id, tool, "a".repeat(64), "b".repeat(64))).toBe("unknown");
        expect(() => tx.mcp.classifyTool(config.id, tool, "c".repeat(64), "b".repeat(64), "read_only")).toThrow();
        tx.mcp.classifyTool(config.id, tool, "a".repeat(64), "b".repeat(64), "read_only");
        expect(tx.mcp.syncTool(config.id, tool, "a".repeat(64), "d".repeat(64))).toBe("unknown");
      });
    } finally { uow.close(); }
  });

  it("rolls back policy/config changes atomically and refuses writes outside a transaction", () => {
    const uow = open();
    try {
      expect(() => uow.read(tx => tx.mcp.upsertServer(config))).toThrow();
      expect(() => uow.write(tx => { tx.mcp.upsertServer(config); throw new Error("rollback"); })).toThrow("rollback");
      expect(uow.read(tx => tx.mcp.listServers())).toEqual([]);
      uow.write(tx => tx.mcp.upsertServer(config));
      expect(uow.write(tx => tx.mcp.removeServer(config.id))).toBe(true);
      expect(uow.read(tx => tx.mcp.getServer(config.id))).toBeUndefined();
    } finally { uow.close(); }
  });
});
