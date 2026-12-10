import { describe, expect, it } from "vitest";
import { MODE_CAPABILITIES, Mode, Session } from "@agent-studio/contracts";
import { DomainError } from "../src/domain/errors.js";
import { capabilitiesOf, closeSession, createSession, endRun, setMode, setPolicy, startRun } from "../src/domain/session.js";

const ID = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-0000000000aa";
const base = () =>
  createSession({ id: ID, workspaceId: "ws", mode: "PLAN", policy: "MANUAL", createdAt: "2026-12-08T12:00:00.000Z" }).session;

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof DomainError ? e.code : "NON_DOMAIN";
  }
  return undefined;
}

describe("session aggregate", () => {
  it("creates a valid active session at policyVersion 0 with a session.created event", () => {
    const d = createSession({ id: ID, workspaceId: "ws", mode: "CODE", policy: "AUTO", createdAt: "2026-12-08T12:00:00.000Z" });
    expect(Session.parse(d.session)).toEqual(d.session);
    expect(d.session).toMatchObject({ status: "active", policyVersion: 0, mode: "CODE", policy: "AUTO" });
    expect(d.events).toEqual([{ kind: "session.created", session: d.session }]);
  });

  it("setMode bumps policyVersion and emits mode_changed; same mode is a no-op", () => {
    const s = base();
    const d = setMode(s, "REVIEWER", 0);
    expect(d.session).toMatchObject({ mode: "REVIEWER", policyVersion: 1 });
    expect(d.events).toEqual([{ kind: "session.mode_changed", from: "PLAN", to: "REVIEWER", policyVersion: 1 }]);
    const noop = setMode(d.session, "REVIEWER", 1);
    expect(noop.events).toEqual([]);
    expect(noop.session.policyVersion).toBe(1);
    expect(s.mode).toBe("PLAN"); // input not mutated
  });

  it("setPolicy bumps policyVersion and emits policy_changed", () => {
    const d = setPolicy(base(), "AUTO", 0);
    expect(d.session).toMatchObject({ policy: "AUTO", policyVersion: 1 });
    expect(d.events).toEqual([{ kind: "session.policy_changed", from: "MANUAL", to: "AUTO", policyVersion: 1 }]);
  });

  it("rejects stale expectedPolicyVersion with CONFLICT (mode and policy)", () => {
    const s1 = setMode(base(), "CODE", 0).session;
    expect(code(() => setMode(s1, "PLAN", 0))).toBe("CONFLICT");
    expect(code(() => setPolicy(s1, "AUTO", 0))).toBe("CONFLICT");
    expect(code(() => setPolicy(s1, "AUTO", 2))).toBe("CONFLICT");
    // even a no-op change is version-guarded
    expect(code(() => setMode(s1, "CODE", 0))).toBe("CONFLICT");
  });

  it("closed sessions reject every change with INVALID_TRANSITION", () => {
    const closed = closeSession(base()).session;
    expect(closed.status).toBe("closed");
    expect(code(() => setMode(closed, "CODE", 0))).toBe("INVALID_TRANSITION");
    expect(code(() => setPolicy(closed, "AUTO", 0))).toBe("INVALID_TRANSITION");
    expect(code(() => startRun(closed, { runId: RUN, text: "x", providerId: "p", modelId: "m" }))).toBe("INVALID_TRANSITION");
    expect(code(() => closeSession(closed))).toBe("INVALID_TRANSITION");
  });

  it("runs are pinned to mode+policyVersion at start; mode change mid-run does not alter the pin", () => {
    const s = setPolicy(base(), "AUTO", 0).session; // PLAN, v1
    const started = startRun(s, { runId: RUN, text: "hi", providerId: "fake", modelId: "m" });
    expect(started.session.status).toBe("running");
    expect(started.run).toMatchObject({ mode: "PLAN", policy: "AUTO", policyVersion: 1, capabilities: MODE_CAPABILITIES.PLAN });
    expect(Object.isFrozen(started.run)).toBe(true);
    expect(started.events.map((e) => e.kind)).toEqual(["chat.user_message", "model.stream_started"]);
    expect(started.events[1]).toMatchObject({ mode: "PLAN", policyVersion: 1 });

    const switched = setMode(started.session, "CODE", 1).session;
    expect(switched).toMatchObject({ mode: "CODE", policyVersion: 2, status: "running" });
    expect(started.run).toMatchObject({ mode: "PLAN", policyVersion: 1 });

    const ended = endRun(switched, RUN, { kind: "finished", outputChars: 3 });
    expect(ended.session.status).toBe("active");
    expect(ended.events).toEqual([{ kind: "model.stream_finished", runId: RUN, outputChars: 3 }]);
  });

  it("allows one active run per session and guards endRun/close", () => {
    const running = startRun(base(), { runId: RUN, text: "a", providerId: "p", modelId: "m" }).session;
    expect(code(() => startRun(running, { runId: RUN, text: "b", providerId: "p", modelId: "m" }))).toBe("CONFLICT");
    expect(code(() => closeSession(running))).toBe("INVALID_TRANSITION");
    expect(code(() => endRun(base(), RUN, { kind: "cancelled" }))).toBe("INVALID_TRANSITION");
    expect(endRun(running, RUN, { kind: "failed", code: "PROVIDER_UNAVAILABLE", message: "x" }).events[0]).toMatchObject({
      kind: "model.stream_failed",
      code: "PROVIDER_UNAVAILABLE",
    });
  });

  it("capabilities come from MODE_CAPABILITIES; no mode writes original source", () => {
    for (const m of Mode.options) {
      expect(capabilitiesOf(m)).toBe(MODE_CAPABILITIES[m]);
      expect(capabilitiesOf(m).writeOriginal).toBe(false);
    }
    expect(capabilitiesOf("REVIEWER").writeScratch).toBe(false);
    expect(capabilitiesOf("PLAN").writeScratch).toBe(false);
    expect(capabilitiesOf("CODE").writeScratch).toBe(true);
    expect(capabilitiesOf("ORCHESTRATOR").delegateTasks).toBe(true);
  });
});
