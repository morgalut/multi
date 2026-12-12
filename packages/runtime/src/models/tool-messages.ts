/** Pure request serialization; these helpers cannot execute tools or resolve credentials.
 * Formats verified against the providers' function/tool calling docs on 2026-12-09:
 * https://developers.openai.com/api/docs/guides/function-calling
 * https://docs.ollama.com/capabilities/tool-calling
 * https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls
 * https://aistudio.google.com/api-reference/generate-content
 */
import { DomainError } from "../domain/errors.js";
import type { ChatMessage, ToolSpec } from "./types.js";

function args(json: string): Record<string, unknown> {
  if (new TextEncoder().encode(json).byteLength > 8192) throw new DomainError("INVALID_MESSAGE", "tool argument history exceeds its budget");
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new DomainError("INVALID_MESSAGE", "tool argument history is invalid JSON"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new DomainError("INVALID_MESSAGE", "tool argument history is not a JSON object");
  return value as Record<string, unknown>;
}

export function functionTools(tools: readonly ToolSpec[] | undefined): unknown[] | undefined {
  return tools?.length ? tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })) : undefined;
}

export function openAiMessages(messages: readonly ChatMessage[]): unknown[] {
  return messages.map(m => {
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    if (m.role === "assistant" && m.toolCalls?.length) {
      return { role: m.role, content: m.content, tool_calls: m.toolCalls.map(t => {
        args(t.argumentsJson);
        return { id: t.id, type: "function", function: { name: t.name, arguments: t.argumentsJson } };
      }) };
    }
    return { role: m.role, content: m.content };
  });
}

export function ollamaMessages(messages: readonly ChatMessage[]): unknown[] {
  return messages.map(m => {
    if (m.role === "tool") return { role: "tool", tool_name: m.name, content: m.content };
    if (m.role === "assistant" && m.toolCalls?.length) return { role: m.role, content: m.content,
      tool_calls: m.toolCalls.map(t => ({ function: { name: t.name, arguments: args(t.argumentsJson) } })) };
    return { role: m.role, content: m.content };
  });
}

export function anthropicMessages(messages: readonly ChatMessage[]): unknown[] {
  const output: Array<{ role: string; content: string | unknown[] }> = [];
  let previousWasTool = false;
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      const block = { type: "tool_result", tool_use_id: m.toolCallId, content: m.content, is_error: m.isError };
      if (previousWasTool) (output.at(-1)!.content as unknown[]).push(block);
      else output.push({ role: "user", content: [block] });
    } else if (m.role === "assistant" && m.toolCalls?.length) {
      output.push({ role: "assistant", content: [
        ...(m.content ? [{ type: "text", text: m.content }] : []),
        ...m.toolCalls.map(t => ({ type: "tool_use", id: t.id, name: t.name, input: args(t.argumentsJson) })),
      ] });
    } else output.push({ role: m.role, content: m.content });
    previousWasTool = m.role === "tool";
  }
  return output;
}

export function geminiContents(messages: readonly ChatMessage[], connectionId?: string, modelId?: string): unknown[] {
  const output: Array<{ role: string; parts: unknown[] }> = [];
  let previousWasTool = false;
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      const part = { functionResponse: { id: m.toolCallId, name: m.name, response: m.isError ? { error: m.content } : { result: m.content } } };
      if (previousWasTool) output.at(-1)!.parts.push(part);
      else output.push({ role: "user", parts: [part] });
    } else if (m.role === "assistant" && m.toolCalls?.length) {
      output.push({ role: "model", parts: [
        ...(m.content ? [{ text: m.content }] : []),
        ...m.toolCalls.map(t => {
          const context = t.providerContext;
          if (context && (context.kind !== "gemini" || context.connectionId !== connectionId || context.modelId !== modelId
            || !/^[\x21-\x7e]{1,8192}$/.test(context.thoughtSignature))) {
            throw new DomainError("CAPABILITY_UNSUPPORTED", "Gemini replay context does not match the pinned connection/model");
          }
          return { functionCall: { id: t.id, name: t.name, args: args(t.argumentsJson) },
            ...(context ? { thoughtSignature: context.thoughtSignature } : {}) };
        }),
      ] });
    } else output.push({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] });
    previousWasTool = m.role === "tool";
  }
  return output;
}
