/** Preflight the exact serialized complete messages; the caller retains provider/egress authority. */
import { createHash } from "node:crypto";
import { ProjectContextDispatch, ContextDispatch, type ModelBinding } from "@agent-studio/contracts";
import type { ChatMessage } from "../models/types.js";
import { contextHash } from "./engine.js";
import { DomainError } from "../domain/errors.js";
export function dispatchContext(input: { inferenceId: string; purpose: ContextDispatch["purpose"] | "chat"; referenceId: string; model: ModelBinding; modelDigest: string; messages: readonly ChatMessage[]; packet: unknown; maxInputBytes: number; outputTokens: number; modelContextTokens: number | null }): ContextDispatch | ProjectContextDispatch {
  if (!input.packet || typeof input.packet !== "object" || Array.isArray(input.packet)) throw new DomainError("INVALID_MESSAGE", "context packet must be an object");
  const packet = input.packet as Record<string, unknown>, files = packet["files"];
  if (!Array.isArray(files) || files.length > 16) throw new DomainError("INVALID_MESSAGE", "bounded context file manifest required");
  const citations = files.map(raw => {
    const f = raw as { path: string; hash: string; text: string; startLineOffset?: number; contentHash?: string };
    if (typeof f.text !== "string" || Buffer.byteLength(f.text) > 16384) throw new DomainError("BUDGET_EXCEEDED", "context source exceeds bounded file limit");
    const hash = createHash("sha256").update(f.text).digest("hex"), startLine = f.startLineOffset ?? 0;
    if ((f.contentHash ?? f.hash) !== hash) throw new DomainError("STALE_BASE", "context source content does not bind its captured bytes");
    return { path: f.path, fileHash: f.hash, contentHash: hash, startLine, endLine: startLine + f.text.split("\n").length - 1 };
  });
  const inputBytes = Buffer.byteLength(JSON.stringify(input.messages));
  const blocked = inputBytes > input.maxInputBytes || input.modelContextTokens !== null && inputBytes + input.outputTokens > input.modelContextTokens;
  const schema = input.purpose === "chat" ? ProjectContextDispatch : ContextDispatch;
  const parsed = schema.safeParse({ kind: input.purpose === "chat" ? "context.chat_prepared" : "context.dispatch_prepared", inferenceId: input.inferenceId, purpose: input.purpose, referenceId: input.referenceId, model: input.model, modelDigest: input.modelDigest, packetDigest: contextHash(input.packet), messagesDigest: contextHash(input.messages), inputBytes, maxInputBytes: input.maxInputBytes, outputTokens: input.outputTokens, modelContextTokens: input.modelContextTokens, status: blocked ? "blocked" : "ready", components: Object.keys(packet).sort(), files: citations });
  if (!parsed.success) throw new DomainError("INVALID_MESSAGE", "context dispatch provenance failed validation");
  return parsed.data;
}
