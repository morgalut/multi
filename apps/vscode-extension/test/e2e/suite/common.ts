import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";

export const EXT_ID = "agent-studio-dev.agent-studio-vscode";

export async function waitFor(pred: () => boolean | Promise<boolean>, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await pred())) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export async function getApi(): Promise<AgentStudioTestApi> {
  const ext = vscode.extensions.getExtension<AgentStudioTestApi | undefined>(EXT_ID);
  assert.ok(ext, `extension ${EXT_ID} is installed in the test instance`);
  const api = await ext.activate();
  assert.ok(api, "test API is exported in ExtensionMode.Test");
  await api.whenStarted();
  return api;
}

export interface Phase1State {
  sessionId: string;
  eventIds: string[];
  statusBarText: string;
  policyVersion: number;
}
