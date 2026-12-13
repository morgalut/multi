/** Browser-flow protocol state only. No launch, token/file reads, HTTP, browser opening or storage. */
import type { BillingClass } from "@agent-studio/contracts";
import { DomainError } from "../../domain/errors.js";
export class CodexBrowserAccount {
  private state: "signed_out" | "starting" | "awaiting_browser" | "awaiting_account" | "signed_in" | "cancelling" | "expired" | "unknown" = "signed_out";
  private loginId: string | undefined;
  private authUrl: string | undefined;
  private billing: BillingClass = "unknown";
  summary() { return { state: this.state, billing: this.billing, costMicroUsd: null }; }
  begin() {
    if (!["signed_out", "expired"].includes(this.state)) throw new DomainError("CONFLICT", "finish or cancel the existing account flow");
    this.state = "starting"; this.billing = "unknown";
    return { method: "account/login/start" as const, params: { type: "chatgpt" as const } };
  }
  started(raw: unknown): void {
    if (this.state !== "starting" || !raw || typeof raw !== "object") throw new DomainError("PROTOCOL_ERROR", "unexpected account login response");
    const value = raw as { type?: unknown; loginId?: unknown; authUrl?: unknown };
    try {
      if (value.type !== "chatgpt" || typeof value.loginId !== "string" || !value.loginId.length || value.loginId.length > 128 || typeof value.authUrl !== "string" || value.authUrl.length > 4096) throw Error();
      const url = new URL(value.authUrl);
      if (url.protocol !== "https:" || !["auth.openai.com", "chatgpt.com"].includes(url.hostname) || url.port && url.port !== "443" || url.username || url.password || url.hash) throw Error();
      this.loginId = value.loginId; this.authUrl = url.href; this.state = "awaiting_browser";
    } catch { this.clear("signed_out"); throw new DomainError("POLICY_DENIED", "unsupported login type or authorization URL; no credentials imported"); }
  }
  /** An explicit human UI action may read this ephemeral URL; it is never included in logs/summary. */
  browserUrlForUser(): string {
    if (this.state !== "awaiting_browser" || !this.authUrl) throw new DomainError("CONFLICT", "no pending browser authorization"); return this.authUrl;
  }
  completed(value: { loginId?: unknown; success?: unknown }): void {
    if (!["awaiting_browser", "cancelling"].includes(this.state) || value.loginId !== this.loginId || typeof value.success !== "boolean") throw new DomainError("STALE_BASE", "account login completion does not match the pending flow");
    const cancelled = this.state === "cancelling"; this.authUrl = undefined; this.loginId = undefined;
    if (!value.success || cancelled) { this.clear("signed_out"); return; }
    this.state = "awaiting_account";
  }
  updated(value: { authMode?: unknown; planType?: unknown }): void {
    if (value.authMode == null) { this.clear("expired"); return; }
    if (this.state !== "awaiting_account" || value.authMode !== "chatgpt") { this.clear("unknown"); throw new DomainError("STALE_BASE", "account mode changed; no subscription-to-API fallback or external tokens accepted"); }
    this.billing = ["plus", "pro", "team", "business", "enterprise", "edu"].includes(String(value.planType)) ? "subscription" : "unknown";
    this.state = "signed_in";
  }
  cancel() {
    if (this.state !== "awaiting_browser" || !this.loginId) throw new DomainError("CONFLICT", "no cancellable account login");
    this.state = "cancelling"; this.authUrl = undefined;
    return { method: "account/login/cancel" as const, params: { loginId: this.loginId } };
  }
  disconnected(): void { this.clear("unknown"); }
  private clear(state: typeof this.state) { this.authUrl = undefined; this.loginId = undefined; this.billing = "unknown"; this.state = state; }
}
