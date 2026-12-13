import type { ModelConnection, ModelConnectionInput } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import { checkEgress, isLoopbackHost } from "../models/transport.js";
import type { ChatMessage } from "../models/types.js";
import type { EventStore } from "../ports/index.js";

/**
 * Conversation context bound (documented in ADR 0012 notes / stage report): a run sends the system prompt,
 * then at most CONTEXT_MAX_TURNS prior *finished* user/assistant turns of THIS session, newest kept first,
 * whose total size is at most CONTEXT_MAX_CHARS characters, then the new user message. Older turns, and
 * cancelled/failed runs, are dropped whole (never cut mid-turn). No other session's data is ever included.
 */
export const CONTEXT_MAX_TURNS = 20;
export const CONTEXT_MAX_CHARS = 48_000;
/** Deterministic work ceiling; an exhausted read fails rather than silently dropping a complete turn. */
export const CONTEXT_SCAN_MAX_EVENTS = 100_000;
export const CONTEXT_SCAN_MAX_BYTES = 64 * 1024 * 1024;

/** Read newest complete turns lazily. Provider chunking never determines the history window. */
export function sessionHistory(events: EventStore, sessionId: string): ChatMessage[] {
  const pending = new Map<string, { chunks: string[]; chars: number }>();
  const kept: { user: string; assistant: string }[] = [];
  let chars = 0, scanned = 0, scannedBytes = 0;
  for (const event of events.backward(sessionId)) {
    scannedBytes += Buffer.byteLength(JSON.stringify(event));
    if (++scanned > CONTEXT_SCAN_MAX_EVENTS || scannedBytes > CONTEXT_SCAN_MAX_BYTES) throw new DomainError("BUDGET_EXCEEDED", "Conversation history read budget exceeded; start a new session rather than silently losing context.");
    const p = event.payload;
    if (p.kind === "model.stream_finished") {
      if (pending.size >= CONTEXT_MAX_TURNS) throw new DomainError("BUDGET_EXCEEDED", "Conversation history has too many incomplete turn records.");
      pending.set(p.runId, { chunks: [], chars: 0 });
    } else if (p.kind === "model.text_delta") {
      const turn = pending.get(p.runId);
      if (turn && p.text.length) {
        if (chars + p.text.length > CONTEXT_MAX_CHARS) break;
        turn.chunks.push(p.text); turn.chars += p.text.length; chars += p.text.length;
      }
    } else if (p.kind === "chat.user_message") {
      const turn = pending.get(p.runId);
      if (!turn) continue;
      pending.delete(p.runId);
      if (!turn.chars) continue;
      if (chars + p.text.length > CONTEXT_MAX_CHARS) break;
      chars += p.text.length;
      kept.push({ user: p.text, assistant: turn.chunks.reverse().join("") });
      if (kept.length === CONTEXT_MAX_TURNS) break;
    }
  }
  return kept.reverse().flatMap(turn => [
    { role: "user" as const, content: turn.user },
    { role: "assistant" as const, content: turn.assistant },
  ]);
}

export const MAX_CONNECTIONS = 64;

/**
 * Validates a connection before it is stored. Egress rules are exactly the transport's (checkEgress), so a
 * stored connection can never name a baseUrl the transport would refuse.
 */
export function validateConnectionInput(c: ModelConnectionInput): void {
  if (c.kind === "fake") {
    if (c.baseUrl !== null || c.allowedHosts.length > 0 || c.credentialRef !== null) {
      throw new DomainError("INVALID_MESSAGE", "a fake connection has no baseUrl, hosts or credential");
    }
    if (c.dataPolicy !== "local_only") throw new DomainError("INVALID_MESSAGE", "a fake connection is local_only");
    return;
  }
  if (c.baseUrl === null) throw new DomainError("INVALID_MESSAGE", `a ${c.kind} connection needs a baseUrl`);
  const url = checkEgress(c.baseUrl, c);
  if (url.hash !== "" || url.search !== "") throw new DomainError("INVALID_MESSAGE", "baseUrl must not contain a query or fragment");
  if (c.dataPolicy === "local_only") {
    const remote = c.allowedHosts.filter((h) => !isLoopbackHost(h));
    if (remote.length > 0) throw new DomainError("EGRESS_DENIED", `local_only connection allowlists non-loopback host ${remote[0]}`);
  }
}

/** True if a change invalidates the connection's probe cache (a different endpoint may list different models). */
export function endpointChanged(prev: ModelConnection, next: ModelConnectionInput): boolean {
  return prev.kind !== next.kind || prev.baseUrl !== next.baseUrl || JSON.stringify(prev.allowedHosts) !== JSON.stringify(next.allowedHosts);
}
