import { z } from "zod";
import { Mode } from "./modes.js";

export const SAFETY_PROTOCOL_VERSION = 2;
const MAX_ACTION_BYTES = 32 * 1024;
const encoder = new TextEncoder();
const UuidV2 = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const Hex32 = z.string().regex(/^[0-9a-f]{64}$/);
const UnixMillis = z.number().int().positive();

function boundedText(maxBytes: number) {
  return z.string().max(maxBytes).refine(
    (value) => !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value) && encoder.encode(value).byteLength <= maxBytes,
    { message: `Expected valid Unicode without NUL and at most ${maxBytes} UTF-8 bytes` },
  );
}

const ScratchCwd = boundedText(1024).refine(
  (value) => value === "." || (!value.includes("\\") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..")),
  { message: "Expected a normalized scratch-relative POSIX directory" },
);

function encodeCanonical(request: object): Uint8Array {
  const sorted = Object.fromEntries(Object.entries(request).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  return encoder.encode(JSON.stringify(sorted));
}

/** The declared command and its approval scope. The native broker independently validates both. */
export const ActionRequestV2 = z.strictObject({
  id: UuidV2,
  sessionId: UuidV2,
  taskId: UuidV2,
  agentId: boundedText(128).min(1),
  modelId: boundedText(256).min(1),
  mode: Mode,
  policyVersion: z.number().int().nonnegative().refine((version) => !Object.is(version, -0), { message: "Expected an unsigned policy version" }),
  workspaceId: boundedText(256).min(1),
  snapshotDigest: Hex32,
  argv: z.array(boundedText(4096)).min(1).max(64).refine((argv) => argv[0] !== "", { message: "Expected an executable in argv[0]" }),
  cwd: ScratchCwd,
  network: z.literal("denied"),
  timeoutMs: z.number().int().min(1).max(60_000),
  maxOutputBytes: z.number().int().min(1).max(1_048_576),
  expiresAt: UnixMillis,
}).refine((request) => encodeCanonical(request).byteLength <= MAX_ACTION_BYTES, { message: "Action exceeds the canonical frame budget" });
export type ActionRequestV2 = z.infer<typeof ActionRequestV2>;

export const ApprovalReceiptV2 = z.strictObject({
  token: Hex32,
  requestDigest: Hex32,
  expiresAt: UnixMillis,
  singleUse: z.literal(true),
});
export type ApprovalReceiptV2 = z.infer<typeof ApprovalReceiptV2>;

/** The v2 action digest hashes these bytes with SHA-256. All object keys are ASCII and sorted. */
export function canonicalActionRequestV2(input: unknown): Uint8Array {
  return encodeCanonical(ActionRequestV2.parse(input));
}
