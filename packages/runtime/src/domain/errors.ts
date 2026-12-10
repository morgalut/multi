import type { ErrorCode } from "@agent-studio/contracts";

/** Deterministic domain/application failure carrying a stable contract error code. */
export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

export function isDomainError(e: unknown): e is DomainError {
  return e instanceof DomainError;
}
