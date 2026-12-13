import { expect, it } from "vitest";
import { CodexBrowserAccount } from "../src/models/harnesses/account.js";
it("keeps browser state ephemeral, verifies completion and never infers free subscription usage", () => {
  const a = new CodexBrowserAccount(); expect(a.begin()).toEqual({ method: "account/login/start", params: { type: "chatgpt" } });
  a.started({ type: "chatgpt", loginId: "login-1", authUrl: "https://auth.openai.com/authorize?state=PRIVATE" }); expect(a.browserUrlForUser()).toContain("state=PRIVATE"); expect(JSON.stringify(a.summary())).not.toContain("PRIVATE");
  expect(() => a.completed({ loginId: "other", success: true })).toThrow(); a.completed({ loginId: "login-1", success: true }); expect(() => a.browserUrlForUser()).toThrow();
  a.updated({ authMode: "chatgpt", planType: "plus" }); expect(a.summary()).toEqual({ state: "signed_in", billing: "subscription", costMicroUsd: null });
  a.updated({ authMode: null }); expect(a.summary()).toMatchObject({ state: "expired", billing: "unknown" });
});
it.each(["https://attacker.invalid/auth", "http://auth.openai.com/auth", "https://user:pass@auth.openai.com/auth", "https://auth.openai.com:8443/auth"])("refuses untrusted auth URL %s", authUrl => {
  const a = new CodexBrowserAccount(); a.begin(); expect(() => a.started({ type: "chatgpt", loginId: "login", authUrl })).toThrow(expect.objectContaining({ code: "POLICY_DENIED" }));
});
it("does not silently accept API keys, tokens or a cancelled login completion", () => {
  const a = new CodexBrowserAccount(); a.begin(); expect(() => a.started({ type: "apiKey" })).toThrow();
  a.begin(); a.started({ type: "chatgpt", loginId: "login", authUrl: "https://chatgpt.com/auth" }); expect(a.cancel()).toEqual({ method: "account/login/cancel", params: { loginId: "login" } });
  a.completed({ loginId: "login", success: true }); expect(a.summary().state).toBe("signed_out");
  expect(() => a.updated({ authMode: "apikey", planType: null })).toThrow(); expect(a.summary().billing).toBe("unknown"); a.disconnected(); expect(a.summary().state).toBe("unknown");
});
