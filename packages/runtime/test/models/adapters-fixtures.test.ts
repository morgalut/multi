import { describe, expect, it } from "vitest";
import { isDomainError } from "../../src/domain/errors.js";
import { remoteAdapters } from "../../src/models/adapters/remote.js";
import type { ProviderEvent } from "../../src/models/types.js";
import { FakeTransport, REQUEST, collect, connectionFor, fixtureResponses, loadFixtures } from "./provider-harness.js";

/** Every stream must end with exactly one terminal event (finish | error), and it must be last. */
function assertTerminal(events: ProviderEvent[]) {
  const terminals = events.filter((e) => e.type === "finish" || e.type === "error");
  expect(terminals).toHaveLength(1);
  expect(events.at(-1)).toBe(terminals[0]);
}

const REQUIRED_SCENARIOS = ["stream-text", "stream-split", "stream-tool", "stream-429", "stream-5xx", "stream-auth", "stream-error-in-stream", "list"];

describe.each(remoteAdapters.map((a) => [a.kind, a] as const))("fixture replay: %s", (kind, adapter) => {
  if (kind === "fake") throw new Error("fake adapter is not a remote adapter");
  const fixtures = loadFixtures(kind);
  const conn = connectionFor(kind);

  it("has fixtures for every required scenario", () => {
    const names = fixtures.map((f) => f.name);
    for (const s of REQUIRED_SCENARIOS) expect(names.some((n) => n.startsWith(s)), `${kind}: ${s}`).toBe(true);
  });

  for (const f of fixtures.filter((x) => x.op === "stream")) {
    for (const rechunk of [false, true]) {
      it(`${f.name}${rechunk ? " (byte-by-byte)" : ""}`, async () => {
        const http = new FakeTransport(fixtureResponses(f, rechunk));
        const events = await collect(adapter.stream({ connection: conn, http }, REQUEST, new AbortController().signal));
        expect(events).toEqual(f.expect);
        assertTerminal(events);
      });
    }
  }

  for (const f of fixtures.filter((x) => x.op === "list")) {
    it(f.name, async () => {
      const http = new FakeTransport(fixtureResponses(f));
      const run = adapter.listModels({ connection: conn, http }, new AbortController().signal);
      if (f.expectError) {
        const err = await run.then(
          () => null,
          (e: unknown) => e,
        );
        expect(isDomainError(err) && err.code).toBe(f.expectError.code);
      } else {
        const models = await run;
        expect(models).toEqual(f.expectModels);
        for (const m of models) expect(m.capabilities.toolCalling === "supported" ? kind : "ok").toMatch(/^(ok|openrouter)$/);
      }
    });
  }
});
