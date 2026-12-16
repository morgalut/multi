/** Bounded direct-model tool loop. It has no native, network, credential-resolution or DB port. */
import type { ErrorCode, Session, Usage } from "@agent-studio/contracts";
import { DomainError, isDomainError } from "../domain/errors.js";
import type { RuntimeToolGateway } from "../mcp/ports.js";
import type { ChatMessage } from "../models/types.js";
import type { GatewayEvent, GatewayOutcome, GatewayRunInput, ModelGateway, ValidatedToolRequest } from "../models/gateway.js";

export const MODEL_TOOL_LIMITS = Object.freeze({ rounds: 8, callsPerRound: 4, contextBytes: 48 * 1024, totalOutputTokens: 16_384, totalOutputChars: 200_000 });
interface ToolLoopInput extends Omit<GatewayRunInput, "tools"> {
  readonly gateway: ModelGateway;
  readonly tools: RuntimeToolGateway;
  readonly session: Session;
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly emit: (event: GatewayEvent) => void;
}
/** Room kept for tool results inside the fixed context bound. */
const RESULT_RESERVE = 8 * 1024;
/** Drop the oldest whole turns when tools are connected; system messages and the newest request always stay. */
export function fitHistory(messages: ChatMessage[], toolBytes: number): void {
  const size = () => new TextEncoder().encode(JSON.stringify(messages)).byteLength + toolBytes;
  while (size() > MODEL_TOOL_LIMITS.contextBytes - RESULT_RESERVE) {
    const first = messages.findIndex(m => m.role !== "system"), last = messages.findLastIndex(m => m.role === "user");
    if (first < 0 || first >= last) return;
    let end = first + 1; while (end < last && messages[end]!.role !== "user" && messages[end]!.role !== "system") end++;
    messages.splice(first, end - first);
  }
}
const sum = (a: number | null, b: number | null): number | null => a === null || b === null || !Number.isSafeInteger(a + b) ? null : a + b;

export async function runModelToolLoop(input: ToolLoopInput): Promise<GatewayOutcome> {
  const messages: ChatMessage[] = [...input.messages];
  fitHistory(messages, new TextEncoder().encode(JSON.stringify(input.tools.definitions(input.session))).byteLength);
  let primary = input.primary;
  let usedFallback = false;
  let usage: Usage | undefined;
  let outputChars = 0;
  let remaining = MODEL_TOOL_LIMITS.totalOutputTokens;
  let last: GatewayOutcome | undefined;
  const failed = (code: ErrorCode, message: string): GatewayOutcome => ({
    kind: "failed", code, message: input.gateway.scrub(message), finishReason: "error", target: primary,
    usedFallback, outputChars, usage: usage ?? { inputTokens: null, outputTokens: null, costMicroUsd: null, billing: primary.connection.billing },
  });
  const cancelled = (): GatewayOutcome => ({ ...failed("CANCELLED", "model/tool run cancelled"), kind: "cancelled", finishReason: "cancelled" });

  for (let round = 0; round <= MODEL_TOOL_LIMITS.rounds; round++) {
    if (input.signal.aborted) return cancelled();
    const tools = input.tools.definitions(input.session);
    const contextBytes = new TextEncoder().encode(JSON.stringify({ messages, tools })).byteLength;
    if (contextBytes > MODEL_TOOL_LIMITS.contextBytes || remaining < 1) return failed("BUDGET_EXCEEDED", "model/tool context or output-token budget exhausted");
    const calls: ValidatedToolRequest[] = [];
    const seen = new Set<string>();
    let assistant = "";
    let invalidRound = false;
    const cap = Math.min(remaining, input.gateway.limits.maxOutputTokens, primary.info?.capabilities.maxOutputTokens ?? Number.MAX_SAFE_INTEGER);
    const result = await input.gateway.run({ primary, fallback: usedFallback ? null : input.fallback, messages, tools, maxOutputTokens: cap }, input.signal, event => {
      if (event.type === "text") {
        if (outputChars + event.text.length > MODEL_TOOL_LIMITS.totalOutputChars) throw new DomainError("BUDGET_EXCEEDED", "model/tool output character limit exceeded");
        outputChars += event.text.length; assistant += event.text; input.emit(event);
      } else if (event.type === "tool_request") {
        if (calls.length >= MODEL_TOOL_LIMITS.callsPerRound) throw new DomainError("BUDGET_EXCEEDED", "model requested too many tools in one round");
        if (!event.valid || event.toolCallId.length > 240 || !event.toolCallId || seen.has(event.toolCallId)
          || !tools.some(t => t.name === event.name)) invalidRound = true;
        seen.add(event.toolCallId); calls.push(event);
        input.emit({ ...event, toolCallId: `${round + 1}:${event.toolCallId}` });
      } else input.emit(event);
    });
    primary = result.target; usedFallback ||= result.usedFallback;
    usage = usage === undefined ? result.usage : {
      inputTokens: sum(usage.inputTokens, result.usage.inputTokens), outputTokens: sum(usage.outputTokens, result.usage.outputTokens),
      costMicroUsd: sum(usage.costMicroUsd, result.usage.costMicroUsd), billing: usage.billing === result.usage.billing ? usage.billing : "unknown",
    };
    // Unknown usage consumes the full reservation, never zero. Known reports cannot exceed the
    // request allowance; larger reports exhaust the remaining budget rather than widening it.
    remaining -= result.usage.outputTokens ?? cap;
    last = { ...result, usedFallback, usage, outputChars };
    if (result.kind !== "finished" || result.finishReason !== "tool_calls") return last;
    if (input.signal.aborted) return cancelled();
    if (remaining < 1) return failed("BUDGET_EXCEEDED", "model/tool token budget exhausted before tool dispatch");
    if (round === MODEL_TOOL_LIMITS.rounds) return failed("BUDGET_EXCEEDED", "model tool-round limit reached");
    if (invalidRound || calls.length === 0) return failed("INVALID_MESSAGE", "model tool round has invalid, repeated or unavailable calls; none were dispatched");
    messages.push({ role: "assistant", content: assistant, toolCalls: calls.map(c => ({
      id: c.toolCallId, name: c.name, argumentsJson: c.argumentsJson,
      ...(c.providerContext ? { providerContext: c.providerContext } : {}),
    })) });
    for (const call of calls) {
      if (input.signal.aborted) return cancelled();
      try {
        const result = await input.tools.call(input.session, input.runId, `${round + 1}:${call.toolCallId}`,
          call.name, call.argumentsJson, input.signal);
        if (result.outcome === "unknown") return failed("UNKNOWN_OUTCOME", "remote tool outcome is unknown; no model continuation or automatic retry");
        if (result.outcome === "cancelled" || input.signal.aborted) return cancelled();
        const content = Array.from(input.gateway.vault.redactKnown(result.content)).slice(0, 8192).join("");
        messages.push({ role: "tool", toolCallId: call.toolCallId, name: call.name, content, isError: result.isError });
      } catch (error) {
        if (input.signal.aborted) return cancelled();
        return failed(isDomainError(error) ? error.code : "UNKNOWN_OUTCOME", "tool dispatch failed; no automatic retry");
      }
    }
  }
  return last ?? failed("BUDGET_EXCEEDED", "model/tool loop could not start");
}
