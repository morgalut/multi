/** Compatibility inspection only: no login, model change, tool dispatch or process launch. */
import type { ModelUi } from "./model-commands.js";
import type { RuntimeRequester } from "./rpc-client.js";
export const HARNESS_INSPECT_COMMAND = "agentStudio.harness.inspect";
export interface HarnessContext { sessionId: string; request: RuntimeRequester["request"]; assertCurrent(): void }
const labels = { codex_app_server: "Codex App Server", acp: "Agent Client Protocol", claude_code: "Claude Code" } as const;
export async function inspectHarness(context: HarnessContext, ui: ModelUi): Promise<void> {
  context.assertCurrent(); const result = await context.request("harness.list", { sessionId: context.sessionId }); context.assertCurrent();
  const kind = await ui.pick(result.items.map(profile => ({ label: labels[profile.kind], description: "Disabled in this build", detail: profile.detail, value: profile.kind })), { title: "External Harness Compatibility", placeHolder: "Inspect the required compatibility checks" });
  if (kind === undefined) return; context.assertCurrent();
  const profile = await context.request("harness.inspect", { sessionId: context.sessionId, kind }); context.assertCurrent();
  ui.info(`${labels[profile.kind]} is disabled. ${profile.detail}\nReference contract: ${profile.referenceProtocol}\nRequired checks: ${profile.reasons.join(", ")}`);
}
