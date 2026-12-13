import { z } from "zod";

/** Stable error codes (DESIGN §3.1) plus protocol-level codes. Append-only. */
export const ErrorCode = z.enum([
  "POLICY_DENIED",
  "APPROVAL_REQUIRED",
  "STALE_BASE",
  "CONFLICT",
  "UNSUPPORTED_ISOLATION",
  "BUDGET_EXCEEDED",
  "UNKNOWN_OUTCOME",
  "PROVIDER_UNAVAILABLE",
  "CANCELLED",
  "INVALID_MESSAGE",
  "PROTOCOL_ERROR",
  "VERSION_MISMATCH",
  "NOT_FOUND",
  "INVALID_TRANSITION",
  "PERSISTENCE_UNAVAILABLE",
  "INTERNAL",
  // Stage 03 (model gateway); append-only.
  "RATE_LIMITED",
  "EGRESS_DENIED",
  "CAPABILITY_UNSUPPORTED",
  "CREDENTIAL_MISSING",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const RpcError = z.strictObject({
  code: ErrorCode,
  message: z.string().max(4096),
});
export type RpcError = z.infer<typeof RpcError>;
