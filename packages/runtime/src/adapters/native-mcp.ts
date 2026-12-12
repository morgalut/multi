/** Trusted dispatch adapter. It neither launches processes nor grants permissions independently. */
import { createHash } from "node:crypto";
import {
  canonicalJson, McpNativeMethods,
  type McpApprovalReceipt, type McpNativeMethod, type McpNativeParams, type McpNativeResult,
  type McpToolCallRequest, type ToolClassification,
} from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { NativeSafetyConnection } from "./native-safety.js";
import type { McpDispatchAuthority, McpToolPolicyAuthority } from "../mcp/ports.js";

type NativePort = Pick<NativeSafetyConnection, "request" | "close">;
const digest = (request: McpToolCallRequest) => createHash("sha256").update(canonicalJson(request)).digest("hex");

/** Shares the workspace's existing private broker connection, receipt engine and journal. */
export class NativeMcpDispatchAuthority implements McpDispatchAuthority, McpToolPolicyAuthority {
  constructor(private readonly native: NativePort) {}

  private invalid(method: McpNativeMethod): never {
    this.native.close();
    throw new DomainError(method === "mcp.assess" ? "PROTOCOL_ERROR" : "UNKNOWN_OUTCOME",
      "native MCP result is invalid; operation was not retried");
  }

  private async invoke<M extends McpNativeMethod>(method: M, params: McpNativeParams<M>): Promise<McpNativeResult<M>> {
    const spec = McpNativeMethods[method];
    const checked = spec.params.safeParse(params);
    if (!checked.success) throw new DomainError("INVALID_MESSAGE", "invalid native MCP request");
    const raw = await this.native.request(method, checked.data);
    const result = spec.result.safeParse(raw);
    if (!result.success) this.invalid(method);
    // M is selected by the same method-map key used for both validation and return type.
    return result.data as McpNativeResult<M>;
  }

  async registerTool(serverId: string, namespacedToolId: string, schemaHash: string): Promise<void> {
    await this.invoke("mcp.tool.register", { serverId, namespacedToolId, schemaHash });
  }

  async classifyTool(serverId: string, namespacedToolId: string, schemaHash: string, classification: ToolClassification): Promise<void> {
    await this.invoke("mcp.tool.classify", { serverId, namespacedToolId, schemaHash, classification });
  }

  async removeServer(serverId: string): Promise<void> { await this.invoke("mcp.server.remove", { serverId }); }

  async assessToolCall(request: McpToolCallRequest): Promise<McpNativeResult<"mcp.assess">> {
    const result = await this.invoke("mcp.assess", { request });
    if (result.requestDigest !== digest(request)) this.invalid("mcp.assess");
    return result;
  }

  async decideToolCall(request: McpToolCallRequest, shownDigest: string, decision: "approve" | "deny"): Promise<McpApprovalReceipt | null> {
    const result = await this.invoke("mcp.decide", { request, shownDigest, decision });
    const receipt = result.receipt;
    if (decision === "deny" && receipt !== null) this.invalid("mcp.decide");
    if (decision === "approve" && (receipt === null || receipt.requestDigest !== digest(request)
      || receipt.requestDigest !== shownDigest || receipt.expiresAt !== request.expiresAt)) this.invalid("mcp.decide");
    return receipt;
  }

  async authorizeDispatch(request: McpToolCallRequest, token: string | null): Promise<void> {
    await this.invoke("mcp.dispatch", { request, token });
  }

  async recordOutcome(request: McpToolCallRequest, outcome: "ok" | "error" | "unknown" | "cancelled"): Promise<void> {
    await this.invoke("mcp.outcome", { request, outcome });
  }
}
