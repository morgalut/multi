/** Configuration is data. This module never opens files, connects, launches, or stores an import. */
import { McpServerConfigInput, type McpResult, type McpTransportConfig } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { checkEgress, isLoopbackHost } from "../models/transport.js";

const SECRET_ENV = /(?:^|_)(?:API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?|PRIVATE_KEY|AUTHORIZATION)(?:_|$)/i;
const LOADER_ENV = /^(?:LD_|DYLD_|NODE_OPTIONS$|NODE_PATH$|PYTHONPATH$|PYTHONHOME$|BASH_ENV$|ENV$)/;
const invalid = () => new DomainError("INVALID_MESSAGE", "invalid MCP server configuration; use credential references for secrets");
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function executable(value: string): boolean {
  if (!value) return false;
  if (!value.startsWith("/")) return /^[A-Za-z0-9._-]+$/.test(value);
  return !value.includes("\\") && !value.split("/").slice(1).some(v => v === "" || v === "." || v === "..");
}

export function validateMcpServerInput(input: unknown): McpServerConfigInput {
  const parsed = McpServerConfigInput.safeParse(input);
  if (!parsed.success) throw invalid();
  const config = parsed.data;
  const transport = config.transport;
  if (transport.kind === "http") {
    const url = checkEgress(transport.url, { allowedHosts: transport.allowedHosts, dataPolicy: "cloud_allowed" });
    if (url.hash || (!transport.allowLoopback && isLoopbackHost(url.hostname))) {
      throw new DomainError("EGRESS_DENIED", "MCP URL has a fragment or lacks explicit loopback authorization");
    }
  } else {
    if (!executable(transport.argv[0]!)) throw invalid();
    for (const name of Object.keys(transport.env)) {
      if (SECRET_ENV.test(name) || LOADER_ENV.test(name) || Object.hasOwn(transport.secretEnv, name)) throw invalid();
    }
    for (const name of Object.keys(transport.secretEnv)) if (LOADER_ENV.test(name)) throw invalid();
  }
  return config;
}

/** Common Claude/VS Code import shapes, with no interpolation, shell parsing or config execution. */
export function previewMcpImport(sourcePath: string, content: string, uuid: () => string): McpResult<"mcp.import.preview"> {
  const result: McpResult<"mcp.import.preview"> = { items: [], errors: [] };
  if (!sourcePath || sourcePath.length > 1024 || content.includes("\0") || new TextEncoder().encode(content).byteLength > 256 * 1024) {
    result.errors.push("MCP import exceeds its input budget or has an invalid source label"); return result;
  }
  let root: unknown;
  try { root = JSON.parse(content); } catch { result.errors.push("MCP import is not valid JSON"); return result; }
  if (!record(root)) { result.errors.push("MCP import must contain a server object"); return result; }
  const servers = root["mcpServers"] ?? root["servers"];
  if (!record(servers) || Object.keys(servers).length > 64) { result.errors.push("MCP import requires at most 64 server entries"); return result; }
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const [label, entry] of Object.entries(servers)) {
    try {
      if (!record(entry)) throw invalid();
      const warnings: string[] = ["Preview only: disabled until you explicitly add and connect this server"];
      const name = label.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
      if (!name || names.has(name)) throw invalid();
      let transport: McpTransportConfig;
      if (typeof entry["url"] === "string") {
        const url = new URL(entry["url"]);
        if (isLoopbackHost(url.hostname)) throw new DomainError("EGRESS_DENIED", "loopback imports require explicit manual configuration");
        transport = { kind: "http", url: url.href, allowedHosts: [url.hostname], allowLoopback: false, auth: { kind: "none" } };
        if (entry["headers"] !== undefined || entry["auth"] !== undefined) warnings.push("Imported authentication was omitted; configure MCP credentials in SecretStorage before connecting");
      } else {
        if (typeof entry["command"] !== "string" || (entry["args"] !== undefined && (!Array.isArray(entry["args"]) || !entry["args"].every(a => typeof a === "string")))) throw invalid();
        const env: Record<string, string> = {};
        let secretsOmitted = false;
        if (entry["env"] !== undefined) {
          if (!record(entry["env"])) throw invalid();
          for (const [key, value] of Object.entries(entry["env"])) {
            if (typeof value !== "string") throw invalid();
            if (SECRET_ENV.test(key) || LOADER_ENV.test(key)) { secretsOmitted = true; continue; }
            // No ${...} interpolation; values requiring expansion must be explicitly configured.
            if (value.includes("${")) { secretsOmitted = true; continue; }
            env[key] = value;
          }
        }
        if (secretsOmitted) warnings.push("Inline secrets, loader settings or interpolated environment values were omitted; configure credential references explicitly");
        warnings.push("No interpreter mounts or workspace access were imported; every local launch requires separate approval");
        transport = { kind: "stdio", argv: [entry["command"], ...((entry["args"] ?? []) as string[])], env, secretEnv: {}, mounts: [], workspaceAccess: "none" };
      }
      if (Object.keys(entry).some(k => !["url", "command", "args", "env", "headers", "auth", "type"].includes(k))) {
        warnings.push("Unsupported import fields were omitted");
      }
      const id = uuid();
      if (ids.has(id)) throw invalid();
      const server = validateMcpServerInput({ id, name, label, source: "imported", enabled: false, transport });
      names.add(name); ids.add(id);
      result.items.push({ server, warnings });
    } catch {
      // Never echo names, values, URLs, headers or parser diagnostics from a failed import.
      if (result.errors.length < 16) result.errors.push("An MCP entry was skipped: invalid/unsafe configuration, duplicate identity, or explicit loopback setup required");
    }
  }
  return result;
}
