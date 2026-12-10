/** Wire protocol constants (ADR 0003). Frozen: changes require a new protocol version. */
export const PROTOCOL_NAME = "agentstudio.rpc" as const;
/** Versions this build supports, highest preferred. */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [1];
/** Max frame body size in bytes, enforced on the length header before reading the body. */
export const MAX_FRAME_BYTES = 64 * 1024;
/** Frame header: unsigned 32-bit big-endian body length. */
export const FRAME_HEADER_BYTES = 4;
export const HANDSHAKE_TIMEOUT_MS = 5_000;
