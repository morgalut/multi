import { describe, expect, it } from "vitest";
import type { Event } from "@agent-studio/contracts";
import type { EventStore } from "../src/ports/index.js";
import { CONTEXT_SCAN_MAX_EVENTS, sessionHistory } from "../src/application/model-context.js";

const sid = "00000000-0000-4000-8000-000000000001";
const event = (payload: Event["payload"]): Event => ({ id: sid, sessionId: sid, seq: 1, traceId: sid, timestamp: "2026-12-10T00:00:00.000Z", payload });
const store = (backward: () => Iterable<Event>): EventStore => ({ backward, append: () => { throw Error("read only"); }, replay: () => { throw Error("no full replay"); } });
describe("bounded complete-turn context", () => {
  it("stops lazy reads after twenty whole finished turns without reading older history", () => {
    let visited = 0;
    const rows = store(function* () {
      for (let n = 0; ; n++) {
        const runId = `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
        for (const payload of [{ kind: "model.stream_finished", runId, outputChars: 1 }, { kind: "model.text_delta", runId, index: 0, text: "a" }, { kind: "chat.user_message", runId, text: `q${n}` }] as Event["payload"][]) { visited++; yield event(payload); }
      }
    });
    const history = sessionHistory(rows, sid);
    expect(history).toHaveLength(40); expect(visited).toBe(60);
    expect(history[0]?.content).toBe("q19"); expect(history.at(-2)?.content).toBe("q0");
  });
  it("skips failed runs and drops an oversized older turn whole", () => {
    const newest = "00000000-0000-4000-8000-000000000002", failed = "00000000-0000-4000-8000-000000000003", older = "00000000-0000-4000-8000-000000000004";
    const payloads: Event["payload"][] = [
      { kind: "model.stream_failed", runId: failed, code: "PROVIDER_UNAVAILABLE", message: "fixture" }, { kind: "model.text_delta", runId: failed, index: 0, text: "not finished" }, { kind: "chat.user_message", runId: failed, text: "ignore" },
      { kind: "model.stream_finished", runId: newest, outputChars: 3 }, { kind: "model.text_delta", runId: newest, index: 0, text: "yes" }, { kind: "chat.user_message", runId: newest, text: "q" },
      { kind: "model.stream_finished", runId: older, outputChars: 48000 }, ...Array.from({ length: 4 }, (_, index) => ({ kind: "model.text_delta" as const, runId: older, index, text: "x".repeat(12000) })), { kind: "chat.user_message", runId: older, text: "old" },
    ];
    expect(sessionHistory(store(() => payloads.map(event)), sid)).toEqual([{ role: "user", content: "q" }, { role: "assistant", content: "yes" }]);
  });
  it("fails explicitly when deterministic history scan work is exhausted", () => {
    const rows = store(function* () { for (let n = 0; n <= CONTEXT_SCAN_MAX_EVENTS; n++) yield event({ kind: "log", level: "info", message: "fixture" }); });
    expect(() => sessionHistory(rows, sid)).toThrow(expect.objectContaining({ code: "BUDGET_EXCEEDED" }));
  });
});
