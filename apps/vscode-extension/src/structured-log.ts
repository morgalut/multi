/**
 * Structured JSON-lines logger for the "Agent Studio" output channel. Pure: no vscode import (the channel is
 * injected as a LineSink), so the redaction guard is unit-tested directly.
 */
import type { Event } from "@agent-studio/contracts";
import { Redactor } from "./redaction.js";
import type { EventSource } from "./session-controller.js";
import type { ActivityItem } from "./webview/messages.js";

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
  private readonly issues: ActivityItem[] = [];
  private readonly diagnosticListeners = new Set<() => void>();
  private diagnosticId = 0;
  private notifyingDiagnostics = false;
  readonly redactor: Redactor;
  constructor(private readonly channel: LineSink, redactor: Redactor = new Redactor()) {
    this.redactor = redactor;
  }

  /** Redacts text for any user-visible surface (notifications, error messages). */
  redact(text: string): string {
    return this.redactor.redact(text);
  }

  write(type: string, fields: Record<string, unknown>): void {
    const timestamp = new Date().toISOString();
    const line = this.redactor.known(JSON.stringify(this.redactor.redactValue({ ts: timestamp, type, ...fields })));
    this.channel.appendLine(line);
    this.recent.push(line);
    if (this.recent.length > 2000) this.recent.splice(0, this.recent.length - 2000);
    if(type==="log"&&(fields["level"]==="warn"||fields["level"]==="error")&&typeof fields["message"]==="string"){
      const safe=this.redact(fields["message"]);
      this.issues.push({id:`diagnostic:${++this.diagnosticId}`,timestamp,seq:null,eventId:null,runId:null,category:"system",status:fields["level"]==="error"?"error":"warning",title:safe.split("\n")[0]!.slice(0,160),detail:safe.slice(0,1900)+"\nRetained in this app session; Show Logs contains the full diagnostic."});
      if(this.issues.length>20)this.issues.shift();
      if(!this.notifyingDiagnostics){
        this.notifyingDiagnostics=true;
        try{for(const listener of this.diagnosticListeners){try{listener();}catch{/* View observers cannot break evidence logging. */}}}
        finally{this.notifyingDiagnostics=false;}
      }
    }
  }

  diagnostics(): readonly ActivityItem[] { return this.issues.map(row=>({...row})); }
  onDiagnostic(listener:()=>void):()=>void { this.diagnosticListeners.add(listener);return()=>this.diagnosticListeners.delete(listener); }

  log(level: LogLevel, message: string): void {
    this.write("log", { level, message });
  }

  event(e: Event, source: EventSource): void {
    const p = e.payload;
    const fields: Record<string, unknown> = { source, sessionId: e.sessionId, seq: e.seq, kind: p.kind, eventId: e.id, traceId: e.traceId };
    if ("runId" in p) fields["runId"] = p.runId;
    // Lifecycle metadata only: never copy tool arguments, source bodies or hidden reasoning.
    for(const key of ['taskId','planRevisionId','revisionId','state','change','phase','status','code'] as const){if(key in p){const value=(p as unknown as Record<string,unknown>)[key];if(typeof value==='string'||typeof value==='number'||value===null)fields[key]=value;}}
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
