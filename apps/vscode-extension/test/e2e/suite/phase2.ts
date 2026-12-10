import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getApi, type Phase1State } from "./common.js";

export function registerPhase2(): void {
  suite("Agent Studio E2E — launch 2 (same user-data-dir and workspace)", () => {
    test("a second VS Code launch restores the session, mode/policy and events", async () => {
      const file = process.env["AS_E2E_STATE"];
      assert.ok(file, "AS_E2E_STATE set");
      const prev = JSON.parse(readFileSync(file, "utf8")) as Phase1State;
      const api = await getApi();
      assert.deepEqual(api.runtimeStatus(), { status: "ready" });
      const s = api.session();
      assert.ok(s);
      assert.equal(s.id, prev.sessionId);
      assert.equal(s.policyVersion, prev.policyVersion);
      assert.equal(s.status, "active");
      assert.equal(api.statusBarText(), prev.statusBarText);
      const ids = api.events().map((e) => e.id);
      assert.deepEqual(ids, prev.eventIds);
      const transcript = api.viewState().transcript;
      assert.ok(transcript.some((t) => t.kind === "assistant" && t.text === "[fake CODE] hello from e2e" && t.state === "finished"));
      console.log(`[evidence] restored session ${s.id} with ${ids.length} events; status bar "${api.statusBarText()}"`);
    });
  });
}
