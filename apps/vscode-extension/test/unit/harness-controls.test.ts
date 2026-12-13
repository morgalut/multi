import { expect, it } from "vitest";
import { inspectHarness } from "../../src/harness-controls.js";
import { RpcClient } from "../../src/rpc-client.js";
import { HarnessRuntimeMethods } from "@agent-studio/contracts";
import { FakeTransport } from "./helpers.js";
import type { HarnessContext } from "../../src/harness-controls.js";
import type { ModelUi } from "../../src/model-commands.js";
const id = "00000000-0000-4000-8000-000000000001";
it("refuses harness methods on every older protocol without sending requests", async () => {
  for (let version = 1; version < 10; version++) {
    const transport = new FakeTransport(), rpc = new RpcClient(transport, { protocolVersion: version });
    for (const method of Object.keys(HarnessRuntimeMethods) as (keyof typeof HarnessRuntimeMethods)[]) await expect(rpc.request(method, {} as never)).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(transport.sent).toEqual([]); rpc.close();
  }
});
it("inspects metadata only and preserves the current session pin across the selection dialog", async () => {
  const profile = { kind: "codex_app_server", productionEnabled: false, referenceProtocol: "codex-cli 0.175.0", auth: "documented_chatgpt_browser", reasons: ["HOST_LAUNCH_NOT_IMPLEMENTED"], detail: "Native bridge is unavailable." };
  let current = true, changeDuringPick = false; const calls: string[] = [], messages: string[] = [];
  const c: HarnessContext = { sessionId: id, assertCurrent: () => { if (!current) throw Error("changed"); }, request: (async (method: string) => { calls.push(method); return method === "harness.list" ? { items: [profile] } : profile; }) as HarnessContext["request"] };
  const ui: ModelUi = { async pick<T>(items: readonly { value?: T }[]) { if (changeDuringPick) current = false; return items[0]?.value; }, input: async () => undefined, confirm: async () => { throw Error("no approval/login prompt expected"); }, info: s => messages.push(s), warn: s => messages.push(s) };
  await inspectHarness(c, ui); expect(calls).toEqual(["harness.list", "harness.inspect"]); expect(messages[0]).toContain("disabled");
  calls.length = 0; changeDuringPick = true; await expect(inspectHarness(c, ui)).rejects.toThrow("changed"); expect(calls).toEqual(["harness.list"]);
});
