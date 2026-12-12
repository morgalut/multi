import type { McpApprovalReceipt, McpLaunchRequest, McpToolCallRequest, McpServerConfig, Session, ToolClassification } from "@agent-studio/contracts";
import type { ToolSpec } from "../models/types.js";

/**
 * Stage 04 ports between the runtime MCP host and the native safety broker (ADR 0013).
 * The broker is authoritative: it validates requests, issues single-use receipts after an explicit
 * user decision, consumes them atomically and journals every decision and dispatch.
 */

/** Byte channel to a sandboxed STDIO server (newline-delimited JSON-RPC per the MCP stdio transport). */
export interface StdioChannel {
  write(bytes: Uint8Array): Promise<void>;
  /** Called with stdout bytes in order. stderr is captured by the broker (bounded) and not relayed as protocol data. */
  onData(listener: (bytes: Uint8Array) => void): void;
  /** Called once when the sandboxed process exits or the relay closes. */
  onExit(listener: (info: { code: number | null; signal: string | null; stderrTail: string }) => void): void;
  /** Stops the server (whole sandboxed tree) and closes the relay. Idempotent. */
  close(): Promise<void>;
}

export interface McpLaunchAuthority {
  /** Validates the request and returns its digest. A launch always requires approval. */
  assessLaunch(request: McpLaunchRequest): Promise<{ requestDigest: string }>;
  /** Records the user's decision; returns a receipt only for "approve" on a matching digest. */
  decideLaunch(request: McpLaunchRequest, shownDigest: string, decision: "approve" | "deny"): Promise<McpApprovalReceipt | null>;
  /**
   * Consumes the receipt and starts the server in the native sandbox (network denied, exact env,
   * approved read-only mounts, optional read-only workspace snapshot, seccomp, limits).
   * `secretEnv` values are delivered here, never journaled.
   */
  launch(request: McpLaunchRequest, token: string, secretEnv: Readonly<Record<string, string>>): Promise<StdioChannel>;
}

export interface McpDispatchAuthority {
  /**
   * Deterministic policy decision for a tool call:
   * - "deny": not allowed in this mode (PLAN/REVIEWER reject anything not classified read_only);
   * - "allow": classified read_only, schema hash current, mode/policy permit without a prompt;
   * - "approval_required": everything else (unknown or mutating) — never blanket-allowed.
   */
  assessToolCall(request: McpToolCallRequest): Promise<{ requestDigest: string; decision: "allow" | "deny" | "approval_required"; reason: string }>;
  decideToolCall(request: McpToolCallRequest, shownDigest: string, decision: "approve" | "deny"): Promise<McpApprovalReceipt | null>;
  /**
   * Must be called immediately before dispatch. Consumes the receipt (null only when assess said
   * "allow") and journals the dispatch. Throws DomainError (POLICY_DENIED / APPROVAL_REQUIRED / STALE_BASE) otherwise.
   */
  authorizeDispatch(request: McpToolCallRequest, token: string | null): Promise<void>;
  /** Journals the observed outcome (ok/error/unknown/cancelled) for the dispatched call. */
  recordOutcome(request: McpToolCallRequest, outcome: "ok" | "error" | "unknown" | "cancelled"): Promise<void>;
}

/** Private trusted discovery/UI port; never passed to models, SDK servers or tool-result handlers. */
export interface McpToolPolicyAuthority {
  registerTool(serverId: string, namespacedToolId: string, schemaHash: string): Promise<void>;
  classifyTool(serverId: string, namespacedToolId: string, schemaHash: string, classification: ToolClassification): Promise<void>;
  /** Disconnect/removal/config/auth changes revoke the server's classifications and pending approvals. */
  removeServer(serverId: string): Promise<void>;
}

/** Durable configuration and audited user-policy inputs. Uses the runtime's sole SQLite owner.
 * It is not a policy decision engine: actual dispatch always revalidates with the native broker.
 */
export interface McpRepository {
  listServers(): McpServerConfig[];
  getServer(id: string): McpServerConfig | undefined;
  upsertServer(server: McpServerConfig): void;
  removeServer(id: string): boolean;
  clearClassifications(serverId: string): void;
  syncTool(serverId: string, toolId: string, schemaHash: string, configDigest: string): ToolClassification;
  classifyTool(serverId: string, toolId: string, schemaHash: string, configDigest: string, classification: ToolClassification): void;
}

export interface McpToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly outcome: "ok" | "error" | "unknown" | "denied" | "cancelled";
}

/** The model loop receives only this dispatch port, never native receipts, launch or policy setters. */
export interface RuntimeToolGateway {
  definitions(session: Session): readonly ToolSpec[];
  call(session: Session, runId: string, toolCallId: string, name: string, argumentsJson: string, signal: AbortSignal): Promise<McpToolResult>;
}
