/**
 * Structured JSON-lines logger for the "Agent Studio" output channel. Pure: no vscode import (the channel is
 * injected as a LineSink), so the redaction guard is unit-tested directly.
 */
import type { Event } from "@agent-studio/contracts";
import { Redactor } from "./redaction.js";
import type { EventSource } from "./session-controller.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** The part of vscode.OutputChannel the log uses (unit tests inject a recorder). */
export interface LineSink {
  appendLine(line: string): void;
}

/**
 * One structured JSON line per entry in the "Agent Studio" output channel. Every line passes the redaction
 * guard before it is written or retained (API keys registered by the credential vault, credential-shaped
 * patterns), so no component can leak a key through the log.
 */
export class StructuredLog {
  private readonly recent: string[] = [];
  readonly redactor: Redactor;
  constructor(private readonly channel: LineSink, redactor: Redactor = new Redactor()) {
    this.redactor = redactor;
  }

  /** Redacts text for any user-visible surface (notifications, error messages). */
  redact(text: string): string {
    return this.redactor.redact(text);
  }

  write(type: string, fields: Record<string, unknown>): void {
    const line = this.redactor.redact(JSON.stringify({ ts: new Date().toISOString(), type, ...fields }));
    this.channel.appendLine(line);
    this.recent.push(line);
    if (this.recent.length > 2000) this.recent.splice(0, this.recent.length - 2000);
  }

  log(level: LogLevel, message: string): void {
    this.write("log", { level, message });
  }

  event(e: Event, source: EventSource): void {
    const p = e.payload;
    const fields: Record<string, unknown> = { source, sessionId: e.sessionId, seq: e.seq, kind: p.kind, eventId: e.id, traceId: e.traceId };
    if ("runId" in p) fields["runId"] = p.runId;
    // Chat text is user/model content: log sizes, not content.
    if (p.kind === "chat.user_message" || p.kind === "model.text_delta") fields["chars"] = p.text.length;
    if (p.kind === "session.mode_changed" || p.kind === "session.policy_changed") Object.assign(fields, { from: p.from, to: p.to, policyVersion: p.policyVersion });
    if (p.kind === "model.stream_started") Object.assign(fields, { mode: p.mode, policyVersion: p.policyVersion, providerId: p.providerId, modelId: p.modelId });
    if (p.kind === "model.stream_failed") Object.assign(fields, { code: p.code });
    // Stage 03: identifiers, classes and counts only (tool arguments are model content and are not logged).
    if (p.kind === "session.model_changed") Object.assign(fields, { to: { connectionId: p.to.connectionId, modelId: p.to.modelId, providerKind: p.to.providerKind, billing: p.to.billing, dataPolicy: p.to.dataPolicy } });
    if (p.kind === "model.run_bound") Object.assign(fields, { connectionId: p.binding.connectionId, modelId: p.binding.modelId, providerKind: p.binding.providerKind, billing: p.binding.billing, dataPolicy: p.binding.dataPolicy, usedFallback: p.usedFallback, fallbackReason: p.fallbackReason });
    if (p.kind === "model.tool_request") Object.assign(fields, { tool: p.name, valid: p.valid, argumentChars: p.argumentsJson.length, executed: false });
    if (p.kind === "model.usage") Object.assign(fields, { usage: p.usage });
    if (p.kind === "model.finish_reason") Object.assign(fields, { reason: p.reason });
    if (p.kind === "model.retry") Object.assign(fields, { attempt: p.attempt, delayMs: p.delayMs, code: p.code });
    if (p.kind === "log") Object.assign(fields, { level: p.level, message: p.message });
    this.write("event", fields);
  }

  worker(line: string): void {
    let parsed: unknown = line;
    try {
      parsed = JSON.parse(line);
    } catch {
      /* keep raw */
    }
    this.write("worker", { line: parsed });
  }

  lines(): readonly string[] {
    return this.recent;
  }
}
