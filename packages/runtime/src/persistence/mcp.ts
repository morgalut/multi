/** Repository adapter over the existing runtime-owned DB and transaction guard; no new writer. */
import type { DatabaseSync } from "node:sqlite";
import { canonicalJson, McpServerConfig, McpNamespacedToolId, ToolClassification, Uuid } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { McpRepository } from "../mcp/ports.js";

type Row = Record<string, unknown>;
function server(row: Row): McpServerConfig {
  try { return McpServerConfig.parse(JSON.parse(String(row["config_json"]))); }
  catch { throw new DomainError("INTERNAL", "stored MCP server configuration failed validation"); }
}
function scope(serverId: string, toolId: string, schemaHash: string, configDigest: string): void {
  if (!Uuid.safeParse(serverId).success || !McpNamespacedToolId.safeParse(toolId).success
    || !/^[a-f0-9]{64}$/.test(schemaHash) || !/^[a-f0-9]{64}$/.test(configDigest)) {
    throw new DomainError("INVALID_MESSAGE", "invalid stored MCP tool scope");
  }
}

export function mcpRepository(db: DatabaseSync, requireTx: () => void): McpRepository {
  // Prepare lazily: migration tests also open intentional historical schema versions.
  return {
    listServers: () => db.prepare("SELECT config_json FROM mcp_servers ORDER BY name, id").all().map(r => server(r)),
    getServer: id => {
      const row = db.prepare("SELECT config_json FROM mcp_servers WHERE id = ?").get(id);
      return row ? server(row) : undefined;
    },
    upsertServer: input => {
      requireTx();
      const config = McpServerConfig.parse(input);
      const old = db.prepare("SELECT config_json FROM mcp_servers WHERE id = ?").get(config.id);
      if (!old && Number(db.prepare("SELECT COUNT(*) AS n FROM mcp_servers").get()?.["n"]) >= 64) {
        throw new DomainError("BUDGET_EXCEEDED", "MCP server limit reached");
      }
      const text = canonicalJson(config);
      if (old && old["config_json"] !== text) db.prepare("DELETE FROM mcp_tool_policies WHERE server_id = ?").run(config.id);
      db.prepare("INSERT INTO mcp_servers (id, name, config_json) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, config_json=excluded.config_json")
        .run(config.id, config.name, text);
    },
    removeServer: id => { requireTx(); return Number(db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id).changes) === 1; },
    clearClassifications: serverId => { requireTx(); db.prepare("DELETE FROM mcp_tool_policies WHERE server_id = ?").run(serverId); },
    syncTool: (serverId, toolId, schemaHash, configDigest) => {
      requireTx(); scope(serverId, toolId, schemaHash, configDigest);
      const old = db.prepare("SELECT schema_hash, config_digest, classification FROM mcp_tool_policies WHERE server_id = ? AND tool_id = ?").get(serverId, toolId);
      if (old && old["schema_hash"] === schemaHash && old["config_digest"] === configDigest) {
        return ToolClassification.parse(old["classification"]);
      }
      if (!old && Number(db.prepare("SELECT COUNT(*) AS n FROM mcp_tool_policies").get()?.["n"]) >= 2000) {
        throw new DomainError("BUDGET_EXCEEDED", "stored MCP tool limit reached");
      }
      db.prepare("INSERT INTO mcp_tool_policies (server_id, tool_id, schema_hash, config_digest, classification) VALUES (?, ?, ?, ?, 'unknown') ON CONFLICT(server_id, tool_id) DO UPDATE SET schema_hash=excluded.schema_hash, config_digest=excluded.config_digest, classification='unknown'")
        .run(serverId, toolId, schemaHash, configDigest);
      return "unknown";
    },
    classifyTool: (serverId, toolId, schemaHash, configDigest, classification) => {
      requireTx(); scope(serverId, toolId, schemaHash, configDigest);
      const checked = ToolClassification.parse(classification);
      const result = db.prepare("UPDATE mcp_tool_policies SET classification = ? WHERE server_id = ? AND tool_id = ? AND schema_hash = ? AND config_digest = ?")
        .run(checked, serverId, toolId, schemaHash, configDigest);
      if (Number(result.changes) !== 1) throw new DomainError("STALE_BASE", "stored MCP tool schema or connection scope changed");
    },
  };
}
