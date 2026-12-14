import { DomainError } from "../domain/errors.js";

export const REDACTED = "[REDACTED]";

/**
 * Generic key-shaped material redacted from diagnostics even when the secret is unknown to the vault.
 * Applied to provider-derived *messages* (errors, diagnostics) — not to model text output, where code
 * samples legitimately contain such shapes (model text gets exact known-secret redaction only).
 */
const BEARER = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;
const KEY_SHAPES = /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[A-Za-z0-9_-]{20,})/g;
const QUERY_SECRET = /\b((?:api[_-]?key|access[_-]?token|token|key|secret|password)=)[^&\s"']+/gi;
const JSON_SECRET = /("(?:api[_-]?key|x-api-key|x-goog-api-key|authorization|access_token|secret|password)"\s*:\s*")[^"]*(")/gi;

/** Secrets must be header-safe printable ASCII (no whitespace/control chars => no header injection). */
const SECRET_SHAPE = /^[\x21-\x7e]+$/;

export function redactPatterns(text: string): string {
  return text
    .replace(BEARER, REDACTED)
    .replace(KEY_SHAPES, REDACTED)
    .replace(QUERY_SECRET, (_m, name: string) => `${name}${REDACTED}`)
    .replace(JSON_SECRET, (_m, head: string, tail: string) => `${head}${REDACTED}${tail}`);
}

/**
 * In-memory credential store (connectionId -> secret) for the life of the worker process (ADR 0012).
 * Never persisted, logged or echoed. Remembers every secret it has held so redaction keeps working after
 * a secret is cleared or rotated.
 */
export class CredentialVault {
  private readonly secrets = new Map<string, string>();
  private readonly known = new Set<string>();

  provide(connectionId: string, secret: string): void {
    // The message deliberately does not include the value.
    if (!SECRET_SHAPE.test(secret)) throw new DomainError("INVALID_MESSAGE", "credential contains characters that are not allowed");
    this.secrets.set(connectionId, secret);
    this.known.add(secret);
  }

  get(connectionId: string): string | undefined {
    return this.secrets.get(connectionId);
  }

  has(connectionId: string): boolean {
    return this.secrets.has(connectionId);
  }

  clear(connectionId: string): boolean {
    return this.secrets.delete(connectionId);
  }

  /** Known secrets, then generic key patterns, replaced with [REDACTED]. For diagnostics. */
  redact(text: string): string {
    return redactPatterns(this.redactKnown(text));
  }

  /** Exact-match redaction of known secrets only (applied to model output text and tool arguments). */
  redactKnown(text: string): string {
    let out = text;
    // Longest first so a secret that contains another one is removed completely.
    for (const s of [...this.known].sort((a, b) => b.length - a.length)) {
      if (out.includes(s)) out = out.split(s).join(REDACTED);
    }
    return out;
  }
}
