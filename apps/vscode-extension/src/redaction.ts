/**
 * Redaction guard for everything the extension writes to its output channel or shows in notifications
 * (DESIGN §5 "redacted diagnostics"). Pure: no vscode import.
 *
 * Two layers:
 * 1. Exact known secrets. The credential vault registers every API key it reads from or writes to
 *    SecretStorage, so a key is removed even if some other component echoes it verbatim.
 * 2. Credential-shaped patterns (Authorization headers, `api_key=` style fields, common key prefixes), for
 *    keys the extension never saw (for example one quoted back in a provider error).
 */

export const REDACTED = "[REDACTED]";

/** Secrets shorter than this are not matched literally (too many false positives); patterns still apply. */
const MIN_LITERAL = 6;

const PATTERNS: readonly RegExp[] = [
  // Authorization: Bearer <token> / Basic <token>
  /\b(authorization["']?\s*[:=]\s*["']?)(?:bearer|basic|token)?\s*[^\s"',;}]+/gi,
  /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  // x-api-key / x-goog-api-key / api_key / apikey / api-key / key= in headers, JSON or query strings
  /\b((?:x-goog-api-key|x-api-key|api[_-]?key|access[_-]?token|secret|password)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi,
  /([?&]key=)[^\s&"']+/gi,
  // A secret passed as its own argument: --password hunter2, or ["--password","hunter2"]
  /(--?(?:password|passwd|secret|token|api[_-]?key|access[_-]?token)\\?["']?(?:\s*,\s*|\s+)\\?["']?)[^\s"'\\,;}\]]+/gi,
  // Common provider key shapes
  /\b(sk-(?:ant-|or-|proj-)?)[A-Za-z0-9_-]{8,}/g,
  /\b(AIza)[A-Za-z0-9_-]{20,}/g,
  /\b(AQ\.)[A-Za-z0-9_-]{20,}/g,
];

export class Redactor {
  private readonly secrets = new Set<string>();

  /** Registers a secret value to be removed from every later redact() call. */
  add(secret: string): void {
    if (secret.length >= MIN_LITERAL) this.secrets.add(secret);
  }

  forget(secret: string): void {
    this.secrets.delete(secret);
  }

  redact(text: string): string {
    let out = this.known(text);
    for (const re of PATTERNS) out = out.replace(re, (_m, prefix: string) => `${prefix}${REDACTED}`);
    return out;
  }

  /** Redacts every string inside a record before serialization, so a pattern never splits a JSON escape. */
  redactValue(value: unknown): unknown {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map(item => this.redactValue(item));
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /^(?:password|secret|api[_-]?key|access[_-]?token|authorization)$/i.test(key) && typeof item === "string" ? REDACTED : this.redactValue(item)]));
    return value;
  }

  /** Registered secrets only; safe on serialized JSON. */
  known(text: string): string {
    let out = text;
    // Longest first so a secret that contains another is removed whole.
    for (const s of [...this.secrets].sort((a, b) => b.length - a.length)) {
      if (out.includes(s)) out = out.split(s).join(REDACTED);
      // JSON.stringify may have escaped the secret (quotes, backslashes, control characters).
      const escaped = JSON.stringify(s).slice(1, -1);
      if (escaped !== s && out.includes(escaped)) out = out.split(escaped).join(REDACTED);
    }
    return out;
  }
}
