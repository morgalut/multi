import { afterEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { handleWebviewMessage } from "../../src/webview/provider.js";
import type { AgentStudio } from "../../src/studio.js";

afterEach(() => vi.restoreAllMocks());

describe("chat action routing", () => {
  it("uses the existing session lifecycle and native model/settings commands", async () => {
    const newSession = vi.fn(async () => ({}));
    const showSessionHistory = vi.fn(async () => {});
    const studio = { newSession, showSessionHistory, log: { log: vi.fn(), redact: (s: string) => s } } as unknown as AgentStudio;
    const command = vi.spyOn(vscode.commands, "executeCommand");
    expect(await handleWebviewMessage(studio, { type: "newSession" })).toEqual({ accepted: true });
    expect(newSession).toHaveBeenCalledTimes(1);
    expect(await handleWebviewMessage(studio, {type:"showSessionHistory"})).toEqual({accepted:true});
    expect(showSessionHistory).toHaveBeenCalledTimes(1);
    expect(await handleWebviewMessage(studio, { type: "selectModel" })).toEqual({ accepted: true });
    expect(command).toHaveBeenLastCalledWith("agentStudio.selectModel");
    expect(await handleWebviewMessage(studio, { type: "openModelSettings" })).toEqual({ accepted: true });
    expect(command).toHaveBeenLastCalledWith("agentStudio.modelSettings");
  });

  it("surfaces an active-run refusal without replacing the session", async () => {
    const warn = vi.fn();
    const studio = { newSession: vi.fn(async () => { throw Error("Cancel the active run first"); }), log: { log: warn, redact: (s: string) => s } } as unknown as AgentStudio;
    const notification = vi.spyOn(vscode.window, "showErrorMessage");
    await handleWebviewMessage(studio, { type: "newSession" });
    expect(warn).toHaveBeenCalledWith("warn", "operation failed: Cancel the active run first");
    expect(notification).toHaveBeenCalledWith("Agent Studio: Cancel the active run first", {}, "Copy text");
  });
});

it("opens the saved plan from the chat button without source-edit commands",async()=>{const openSavedPlan=vi.fn(async()=>{});const studio={openSavedPlan,log:{log:vi.fn(),redact:(s:string)=>s}} as unknown as AgentStudio;await handleWebviewMessage(studio,{type:"openSavedPlan"});expect(openSavedPlan).toHaveBeenCalledOnce();});
