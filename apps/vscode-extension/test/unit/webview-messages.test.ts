import { describe, expect, it } from "vitest";
import { ExtensionToWebview, isRunPinnedToOlderPolicy, MAX_CHAT_TEXT, ViewState, WebviewToExtension } from "../../src/webview/messages.js";

describe("webview -> extension messages", () => {
  it.each([
    [{ type: "ready" }],
    [{type:"projectAction",action:"taskContext"}],
    [{ type: "send", text: "hello" }],
    [{ type: "cancel" }],
    [{ type: "setMode", mode: "ORCHESTRATOR" }],
    [{ type: "togglePolicy" }],
    [{ type: "restartRuntime" }],
    [{ type: "resumeHistory" }],
    [{ type: "showLogs" }],
    [{ type: "openModelSettings" }],
    [{ type: "newSession" }],
    [{ type: "showSessionHistory" }],
    [{ type: "selectModel" }],
  ])("accepts %j", (msg) => {
    expect(WebviewToExtension.safeParse(msg).success).toBe(true);
  });

  it.each([
    ["settings cannot supply keys or paths",{type:"openModelSettings",secret:"not-a-key",path:"/tmp/anything"}],
    ["new session cannot supply authority", { type: "newSession", policy: "AUTO", sessionId: "other" }],
    ["model changes cannot supply credentials or targets", { type: "selectModel", secret: "private", modelId: "unapproved" }],
    ["history picker cannot supply a foreign session", { type: "showSessionHistory", sessionId: "other" }],
    ["unknown type", { type: "runShell", argv: ["rm", "-rf", "/"] }],
    ["extra field", { type: "send", text: "x", cwd: "/" }],
    ["history resume cannot carry action authority", { type: "resumeHistory", approve: true }],
    ["empty text", { type: "send", text: "   " }],
    ["oversize text", { type: "send", text: "x".repeat(MAX_CHAT_TEXT + 1) }],
    ["invalid mode", { type: "setMode", mode: "ROOT" }],
    ["lowercase mode", { type: "setMode", mode: "plan" }],
    ["non-object", "send"],
    ["null", null],
    ["array", [{ type: "ready" }]],
    ["policy smuggled into toggle", { type: "togglePolicy", policy: "AUTO" }],
  ])("rejects %s", (_name, msg) => {
    expect(WebviewToExtension.safeParse(msg).success).toBe(false);
  });
});

describe("extension -> webview state", () => {
  const base: ViewState = {
    activity: [],
    runtime: { status: "ready" },
    modelLabel: "Fake model (offline)",
    model: null,
    session: { id: "s", mode: "CODE", policy: "AUTO", policyVersion: 2, status: "running" },
    transcript: [
      { kind: "user", key: "u-1", text: "<img src=x onerror=alert(1)>" },
      { kind: "assistant", key: "a-1", mode: "PLAN", policyVersion: 1, text: "", state: "streaming" },
      { kind: "notice", key: "n-3", text: "Mode PLAN → CODE (policy v2)" },
    ],
    historyWindowed: false,
    activeRun: { runId: "r", mode: "PLAN", policyVersion: 1 },
  };

  it("validates a state message (text content is opaque data)", () => {
    expect(ExtensionToWebview.safeParse({ type: "state", state: base }).success).toBe(true);
    expect(ExtensionToWebview.safeParse({ type: "state", state: { ...base, html: "<b>" } }).success).toBe(false);
    expect(ExtensionToWebview.safeParse({ type: "eval", code: "1" }).success).toBe(false);
  });

  it("flags a run pinned to an older policy version", () => {
    expect(isRunPinnedToOlderPolicy(base)).toBe(true);
    expect(isRunPinnedToOlderPolicy({ ...base, activeRun: { runId: "r", mode: "CODE", policyVersion: 2 } })).toBe(false);
    expect(isRunPinnedToOlderPolicy({ ...base, activeRun: null })).toBe(false);
  });
});
