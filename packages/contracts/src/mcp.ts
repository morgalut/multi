import { z } from "zod";
import { Uuid, UtcTimestamp } from "./entities.js";
import { Mode } from "./modes.js";

/**
 * Stage 04 MCP host contracts (DESIGN §7 MCP, ADR 0013). Additive: carried by runtime protocol v4
 * (= v3 + MCP methods) and native safety methods registered alongside the v2 broker methods.
 * Server-provided text (names, descriptions, schemas, annotations, results) is untrusted data.
 */

export const MCP_PROTOCOL_VERSION = 4 as const;

const encoder = new TextEncoder();
function bounded(maxBytes: number) {
  return z.string().max(maxBytes).refine(
    (v) => !v.includes("\0") && !/[\uD800-\uDFFF]/u.test(v) && encoder.encode(v).byteLength <= maxBytes,
    { message: `Expected valid Unicode without NUL, at most ${maxBytes} UTF-8 bytes` },
  );
}
const Hex32 = z.string().regex(/^[0-9a-f]{64}$/);
const UnixMillis = z.number().int().positive();
const CredentialRef = z.string().regex(/^agentStudio\.credential\.[0-9a-f-]{36}$/);
const HostName = z.string().min(1).max(253).regex(/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/);

/** Server slug used in namespaced tool ids: provider-safe and short. */
export const McpServerName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,23}$/);
/** Provider-safe namespaced tool id: `mcp__<server>__<tool>` (tool part sanitized; ≤ 64 chars). */
export const McpNamespacedToolId = z.string().regex(/^mcp__[a-z0-9][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,64}$/).max(64);

export const EnvVarName = z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/);
/** Read-only host bind for a sandboxed STDIO server. Absolute, normalized; the broker re-validates. */
export const McpMount = z.strictObject({
  hostPath: bounded(1024).refine((p) => p.startsWith("/") && !p.split("/").slice(1).some((s) => s === "" || s === "." || s === ".."), { message: "Expected a normalized absolute path" }),
  sandboxPath: bounded(1024).refine((p) => p.startsWith("/") && !p.split("/").slice(1).some((s) => s === "" || s === "." || s === ".."), { message: "Expected a normalized absolute path" }),
});
export type McpMount = z.infer<typeof McpMount>;

export const McpStdioTransport = z.strictObject({
  kind: z.literal("stdio"),
  /** argv[0] is a sandbox path (inside a mount, the minimal runtime, or the workspace snapshot). */
  argv: z.array(bounded(4096)).min(1).max(64),
  /** Literal, non-secret environment (shown verbatim in the launch approval). */
  env: z.record(EnvVarName, bounded(4096)),
  /** Secret environment values resolved from SecretStorage at launch; the approval shows only the refs. */
  secretEnv: z.record(EnvVarName, CredentialRef),
  mounts: z.array(McpMount).max(16),
  /** Whether the server sees a read-only snapshot of the workspace at /work. Network is always denied. */
  workspaceAccess: z.enum(["none", "snapshot_read_only"]),
});
export const McpHttpTransport = z.strictObject({
  kind: z.literal("http"),
  url: bounded(2048),
  allowedHosts: z.array(HostName).min(1).max(8),
  /** Loopback URLs need this explicit user authorization (DESIGN: localhost requires authorization). */
  allowLoopback: z.boolean(),
  auth: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("bearer"), credentialRef: CredentialRef }),
    /** OAuth 2.1 per the MCP authorization spec; tokens are stored under credentialRef in SecretStorage. */
    z.strictObject({ kind: z.literal("oauth"), credentialRef: CredentialRef }),
  ]),
});
export const McpTransportConfig = z.discriminatedUnion("kind", [McpStdioTransport, McpHttpTransport]);
export type McpTransportConfig = z.infer<typeof McpTransportConfig>;

export const McpServerConfig = z.strictObject({
  id: Uuid,
  name: McpServerName,
  label: bounded(128).min(1),
  /** `imported` configs came from a workspace file and were explicitly accepted by the user. */
  source: z.enum(["user", "imported"]),
  transport: McpTransportConfig,
  enabled: z.boolean(),
  createdAt: UtcTimestamp,
});
export type McpServerConfig = z.infer<typeof McpServerConfig>;
export const McpServerConfigInput = McpServerConfig.omit({ createdAt: true });
export type McpServerConfigInput = z.infer<typeof McpServerConfigInput>;

export const McpConnectionState = z.enum(["disconnected", "launch_approval_required", "connecting", "connected", "auth_required", "failed"]);
export const McpServerStatus = z.strictObject({
  serverId: Uuid,
  state: McpConnectionState,
  /** Negotiated MCP protocol version and server-reported identity (untrusted, display only). */
  protocolVersion: bounded(64).nullable(),
  serverInfo: z.strictObject({ name: bounded(256), version: bounded(64) }).nullable(),
  lastError: bounded(1024).nullable(),
});
export type McpServerStatus = z.infer<typeof McpServerStatus>;

/** User classification, valid only for the schema hash it was made against. Server hints never set it. */
export const ToolClassification = z.enum(["unknown", "read_only", "mutating"]);
export type ToolClassification = z.infer<typeof ToolClassification>;

export const McpToolInfo = z.strictObject({
  serverId: Uuid,
  toolName: bounded(256).min(1),
  namespacedId: McpNamespacedToolId,
  title: bounded(256).nullable(),
  description: bounded(4096),
  /** Canonical JSON of the tool's inputSchema (bounded). */
  inputSchemaJson: bounded(32 * 1024),
  /** sha256 over canonical {name, description, inputSchema, annotations, outputSchema}; see ADR 0013 normalization. */
  schemaHash: Hex32,
  /** Server-declared hints (untrusted; displayed, never used for authorization). */
  annotations: z.strictObject({
    readOnlyHint: z.boolean().nullable(), destructiveHint: z.boolean().nullable(),
    idempotentHint: z.boolean().nullable(), openWorldHint: z.boolean().nullable(),
  }),
  classification: ToolClassification,
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;

export const McpResourceInfo = z.strictObject({ serverId: Uuid, uri: bounded(2048), name: bounded(256), mimeType: bounded(128).nullable() });
export const McpPromptInfo = z.strictObject({
  serverId: Uuid, name: bounded(256), description: bounded(4096),
  arguments: z.array(z.strictObject({ name: bounded(128), required: z.boolean() })).max(32),
});

// ---- Native broker actions (canonical JSON with sorted keys; sha256 = request digest) ----

/** Launching a local STDIO server inside the native sandbox. Always requires explicit user approval. */
export const McpLaunchRequest = z.strictObject({
  id: Uuid,
  sessionId: Uuid,
  serverId: Uuid,
  workspaceId: bounded(256).min(1),
  mode: Mode,
  policyVersion: z.number().int().nonnegative(),
  argv: z.array(bounded(4096)).min(1).max(64),
  env: z.record(EnvVarName, bounded(4096)),
  /** Names only; values are delivered to the broker separately at start and never journaled. */
  secretEnvNames: z.array(EnvVarName).max(32),
  mounts: z.array(McpMount).max(16),
  workspaceAccess: z.enum(["none", "snapshot_read_only"]),
  network: z.literal("denied"),
  expiresAt: UnixMillis,
});
export type McpLaunchRequest = z.infer<typeof McpLaunchRequest>;

/** One MCP tools/call. Bound to the exact tool schema and argument bytes. */
export const McpToolCallRequest = z.strictObject({
  id: Uuid,
  sessionId: Uuid,
  runId: Uuid,
  serverId: Uuid,
  namespacedToolId: McpNamespacedToolId,
  schemaHash: Hex32,
  /** sha256 of the canonical JSON arguments object. */
  argumentsDigest: Hex32,
  classification: ToolClassification,
  mode: Mode,
  policyVersion: z.number().int().nonnegative(),
  expiresAt: UnixMillis,
});
export type McpToolCallRequest = z.infer<typeof McpToolCallRequest>;

export const McpApprovalReceipt = z.strictObject({ token: Hex32, requestDigest: Hex32, expiresAt: UnixMillis, singleUse: z.literal(true) });
export type McpApprovalReceipt = z.infer<typeof McpApprovalReceipt>;

/** Private broker methods, additive to native v2. Never exposed directly to models or MCP servers.
 * Workspace/user/policy are pinned by broker bootstrap. Discovery cannot set a classification;
 * only a separate explicit user decision for the current schema can do so.
 */
const NativeToolIdentity = z.strictObject({ serverId: Uuid, namespacedToolId: McpNamespacedToolId, schemaHash: Hex32 });
const NativeAck = z.strictObject({ recorded: z.literal(true) });
export const McpNativeMethods = {
  "mcp.launch.assess": { params: z.strictObject({ request: McpLaunchRequest }), result: z.strictObject({ requestDigest: Hex32 }) },
  "mcp.launch.decide": { params: z.strictObject({ request: McpLaunchRequest, shownDigest: Hex32, decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ receipt: McpApprovalReceipt.nullable() }) },
  "mcp.launch.start": { params: z.strictObject({ request: McpLaunchRequest, token: Hex32, secretEnv: z.record(EnvVarName, bounded(4096)) }), result: z.strictObject({ channelId: Uuid }) },
  "mcp.stdio.write": { params: z.strictObject({ channelId: Uuid, hex: z.string().max(32768).regex(/^(?:[a-f0-9]{2})*$/) }), result: z.strictObject({ written: z.literal(true) }) },
  "mcp.stdio.poll": { params: z.strictObject({ channelId: Uuid }), result: z.strictObject({ hex: z.string().max(32768).regex(/^(?:[a-f0-9]{2})*$/), done: z.boolean(), code: z.number().int().nullable(), stderrTail: bounded(1024) }) },
  "mcp.stdio.close": { params: z.strictObject({ channelId: Uuid }), result: z.strictObject({ closed: z.literal(true) }) },
  "mcp.tool.register": { params: NativeToolIdentity, result: NativeAck },
  "mcp.tool.classify": { params: NativeToolIdentity.extend({ classification: ToolClassification }), result: NativeAck },
  "mcp.server.remove": { params: z.strictObject({ serverId: Uuid }), result: NativeAck },
  "mcp.assess": {
    params: z.strictObject({ request: McpToolCallRequest }),
    result: z.strictObject({ requestDigest: Hex32, decision: z.enum(["allow", "deny", "approval_required"]), reason: bounded(1024) }),
  },
  "mcp.decide": {
    params: z.strictObject({ request: McpToolCallRequest, shownDigest: Hex32, decision: z.enum(["approve", "deny"]) }),
    result: z.strictObject({ receipt: McpApprovalReceipt.nullable() }),
  },
  "mcp.dispatch": {
    params: z.strictObject({ request: McpToolCallRequest, token: Hex32.nullable() }),
    result: z.strictObject({ authorized: z.literal(true) }),
  },
  "mcp.outcome": {
    params: z.strictObject({ request: McpToolCallRequest, outcome: z.enum(["ok", "error", "unknown", "cancelled"]) }),
    result: NativeAck,
  },
} as const;
export type McpNativeMethod = keyof typeof McpNativeMethods;
export type McpNativeParams<M extends McpNativeMethod> = z.infer<(typeof McpNativeMethods)[M]["params"]>;
export type McpNativeResult<M extends McpNativeMethod> = z.infer<(typeof McpNativeMethods)[M]["result"]>;

/** Canonical bytes (sorted keys at every level, no whitespace) used for digests on both sides. */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

export const McpToolCallOutcome = z.enum(["ok", "error", "unknown", "cancelled", "denied"]);

// ---- Runtime protocol v4 methods (additive) ----
const ImportPreviewItem = z.strictObject({
  server: McpServerConfigInput,
  /** Why the import needs attention (e.g. secrets inlined, unsupported fields dropped). */
  warnings: z.array(bounded(512)).max(16),
});

export const McpRuntimeMethods = {
  "mcp.servers.list": { params: z.strictObject({}), result: z.array(McpServerConfig).max(64) },
  "mcp.servers.upsert": { params: z.strictObject({ server: McpServerConfigInput }), result: McpServerConfig },
  "mcp.servers.remove": { params: z.strictObject({ serverId: Uuid }), result: z.strictObject({ removed: z.boolean() }) },
  "mcp.status.list": { params: z.strictObject({}), result: z.array(McpServerStatus).max(64) },
  /**
   * Parses a workspace MCP config file (content read by the extension) into a preview. Never launches,
   * never connects, never stores. The user imports chosen entries with mcp.servers.upsert.
   */
  "mcp.import.preview": { params: z.strictObject({ sourcePath: bounded(1024), content: bounded(256 * 1024) }), result: z.strictObject({ items: z.array(ImportPreviewItem).max(64), errors: z.array(bounded(512)).max(16) }) },
  /** For STDIO: returns the launch request to show; for HTTP: connects (state may become auth_required). */
  "mcp.connect": { params: z.strictObject({ serverId: Uuid, sessionId: Uuid }), result: z.strictObject({ status: McpServerStatus, launch: z.strictObject({ request: McpLaunchRequest, requestDigest: Hex32 }).nullable() }) },
  "mcp.launch.decide": { params: z.strictObject({ request: McpLaunchRequest, shownDigest: Hex32, decision: z.enum(["approve", "deny"]) }), result: McpServerStatus },
  "mcp.disconnect": { params: z.strictObject({ serverId: Uuid }), result: McpServerStatus },
  /** Secret for bearer auth, secret env, or the OAuth token set (JSON) — memory only, never logged. */
  "mcp.credentials.provide": { params: z.strictObject({ serverId: Uuid, credentialRef: CredentialRef, secret: z.string().min(1).max(16384) }), result: z.strictObject({ accepted: z.literal(true) }) },
  /** Completes OAuth after the browser redirect; returns the token set for the extension to store in SecretStorage. */
  "mcp.oauth.begin": { params: z.strictObject({ serverId: Uuid, sessionId: Uuid, redirectUrl: bounded(4096) }), result: z.strictObject({ authorizationUrl: bounded(4096) }) },
  "mcp.oauth.refresh": { params: z.strictObject({ serverId: Uuid, sessionId: Uuid, redirectUrl: bounded(4096) }), result: z.strictObject({ status: McpServerStatus, tokenSet: bounded(16384) }) },
  "mcp.oauth.complete": { params: z.strictObject({ serverId: Uuid, callbackUrl: bounded(4096) }), result: z.strictObject({ status: McpServerStatus, tokenSet: z.string().max(16384) }) },
  "mcp.tools.list": { params: z.strictObject({ serverId: Uuid.nullable() }), result: z.array(McpToolInfo).max(2000) },
  "mcp.resources.list": { params: z.strictObject({ serverId: Uuid.nullable() }), result: z.array(McpResourceInfo).max(2000) },
  "mcp.prompts.list": { params: z.strictObject({ serverId: Uuid.nullable() }), result: z.array(McpPromptInfo).max(2000) },
  "mcp.tools.classify": { params: z.strictObject({ serverId: Uuid, toolName: bounded(256).min(1), schemaHash: Hex32, classification: ToolClassification }), result: McpToolInfo },
  /** Answers a pending tool call (event mcp.tool_call_pending). The broker issues/consumes the receipt. */
  "mcp.toolcall.decide": { params: z.strictObject({ request: McpToolCallRequest, shownDigest: Hex32, decision: z.enum(["approve", "deny"]) }), result: z.strictObject({ accepted: z.boolean() }) },
} as const;
export type McpRuntimeMethod = keyof typeof McpRuntimeMethods;
export type McpParams<M extends McpRuntimeMethod> = z.infer<(typeof McpRuntimeMethods)[M]["params"]>;
export type McpResult<M extends McpRuntimeMethod> = z.infer<(typeof McpRuntimeMethods)[M]["result"]>;
