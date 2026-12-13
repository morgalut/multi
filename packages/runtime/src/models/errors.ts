import type { ErrorCode } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";

/**
 * A DomainError raised on the provider path that says whether a retry is safe. Only failures that
 * happened before any output and are transient (connect failure, 429, 5xx) are `retryable`.
 */
export class ProviderError extends DomainError {
  constructor(
    code: ErrorCode,
    message: string,
    public readonly retryable: boolean = false,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(code, message);
    this.name = "ProviderError";
  }
}

export function isRetryable(e: unknown): e is ProviderError {
  return e instanceof ProviderError && e.retryable;
}
