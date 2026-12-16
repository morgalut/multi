/** MCP credentials have their own in-memory namespace. Never consult the model-provider vault. */
import type { McpServerConfig } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { CredentialVault, redactPatterns } from "../models/credentials.js";

const invalid = () => new DomainError("INVALID_MESSAGE", "invalid MCP credential or undeclared credential reference");
const headerSafe = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 16384 && /^[\x21-\x7e]+$/.test(value);
const missing = () => new DomainError("CREDENTIAL_MISSING", "MCP credential is unavailable; no provider credential fallback is permitted");

function refs(server: McpServerConfig): string[] {
  const t = server.transport;
  return t.kind === "stdio" ? Object.values(t.secretEnv) : t.auth.kind === "none" ? [] : [t.auth.credentialRef];
}

function tokenSet(raw: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const set = value as Record<string, unknown>;
  if (!headerSafe(set["access_token"]) || set["token_type"] !== "Bearer") throw invalid();
  for (const key of ["refresh_token", "id_token"]) if (set[key] !== undefined && !headerSafe(set[key])) throw invalid();
  return set;
}

export class McpCredentialVault {
  private readonly values = new Map<string, Map<string, string>>();
  private readonly known = new Set<string>();

  private checked(server: McpServerConfig, reference: string, secret: string): string[] {
    if (!refs(server).includes(reference) || !secret || secret.length > 16384 || secret.includes("\0") || /[\uD800-\uDFFF]/u.test(secret)) throw invalid();
    const additions = [secret];
    if (server.transport.kind === "http") {
      if (server.transport.auth.kind === "oauth") {
        const tokens = tokenSet(secret);
        for (const key of ["access_token", "refresh_token", "id_token"]) if (typeof tokens[key] === "string") additions.push(tokens[key]);
      } else if (!headerSafe(secret)) throw invalid();
    }
    if (this.known.size + additions.filter(v => !this.known.has(v)).length > 1024) {
      throw new DomainError("BUDGET_EXCEEDED", "MCP credential rotation limit reached; restart before providing more credentials");
    }
    return additions;
  }

  validate(server: McpServerConfig, reference: string, secret: string): void { this.checked(server, reference, secret); }

  provide(server: McpServerConfig, reference: string, secret: string): void {
    const additions = this.checked(server, reference, secret);
    let scoped = this.values.get(server.id);
    if (!scoped) { scoped = new Map(); this.values.set(server.id, scoped); }
    scoped.set(reference, secret);
    for (const value of additions) this.known.add(value);
  }

  /** Adapter-local vault for the shared egress transport, populated from MCP scope only. */
  httpVault(server: McpServerConfig): CredentialVault {
    if (server.transport.kind !== "http") throw invalid();
    const output = new CredentialVault();
    if (server.transport.auth.kind === "none") return output;
    const raw = this.values.get(server.id)?.get(server.transport.auth.credentialRef);
    if (raw === undefined) throw missing();
    const access = server.transport.auth.kind === "oauth" ? tokenSet(raw)["access_token"] : raw;
    if (!headerSafe(access)) throw invalid();
    output.provide(server.id, access);
    return output;
  }

  secretEnvironment(server: McpServerConfig): Readonly<Record<string, string>> {
    if (server.transport.kind !== "stdio") throw invalid();
    const values = this.values.get(server.id);
    const result: Record<string, string> = {};
    for (const [name, reference] of Object.entries(server.transport.secretEnv)) {
      const value = values?.get(reference);
      if (value === undefined) throw missing();
      result[name] = value;
    }
    return result;
  }

  oauthState(server: McpServerConfig): string | undefined {
    if (server.transport.kind !== "http" || server.transport.auth.kind !== "oauth") throw invalid();
    return this.values.get(server.id)?.get(server.transport.auth.credentialRef);
  }

  clearServer(serverId: string): void { this.values.delete(serverId); }

  redact(text: string): string { return redactPatterns(this.redactKnown(text)); }
  /** Registered values only, without guessing from patterns. */
  redactKnown(text: string): string {
    let result = text;
    for (const value of [...this.known].sort((a, b) => b.length - a.length)) result = result.split(value).join("[REDACTED]");
    return result;
  }
}
