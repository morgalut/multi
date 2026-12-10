import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ActionRequestV2, Request, canonicalActionRequestV2, type SafetyRunState, type Session } from "@agent-studio/contracts";
import { RpcClient } from "../../src/rpc-client.js";
import { parseCommandArgv, requireCommandSession, runIsolatedCommand, type SafetyCommandUi } from "../../src/safety-command.js";
import { FakeTransport } from "./helpers.js";

const session: Session = {
  id: "00000000-0000-4000-8000-000000000001",
  workspaceId: "workspace",
  mode: "CODE",
  policy: "AUTO",
  policyVersion: 3,
  status: "active",
  createdAt: "2026-12-08T12:00:00.000Z",
};

describe("isolated command input", () => {
  it("preserves argv token boundaries, whitespace and empty arguments", () => {
    expect(parseCommandArgv('["/usr/bin/printf","%s","a b",""]')).toEqual(["/usr/bin/printf", "%s", "a b", ""]);
  });

  it.each(["echo hello", '"echo hello"', "[", "[]", '[""]', '["echo",1]', '["echo","\\u0000"]'])("rejects unstructured or invalid argv %s", (value) => {
    expect(() => parseCommandArgv(value)).toThrow(/JSON.*argv|argv.*JSON/);
  });

  it.each([null, { ...session, mode: "PLAN" }, { ...session, mode: "REVIEWER" }, { ...session, status: "running" }] as const)("requires an active write-capable session regardless of Auto policy %#", (current) => {
    expect(() => requireCommandSession(current)).toThrow();
  });

  it("accepts active CODE and ORCHESTRATOR sessions", () => {
    expect(requireCommandSession(session)).toBe(session);
    const orchestrator = { ...session, mode: "ORCHESTRATOR" } as const;
    expect(requireCommandSession(orchestrator)).toBe(orchestrator);
  });
});

function flow({ digestMismatch = false, decision = "approve", cancelled = false }: {
  digestMismatch?: boolean;
  decision?: "approve" | "deny";
  cancelled?: boolean;
} = {}) {
  const transport = new FakeTransport();
  const rpc = new RpcClient(transport, { protocolVersion: 2 });
  const endState: SafetyRunState = {
    state: "finished", stdout: "done", stderr: "", exitCode: 0, cancelled,
    timedOut: false, outputExceeded: false, error: null,
  };
  transport.onSend = (message) => {
    const { id, method, params } = Request.parse(message);
    const answer = (result: unknown) => transport.deliver({ type: "response", id, result });
    switch (method) {
      case "safety.prepare": return answer({
        snapshotDigest: "a".repeat(64), workspaceId: session.workspaceId, baseCommit: "b".repeat(40),
        strictExecution: true, reason: "", identity: { target: "x86_64-unknown-linux-gnu", sha256: "c".repeat(64) },
      });
      case "safety.assess": {
        const request = ActionRequestV2.parse((params as { request: unknown }).request);
        const requestDigest = createHash("sha256").update(canonicalActionRequestV2(request)).digest("hex");
        return answer({ requestDigest: digestMismatch ? "d".repeat(64) : requestDigest, requiresApproval: true });
      }
      case "safety.decide": {
        const input = params as { request: ActionRequestV2; shownDigest: string; decision: "approve" | "deny" };
        return answer({ receipt: input.decision === "deny" ? null : {
          token: "e".repeat(64), requestDigest: input.shownDigest, expiresAt: input.request.expiresAt, singleUse: true,
        } });
      }
      case "safety.start": return answer({ state: "running" });
      case "safety.cancel": return answer({ cancelled: true });
      case "safety.poll": return answer(endState);
      default: throw new Error("unexpected test method");
    }
  };
  const confirm = vi.fn<SafetyCommandUi["confirm"]>(async () => decision);
  const showResult = vi.fn();
  const ui: SafetyCommandUi = {
    promptArgv: async () => '["/usr/bin/printf","%s","\\u202ehidden"]',
    confirm, showResult, recordDecision: vi.fn(),
    progress: async (run) => run({ get isCancellationRequested() { return cancelled && transport.sent.some((raw) => Request.parse(raw).method === "safety.start"); } }),
  };
  const assertCurrent = vi.fn();
  const context = { session, workspaceRoot: "/workspace", request: rpc.request.bind(rpc), assertCurrent };
  return { context, ui, confirm, showResult, endState, sent: () => transport.sent.map((raw) => Request.parse(raw)) };
}

describe("isolated command approval", () => {
  it("rejects safety requests locally on a v1 connection", async () => {
    const transport = new FakeTransport();
    const rpc = new RpcClient(transport);
    await expect(rpc.request("safety.prepare", { sessionId: session.id })).rejects.toMatchObject({ code: "UNSUPPORTED_ISOLATION" });
    expect(transport.sent).toEqual([]);
  });

  it("reviews exact arguments, digest and scope even in Auto, then requests one dispatch", async () => {
    const { context, ui, confirm, showResult, sent, endState } = flow();
    await runIsolatedCommand(context, ui);
    const calls = sent();
    expect(calls.map((request) => request.method)).toEqual(["safety.prepare", "safety.assess", "safety.decide", "safety.start", "safety.poll"]);
    const approved = calls[2]?.params as { request: ActionRequestV2; shownDigest: string; decision: string };
    expect(approved.decision).toBe("approve");
    expect(calls[3]?.params).toMatchObject({ request: approved.request, token: "e".repeat(64) });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Exact argv: ["/usr/bin/printf","%s","\\u202ehidden"]'));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(approved.shownDigest));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Network: denied"));
    expect(showResult).toHaveBeenCalledWith(endState, expect.objectContaining({ requestDigest: approved.shownDigest, sessionId: session.id }));
  });

  it("records denial without dispatching", async () => {
    const { context, ui, sent, showResult } = flow({ decision: "deny" });
    await runIsolatedCommand(context, ui);
    expect(sent().map((request) => request.method)).toEqual(["safety.prepare", "safety.assess", "safety.decide"]);
    expect(sent()[2]?.params).toMatchObject({ decision: "deny" });
    expect(showResult).not.toHaveBeenCalled();
  });

  it("fails closed on digest mismatch before requesting human approval", async () => {
    const { context, ui, sent, confirm } = flow({ digestMismatch: true });
    await expect(runIsolatedCommand(context, ui)).rejects.toThrow(/different command digest/);
    expect(sent().map((request) => request.method)).toEqual(["safety.prepare", "safety.assess"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not submit approval if the session changes while the modal is open", async () => {
    const { context, ui, confirm, sent } = flow();
    confirm.mockImplementationOnce(async () => {
      context.assertCurrent.mockImplementation(() => { throw new Error("policy changed"); });
      return "approve";
    });
    await expect(runIsolatedCommand(context, ui)).rejects.toThrow("policy changed");
    expect(sent().map((request) => request.method)).toEqual(["safety.prepare", "safety.assess"]);
  });

  it("honors cancellation after dispatch and reports the broker result", async () => {
    const { context, ui, sent, showResult, endState } = flow({ cancelled: true });
    await runIsolatedCommand(context, ui);
    expect(sent().map((request) => request.method).slice(-3)).toEqual(["safety.start", "safety.cancel", "safety.poll"]);
    expect(showResult).toHaveBeenCalledWith(endState, expect.objectContaining({ sessionId: session.id }));
  });
});
