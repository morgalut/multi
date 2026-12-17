import { describe, expect, it, vi } from "vitest";
import { RpcRequestError } from "../../src/rpc-client.js";
import { ChatEditController, EDIT_BUDGET, OBSERVE, type ChatEditDeps } from "../../src/workflow/chat-edit.js";
import { ScopeSelectionError, validateDiscoveredPaths } from "../../src/workflow/project-scope.js";
import { ProjectEditScope } from "@agent-studio/contracts";
import { EditView, type EditActionRequest } from "../../src/webview/messages.js";
import type { WorkflowContext } from "../../src/workflow/editor.js";

const SID = "00000000-0000-4000-8000-0000000000a1", OTHER = "00000000-0000-4000-8000-0000000000a2";
const PLAN = "00000000-0000-4000-8000-0000000000b1", TASK = "00000000-0000-4000-8000-0000000000c1", REV = "00000000-0000-4000-8000-0000000000d1", REV2 = "00000000-0000-4000-8000-0000000000d2";
const model = { connectionId: SID, modelId: "local-coder", providerKind: "ollama", capabilityVersion: "e".repeat(64), billing: "local", dataPolicy: "local_only", fallback: null };
type TaskState = "running" | "review_pending" | "failed" | "cancelled" | "interrupted";
type PatchState = "review_pending" | "applied" | "rejected" | "rolled_back";
type TestState = "pending" | "passed" | "failed";

function fixture(opts: { mode?: string; version?: number; picked?: string[] | undefined; states?: TaskState[]; requestError?: unknown; getNull?: boolean } = {}) {
  let requestId = "", polls = 0; const states = opts.states ?? ["running", "review_pending"];
  let session = { id: SID, mode: opts.mode ?? "CODE", status: "active", policyVersion: 1 };
  let editor: string | null = "digest-1", current = true;
  const patchState: { state: PatchState; tests: TestState[] } = { state: "review_pending", tests: ["pending"] };
  const task = (state: TaskState) => ({ id: TASK, sessionId: SID, planRevisionId: PLAN, planDigest: "a".repeat(64), approvalId: requestId, mode: "CODE", policyVersion: 1, model, modelDigest: "f".repeat(64), patchId: SID, patchRevisionId: state === "review_pending" ? REV : null, state, contextDigest: "1".repeat(64), startedAt: "2026-12-14T00:00:00.000Z", finishedAt: null, error: state === "failed" ? { code: "POLICY_DENIED", message: "model edit is outside scope" } : null, usage: null, editCount: state === "running" ? 0 : 1, proposedEdits: [], editsDigest: null });
  const plan = { revision: { id: PLAN, sessionId:SID, instruction: "Rename greet", scope: ["src/a.ts"], model }, planDigest: "a".repeat(64), state: "proposed" };
  const record = () => { const s = states[Math.min(polls, states.length - 1)]!; polls++; return { plan, task: task(s) }; };
  const patchView = (id = REV) => ({ revision: { id, files:[{path:"src/a.ts"}], requiredTests: patchState.tests.map((_, i) => `00000000-0000-4000-8000-00000000000${i}`) }, patchDigest: "9".repeat(64), state: patchState.state, tests: patchState.tests.map((state, i) => ({ actionId: `00000000-0000-4000-8000-00000000000${i}`, state, exitCode: state === "passed" ? 0 : null, requestDigest: null })) });
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === "workflow.model") return { model, modelDigest: "f".repeat(64) };
    if (method === "workflow.edit.request") { requestId = params["requestId"] as string; if (opts.requestError) throw opts.requestError; polls = 0; return { plan, task: task("running") }; }
    if (method === "workflow.edit.get") { if (opts.getNull || params["requestId"] !== requestId) return null; return record(); }
    if (method === "workflow.task.cancel") return task("cancelled");
    if (method === "workflow.task.get") return task("review_pending");
    if (method === "workflow.plan.get") return plan;
    if (method === "workflow.task.list") return { items: [task("review_pending")], nextCursor: null };
    if (method === "patch.get") return patchView(params["revisionId"] as string);
    throw new Error(`unexpected ${method}`);
  });
  const context = (): WorkflowContext => ({ version: opts.version ?? 14, session: session as never, workspaceRoot: "/w", model: model as never, modelDigest: "f".repeat(64), request: request as never, assertCurrent: () => { if (!current) throw new Error("workflow context changed"); }, editorDigest: () => { if (editor === null) throw new Error("Save or discard unsaved source editors first."); return editor; } });
  let selected: string | null = null, selectOverride: string | null = null;
  const patch = {
    addFileComment:vi.fn<(id:string,path:string)=>Promise<void>>().mockResolvedValue(undefined),
    openRevision: vi.fn<(id: string, showDiff?: boolean|"first"|"all") => Promise<void>>(async id => { selected = selectOverride ?? id; }),
    state: vi.fn(() => ({ draft: null, selected: selected ? patchView(selected) as never : null })),
    run: vi.fn(async (name: string) => {
      if (name === "runTest") patchState.tests = patchState.tests.map(() => fx.testOutcome);
      if (name === "apply" && fx.approveApply) patchState.state = "applied";
      if (name === "rollback") patchState.state = "rolled_back";
      if (name === "reject") patchState.state = "rejected";
    }),
  };
  const ui = { pick: vi.fn(async (items: Array<{ value: unknown }>) => items[0]!.value), input: vi.fn(), confirm: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const changed = vi.fn();
  let clock = 0;
  const deps: ChatEditDeps = { context: async () => context(), currentSessionId: () => session.id, chooseFiles: vi.fn(async () => "picked" in opts ? opts.picked : ["src/a.ts"]), patch: patch as never, ui: ui as never, changed, redact: t => t.replace(/sk-[a-z0-9]+/g, "[redacted]"), timing: { now: () => clock, sleep: async ms => { clock += ms; } } };
  const fx = {
    controller: new ChatEditController(deps), request, patch, ui, changed, deps, patchState, testOutcome: "passed" as TestState, approveApply: true,
    setEditor: (d: string | null) => { editor = d; }, setCurrent: (v: boolean) => { current = v; }, setSession: (s: Partial<typeof session>) => { session = { ...session, ...s }; },
    select: (id: string | null) => { selectOverride = id; },
    calls: (...names: string[]) => request.mock.calls.filter(([m]) => names.includes(m)),
    anchor: (action: EditActionRequest["action"]): EditActionRequest => { const v = fx.controller.view()!; return { action, requestId: v.requestId, sessionId: v.sessionId, planRevisionId: v.planRevisionId, planDigest: v.planDigest, taskId: v.taskId, patchRevisionId: v.patchRevisionId }; },
  };
  return fx;
}
const MUTATIONS = ["workflow.edit.request", "workflow.task.cancel", "workflow.task.decide", "workflow.plan.decide", "workflow.task.start"];

describe("ChatEditController request", () => {
  it("sends one exact required-verification request, observes only via edit.get and opens the real native diff", async () => {
    const fx = fixture();
    await fx.controller.request("  Rename greet to welcome  ");
    const sent = fx.calls("workflow.edit.request");
    expect(sent).toHaveLength(1);
    expect(sent[0]![1]).toMatchObject({ sessionId: SID, instruction: "Rename greet to welcome", scope: ["src/a.ts"], verification: "required", budget: { ...EDIT_BUDGET }, expectedModelDigest: "f".repeat(64) });
    expect(sent[0]![1]["requestId"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(fx.request.mock.calls.map(([m]) => m))).toEqual(new Set(["workflow.edit.request", "workflow.edit.get"]));
    expect(fx.patch.openRevision).toHaveBeenCalledWith(REV, "all");
    expect(fx.patch.run).not.toHaveBeenCalled();
    expect(fx.controller.view()).toMatchObject({ requestId: sent[0]![1]["requestId"], planRevisionId: PLAN, taskId: TASK, patchRevisionId: REV, state: "review_pending", verification: "pending", testsRequired: true, uncertain: false, busy: false, editCount: 1 });
  });

  it.each([
    ["PLAN mode", { mode: "PLAN" }, /CODE/],
    ["REVIEWER mode", { mode: "REVIEWER" }, /CODE/],
    ["an older runtime", { version: 13 }, /v14/],
  ])("refuses in %s before picking files or any RPC mutation", async (_name, opts, error) => {
    const fx = fixture(opts);
    await expect(fx.controller.request("edit")).rejects.toThrow(error);
    expect(fx.deps.chooseFiles).not.toHaveBeenCalled();
    expect(fx.calls(...MUTATIONS)).toEqual([]);
  });

  it("does nothing when the picker is cancelled and refuses invalid or out-of-workspace scope", async () => {
    const cancelled = fixture({ picked: undefined });
    await cancelled.controller.request("edit");
    expect(cancelled.calls(...MUTATIONS)).toEqual([]);
    expect(cancelled.controller.view()).toBeNull();
    for (const picked of [[], ["../secret"], ["/etc/passwd"], ["a", "a"], Array.from({ length: 9 }, (_, i) => `f${i}`)]) {
      const fx = fixture({ picked });
      await expect(fx.controller.request("edit")).rejects.toThrow(/1-8 unique files/);
      expect(fx.calls(...MUTATIONS)).toEqual([]);
    }
  });

  it("continues when a clean file was only opened or closed while choosing files", async () => {
    const fx = fixture();
    (fx.deps.chooseFiles as ReturnType<typeof vi.fn>).mockImplementation(async () => { fx.setEditor("digest-2"); return ["src/a.ts"]; });
    await fx.controller.request("edit");
    expect(fx.calls(...MUTATIONS)).toHaveLength(1);
  });

  it("refuses when an editor became dirty while choosing files", async () => {
    const fx = fixture();
    (fx.deps.chooseFiles as ReturnType<typeof vi.fn>).mockImplementation(async () => { fx.setEditor(null); return ["src/a.ts"]; });
    await expect(fx.controller.request("edit")).rejects.toThrow(/unsaved source editors/);
    expect(fx.calls(...MUTATIONS)).toEqual([]);
  });

  it("marks a lost response uncertain, never resends, locks changes and reconciles only with a read-only refresh", async () => {
    const fx = fixture({ requestError: new RpcRequestError("timeout", "UNKNOWN_OUTCOME", "timed out", "workflow.edit.request") });
    await fx.controller.request("edit");
    expect(fx.controller.view()).toMatchObject({ uncertain: true, state: "unknown", taskId: null });
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
    await expect(fx.controller.request("edit again")).rejects.toThrow(/refresh/i);
    await expect(fx.controller.action({ ...fx.anchor("refresh"), action: "apply", planRevisionId: PLAN, planDigest: "a".repeat(64), taskId: TASK })).rejects.toThrow(/out of date/);
    await fx.controller.action(fx.anchor("refresh"));
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
    expect(fx.controller.view()).toMatchObject({ uncertain: false, taskId: TASK, planRevisionId: PLAN });
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("does not treat a missing record as cancellation and does not resend", async () => {
    const fx = fixture({ requestError: new RpcRequestError("closed", "UNKNOWN_OUTCOME", "closed", "workflow.edit.request"), getNull: true });
    await fx.controller.request("edit");
    await fx.controller.action(fx.anchor("refresh"));
    expect(fx.controller.view()).toMatchObject({ uncertain: true, state: "unknown" });
    expect(fx.controller.view()!.error).toMatch(/Nothing was resent/);
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
  });

  it("reports a definite runtime refusal without marking it uncertain", async () => {
    const fx = fixture({ requestError: new RpcRequestError("remote", "STALE_BASE", "model changed", "workflow.edit.request") });
    await expect(fx.controller.request("edit")).rejects.toThrow(/model changed/);
    expect(fx.controller.view()).toMatchObject({ state: "refused", uncertain: false, error: "model changed" });
  });

  it("requests, watches, checks and applies an edit while a chat reply is streaming", async () => {
    const fx = fixture(); fx.setSession({ status: "running" });
    await fx.controller.request("edit"); expect(fx.controller.view()).toMatchObject({ state: "review_pending", stale: false });
    fx.setSession({ status: "active" }); await fx.controller.action(fx.anchor("apply"));
    expect(fx.patch.run.mock.calls).toEqual([["runTest", undefined, true], ["apply"]]); expect(fx.controller.view()).toMatchObject({ state: "applied" });
  });

  it("does not call a running edit stale after one missed status read, but gives up after repeated misses", async () => {
    const fx = fixture(); const sleep = fx.deps.timing!.sleep; let n = 0;
    vi.spyOn(fx.deps.timing!, "sleep").mockImplementation(async ms => { fx.setCurrent(++n !== 1); await sleep(ms); });
    await fx.controller.request("edit"); expect(fx.controller.view()).toMatchObject({ state: "review_pending", stale: false });
    const lost = fixture(); const wait = lost.deps.timing!.sleep;
    vi.spyOn(lost.deps.timing!, "sleep").mockImplementation(async ms => { lost.setCurrent(false); await wait(ms); });
    await lost.controller.request("edit"); expect(lost.controller.view()).toMatchObject({ stale: true });
  });

  it("bounds observation by poll count and monotonic deadline with no mutation retry", async () => {
    const fx = fixture({ states: ["running"] });
    await fx.controller.request("edit");
    const polls = fx.calls("workflow.edit.get").length;
    expect(polls).toBeGreaterThan(0);
    expect(polls).toBeLessThanOrEqual(Math.min(OBSERVE.maxPolls, OBSERVE.deadlineMs / OBSERVE.delayMs));
    expect(fx.calls(...MUTATIONS).map(([m]) => m)).toEqual(["workflow.edit.request"]);
    expect(fx.controller.view()).toMatchObject({ state: "generating", busy: false });
    expect(fx.controller.view()!.error).toMatch(/Refresh/);
  });

  it("allows one active request only", async () => {
    const fx = fixture({ states: ["running"] });
    const first = fx.controller.request("edit");
    await expect(fx.controller.request("second")).rejects.toThrow(/in progress|Finish/);
    await first;
    await expect(fx.controller.request("third")).rejects.toThrow(/Finish, cancel or refresh/);
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
  });

  it("shows a failed staging error redacted and opens no diff", async () => {
    const fx = fixture({ states: ["failed"] });
    await fx.controller.request("use sk-abc123 please");
    expect(fx.controller.view()).toMatchObject({ state: "failed", patchRevisionId: null, instruction: "use [redacted] please" });
    expect(fx.patch.openRevision).not.toHaveBeenCalled();
  });
});

describe("ChatEditController pre-request failures stay visible in the chat", () => {
  type Fx = ReturnType<typeof fixture>;
  const choose = (fx: Fx, impl: () => Promise<string[] | undefined>) => (fx.deps.chooseFiles as ReturnType<typeof vi.fn>).mockImplementation(impl);
  const HINT = /Name the file, e\.g\. 'create tictactoe\.html', or use Choose files\./;
  const MANUAL = /Use Choose files again and select 1-8 files inside the project\./;
  const cases: Array<[string, Parameters<typeof fixture>[0], ((fx: Fx) => void) | null, string, RegExp, RegExp | null]> = [
    ["PLAN mode", { mode: "PLAN" }, null, "failed", /Switch to CODE/, null],
    ["an older runtime", { version: 13 }, null, "failed", /v14/, null],
    ["an unavailable project root for a model-chosen file", {}, fx => choose(fx, () => validateDiscoveredPaths(["games/tictactoe.html"], [], async () => "absent")), "failed", /parent directory is unavailable/, HINT],
    ["a model-chosen file outside the project map", {}, fx => choose(fx, () => validateDiscoveredPaths(["private.ts"], [], async () => "file")), "failed", /outside the bounded project map/, HINT],
    ["a discovery lookup timeout", {}, fx => choose(fx, async () => { throw new ScopeSelectionError("Targeted project lookup timed out. Use Choose files."); }), "failed", /timed out/, HINT],
    ["invalid JSON from project discovery", {}, fx => choose(fx, async () => JSON.parse("not json") as string[]), "failed", /JSON/, HINT],
    ["an invalid project scope from discovery", {}, fx => choose(fx, () => validateDiscoveredPaths([], [], async () => "absent")), "failed", /Invalid project file list/, HINT],
    ["an invalid project scope schema", {}, fx => choose(fx, async () => ProjectEditScope.parse({ paths: [] }).paths), "failed", /Invalid project file list/, HINT],
    ["a definite runtime refusal of discovery", {}, fx => choose(fx, async () => { throw new RpcRequestError("remote", "STALE_BASE", "model changed", "workflow.edit.locate"); }), "refused", /model changed/, null],
    ["a discovery transport failure", {}, fx => choose(fx, async () => { throw new RpcRequestError("timeout", "UNKNOWN_OUTCOME", "timed out", "workflow.edit.locate"); }), "failed", /timed out/, null],
    ["no real model for discovery", {}, fx => choose(fx, async () => { throw new Error("Choose a real model before requesting a project edit."); }), "failed", /real model/, null],
    ["an old discovery runtime", {}, fx => choose(fx, async () => { throw new Error("Automatic project discovery needs the updated runtime. Reload the window, or use Choose files."); }), "failed", /updated runtime/, null],
    ["a workflow context change during discovery", {}, fx => choose(fx, async () => { throw new Error("workflow context changed"); }), "failed", /context changed/, null],
    ["an unsafe selected scope", { picked: ["../secret"] }, null, "failed", /1-8 unique files/, HINT],
    ["an editor change while choosing files", {}, fx => choose(fx, async () => { fx.setEditor(null); return ["src/a.ts"]; }), "failed", /unsaved source editors/, null],
    ["a workflow context change while choosing files", {}, fx => choose(fx, async () => { fx.setCurrent(false); return ["src/a.ts"]; }), "failed", /context changed/, null],
  ];
  it.each(cases)("shows a %s as a card with the real reason, keeps the throw and sends nothing", async (_name, opts, arrange, state, reason, hint) => {
    const fx = fixture(opts); arrange?.(fx);
    await expect(fx.controller.request("make a tic tac toe game")).rejects.toThrow();
    const view = fx.controller.view();
    expect(view).not.toBeNull();
    expect(EditView.safeParse(view).success).toBe(true);
    expect(view).toMatchObject({ state, sessionId: SID, planRevisionId: null, planDigest: null, taskId: null, patchRevisionId: null, busy: false, uncertain: false, stale: false, instruction: "make a tic tac toe game" });
    expect(view!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(view!.error).toMatch(reason);
    if (hint) expect(view!.error).toMatch(hint);
    else { expect(view!.error).not.toMatch(HINT); expect(view!.error).not.toMatch(MANUAL); }
    expect(view!.paths).not.toContain("../secret");
    expect(fx.calls(...MUTATIONS)).toEqual([]);
    expect(fx.controller.busy).toBe(false);
  });

  it("redacts and bounds the failure reason while keeping the hint", async () => {
    const fx = fixture();
    choose(fx, async () => { throw new ScopeSelectionError(`locate failed with sk-abc123 ${"x".repeat(3000)}`); });
    await expect(fx.controller.request("edit")).rejects.toThrow();
    const error = fx.controller.view()!.error!;
    expect(error.length).toBeLessThanOrEqual(1024);
    expect(error).not.toContain("sk-abc123");
    expect(error).toContain("[redacted]");
    expect(error).toMatch(HINT);
  });

  it("uses a manual-selection hint for Choose files failures", async () => {
    const fx = fixture({ picked: ["a", "a"] });
    await expect(fx.controller.request("edit", true)).rejects.toThrow(/1-8 unique files/);
    expect(fx.controller.view()!.error).not.toMatch(HINT);
    expect(fx.controller.view()!.error).toMatch(MANUAL);
    const scripted = fixture();
    choose(scripted, async () => JSON.parse("[oops") as string[]);
    await expect(scripted.controller.request("edit", true)).rejects.toThrow(SyntaxError);
    expect(scripted.controller.view()!.error).toMatch(MANUAL);
  });

  it("adds no file hint to a failure after the selected files validated", async () => {
    const fx = fixture();
    (fx.deps.chooseFiles as ReturnType<typeof vi.fn>).mockImplementation(async () => { fx.setEditor(null); return ["src/a.ts"]; });
    await expect(fx.controller.request("edit")).rejects.toThrow(/unsaved source editors/);
    expect(fx.controller.view()!.paths).toEqual(["src/a.ts"]);
    expect(fx.controller.view()!.error).not.toMatch(HINT);
    const manual = fixture();
    (manual.deps.chooseFiles as ReturnType<typeof vi.fn>).mockImplementation(async () => { manual.setCurrent(false); return ["src/a.ts"]; });
    await expect(manual.controller.request("edit", true)).rejects.toThrow(/context changed/);
    expect(manual.controller.view()!.error).not.toMatch(MANUAL);
  });

  it.each([
    ["a staged diff", async (fx: Fx) => { await fx.controller.request("edit"); }, "review_pending"],
    ["a verified diff", async (fx: Fx) => { await fx.controller.request("edit"); await fx.controller.action(fx.anchor("verify")); }, "review_pending"],
    ["an applied edit", async (fx: Fx) => { await fx.controller.request("edit"); await fx.controller.action(fx.anchor("apply")); }, "applied"],
    ["a runtime-failed task", async (fx: Fx) => { await fx.controller.request("edit"); }, "failed"],
  ] as const)("never replaces %s card (with its real revision controls) by a later pre-send failure", async (_name, arrange, state) => {
    const fx = fixture(state === "failed" ? { states: ["failed"] } : {});
    await arrange(fx);
    const before = fx.controller.view()!;
    expect(before).toMatchObject({ state, taskId: TASK });
    const sent = fx.calls(...MUTATIONS).length;
    choose(fx, () => validateDiscoveredPaths(["games/tictactoe.html"], [], async () => "absent"));
    await expect(fx.controller.request("make tic tac toe")).rejects.toThrow(/parent directory/);
    fx.setSession({ mode: "PLAN" });
    await expect(fx.controller.request("make tic tac toe")).rejects.toThrow(/CODE/);
    expect(fx.controller.view()).toEqual(before);
    expect(fx.calls(...MUTATIONS)).toHaveLength(sent);
  });

  it("replaces an earlier never-sent failure card with the newest failure", async () => {
    const fx = fixture({ version: 13 });
    await expect(fx.controller.request("first")).rejects.toThrow(/v14/);
    const first = fx.controller.view()!;
    await expect(fx.controller.request("second")).rejects.toThrow(/v14/);
    expect(fx.controller.view()!.requestId).not.toBe(first.requestId);
    expect(fx.controller.view()!.instruction).toBe("second");
  });

  it("keeps the sent request id after a definite refusal, and Refresh still reconciles with workflow.edit.get", async () => {
    const fx = fixture({ requestError: new RpcRequestError("remote", "STALE_BASE", "model changed", "workflow.edit.request") });
    await expect(fx.controller.request("edit")).rejects.toThrow(/model changed/);
    const sentId = fx.calls("workflow.edit.request")[0]![1]["requestId"];
    expect(fx.controller.view()).toMatchObject({ requestId: sentId, state: "refused", taskId: null, uncertain: false, error: "model changed" });
    fx.request.mockClear();
    await fx.controller.action(fx.anchor("refresh"));
    const reads = fx.calls("workflow.edit.get").map(([, p]) => p);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(p => p["sessionId"] === SID && p["requestId"] === sentId)).toBe(true);
    expect(fx.calls(...MUTATIONS)).toEqual([]);
  });

  it("still leaves no card when the picker is cancelled", async () => {
    const fx = fixture({ picked: undefined });
    await fx.controller.request("edit");
    expect(fx.controller.view()).toBeNull();
    expect(fx.calls(...MUTATIONS)).toEqual([]);
  });

  it("does not replace an active card when a second request is refused as busy", async () => {
    const fx = fixture({ states: ["running"] });
    let release!: () => void;
    const sleep = vi.spyOn(fx.deps.timing!, "sleep").mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const first = fx.controller.request("edit");
    await vi.waitFor(() => expect(sleep).toHaveBeenCalled());
    const before = fx.controller.view()!;
    expect(before.state).toBe("generating");
    await expect(fx.controller.request("second")).rejects.toThrow(/in progress|Finish/);
    expect(fx.controller.view()).toMatchObject({ requestId: before.requestId, state: "generating" });
    release(); await first;
    const active = fx.controller.view()!;
    await expect(fx.controller.request("third")).rejects.toThrow(/Finish, cancel or refresh/);
    expect(fx.controller.view()).toMatchObject({ requestId: active.requestId, state: active.state });
  });

  it("refresh on a never-sent card is a harmless local no-op; every other action is refused without any command", async () => {
    const fx = fixture({ version: 13 });
    await expect(fx.controller.request("edit")).rejects.toThrow(/v14/);
    const before = fx.controller.view();
    fx.request.mockClear();
    await fx.controller.action(fx.anchor("refresh"));
    expect(fx.controller.view()).toEqual(before);
    for (const action of ["review", "verify", "apply", "rollback", "cancel"] as const) await expect(fx.controller.action(fx.anchor(action))).rejects.toThrow(/never sent/);
    expect(fx.request).not.toHaveBeenCalled();
    expect(fx.patch.run).not.toHaveBeenCalled();
    expect(fx.patch.openRevision).not.toHaveBeenCalled();
  });

  it("allows a new request after a failed card and sends it exactly once", async () => {
    const fx = fixture();
    choose(fx, async () => { throw new Error("Targeted project lookup timed out. Use Choose files."); });
    await expect(fx.controller.request("edit")).rejects.toThrow(/timed out/);
    const failed = fx.controller.view()!;
    choose(fx, async () => ["src/a.ts"]);
    await fx.controller.request("edit");
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
    expect(fx.controller.view()).toMatchObject({ state: "review_pending", taskId: TASK });
    expect(fx.controller.view()!.requestId).not.toBe(failed.requestId);
  });
});

describe("ChatEditController actions", () => {
  const ready = async (opts = {}) => { const fx = fixture(opts); await fx.controller.request("edit"); return fx; };

  it("rejects foreign, stale or unknown anchors before any command", async () => {
    const fx = await ready(); fx.request.mockClear();
    for (const change of [{ taskId: OTHER }, { patchRevisionId: REV2 }, { planDigest: "b".repeat(64) }, { requestId: OTHER }, { sessionId: OTHER }]) await expect(fx.controller.action({ ...fx.anchor("apply"), ...change })).rejects.toThrow(/out of date/);
    expect(fx.request).not.toHaveBeenCalled();
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("apply runs the required verification first and applies only after it passes, through the exact patch approval", async () => {
    const fx = await ready();
    await fx.controller.action(fx.anchor("apply"));
    expect(fx.patch.run.mock.calls.map(([n]) => n)).toEqual(["runTest", "apply"]);
    expect(fx.controller.view()).toMatchObject({ state: "applied", verification: "passed" });
    expect(fx.calls("workflow.task.decide", "workflow.plan.decide")).toEqual([]);
  });

  it("never applies when verification is skipped, still pending or fails", async () => {
    const pending = await ready(); pending.testOutcome = "pending";
    await pending.controller.action(pending.anchor("apply"));
    expect(pending.patch.run.mock.calls.map(([n]) => n)).toEqual(["runTest"]);
    expect(pending.ui.warn).toHaveBeenCalled();
    const failing = await ready(); failing.testOutcome = "failed";
    await failing.controller.action(failing.anchor("apply"));
    expect(failing.patch.run.mock.calls.map(([n]) => n)).toEqual(["runTest"]);
    expect(failing.controller.view()!.verification).toBe("failed");
    await expect(failing.controller.action(failing.anchor("apply"))).rejects.toThrow(/Verification failed/);
    expect(failing.patch.run.mock.calls.map(([n]) => n)).toEqual(["runTest"]);
  });

  it("leaves the original unchanged when the apply approval is denied", async () => {
    const fx = await ready(); fx.approveApply = false; fx.patch.openRevision.mockClear();
    await fx.controller.action(fx.anchor("apply"));
    expect(fx.patch.openRevision.mock.calls.every(args => args[1] === false)).toBe(true);
    expect(fx.patchState.state).toBe("review_pending");
    expect(fx.controller.view()!.state).toBe("review_pending");
    expect(fx.ui.info).toHaveBeenCalledWith(expect.stringMatching(/not changed/));
  });

  it("refuses to act on another native patch selection", async () => {
    const fx = await ready(); fx.select(REV2);
    await expect(fx.controller.action(fx.anchor("apply"))).rejects.toThrow(/selection changed/);
    await expect(fx.controller.action(fx.anchor("rollback"))).rejects.toThrow(/selection changed/);
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("pins mutations to the current workflow context and writer mode", async () => {
    const stale = await ready(); stale.setCurrent(false);
    await expect(stale.controller.action(stale.anchor("apply"))).rejects.toThrow(/context changed/);
    expect(stale.patch.run).not.toHaveBeenCalled();
    const plan = await ready(); plan.setSession({ mode: "PLAN" });
    await expect(plan.controller.action(plan.anchor("apply"))).rejects.toThrow(/CODE/);
    expect(plan.patch.run).not.toHaveBeenCalled();
  });

  it("rolls back only an applied edit via the exact native rollback", async () => {
    const fx = await ready();
    await expect(fx.controller.action(fx.anchor("rollback"))).rejects.toThrow(/Only an applied/);
    await fx.controller.action(fx.anchor("apply"));
    await fx.controller.action(fx.anchor("rollback"));
    expect(fx.patch.run.mock.calls.map(([n]) => n)).toEqual(["runTest", "apply", "rollback"]);
    expect(fx.controller.view()!.state).toBe("rolled_back");
  });

  it("discards a ready diff by rejecting the exact revision and refuses to discard an applied edit", async () => {
    const fx = await ready();
    await fx.controller.action(fx.anchor("cancel"));
    expect(fx.patch.run.mock.calls.map(([n]) => n)).toEqual(["reject"]);
    expect(fx.calls("workflow.task.cancel")).toEqual([]);
    expect(fx.controller.view()!.state).toBe("discarded");
    const applied = await ready(); await applied.controller.action(applied.anchor("apply"));
    await expect(applied.controller.action(applied.anchor("cancel"))).rejects.toThrow(/Roll back/);
  });

  it("cancels a running task by its exact id, even after a mode switch in the same session", async () => {
    const fx = fixture({ states: ["running"] });
    let release!: () => void;
    const sleep = vi.spyOn(fx.deps.timing!, "sleep").mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    const pending = fx.controller.request("edit");
    await vi.waitFor(() => expect(sleep).toHaveBeenCalled());
    fx.setSession({ mode: "PLAN" });
    await fx.controller.action(fx.anchor("cancel"));
    release(); await pending;
    expect(fx.calls("workflow.task.cancel").map(([, p]) => p)).toEqual([{ sessionId: SID, taskId: TASK }]);
    expect(fx.controller.view()!.state).toBe("cancelled");
    expect(fx.controller.busy).toBe(false);
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("review only opens the exact immutable diff", async () => {
    const fx = await ready(); fx.patch.openRevision.mockClear();
    await fx.controller.action(fx.anchor("review"));
    expect(fx.patch.openRevision).toHaveBeenCalledWith(REV, true);
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("hides the card from a foreign session and stops callbacks after dispose", async () => {
    const fx = await ready();
    fx.setSession({ id: OTHER });
    expect(fx.controller.view()).toBeNull();
    fx.setSession({ id: SID });
    expect(fx.controller.view()).not.toBeNull();
    fx.controller.dispose(); fx.changed.mockClear();
    expect(fx.controller.view()).toBeNull();
    expect(fx.changed).not.toHaveBeenCalled();
  });

  it("resumes the actual applied patch state rather than its earlier task review state", async () => {
    const fx = fixture(); await fx.controller.request("edit");
    fx.patchState.state = "applied";
    const fresh = new ChatEditController(fx.deps); await fresh.resume();
    expect(fresh.view()!.state).toBe("applied");
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
    expect(fx.patch.run).not.toHaveBeenCalled();
  });

  it("resumes an existing direct edit from history without regenerating or resending", async () => {
    const fx = fixture();
    await fx.controller.request("edit");
    const fresh = new ChatEditController(fx.deps);
    await fresh.resume();
    expect(fx.calls("workflow.edit.request")).toHaveLength(1);
    expect(fresh.view()).toMatchObject({ taskId: TASK, patchRevisionId: REV, state: "review_pending", instruction: "Rename greet" });
    expect(fx.patch.run).not.toHaveBeenCalled();
  });
});
it('shows the request and locating progress while scope discovery is still pending',async()=>{
 const fx=fixture();let release!:()=>void;
 const choose=vi.spyOn(fx.deps,'chooseFiles').mockImplementation(()=>new Promise(resolve=>{release=()=>resolve(['src/a.ts']);}));
 const pending=fx.controller.request('Create a game');
 try{await vi.waitFor(()=>expect(choose).toHaveBeenCalled());expect(fx.controller.view()).toMatchObject({instruction:'Create a game',state:'locating',paths:[],busy:true});}
 finally{release();await pending;}
});

 it("retains a definite refusal when Refresh finds no runtime task", async () => {
 const fx=fixture({requestError:new RpcRequestError("remote","UNSUPPORTED_ISOLATION","Save files and use a clean Git baseline.","workflow.edit.request")});
 await expect(fx.controller.request("create pong game in python")).rejects.toThrow(/clean Git/);
 fx.request.mockImplementation(async (method: string) => {if(method==="workflow.edit.get")return null;throw Error("Unexpected mutation");});
 await fx.controller.action(fx.anchor("refresh"));
 expect(fx.controller.view()).toMatchObject({state:"refused",uncertain:false,error:"Save files and use a clean Git baseline."});
 });

it('pins the two-model handoff to the displayed failed request and refuses stale/active cards',async()=>{
 const fx=fixture({requestError:new RpcRequestError('remote','UNSUPPORTED_ISOLATION','baseline refused','workflow.edit.request')});await expect(fx.controller.request('create pong game in python')).rejects.toThrow(/baseline/);const anchor=fx.anchor('refresh');expect(fx.controller.collaborationSeed(anchor)).toEqual({instruction:'create pong game in python',scope:['src/a.ts']});expect(()=>fx.controller.collaborationSeed({...anchor,requestId:'11111111-1111-4111-8111-111111111111'})).toThrow(/card changed/);
 const good=fixture();await good.controller.request('edit');expect(()=>good.controller.collaborationSeed(good.anchor('refresh'))).toThrow(/Finish or reconcile/);
});

it('Refresh remains read-only with dirty editors while Apply still requires the writer guard',async()=>{const fx=fixture();await fx.controller.request('edit');const context=fx.deps.context;Object.assign(fx.deps,{readContext:context,context:async()=>{throw Error('Save dirty editors');}});fx.request.mockClear();await fx.controller.action(fx.anchor('refresh'));expect(fx.calls('workflow.edit.get').length).toBeGreaterThan(0);expect(fx.calls(...MUTATIONS)).toEqual([]);await expect(fx.controller.action(fx.anchor('apply'))).rejects.toThrow(/dirty editors/);expect(fx.patch.run).not.toHaveBeenCalledWith('apply');});

it('restores review corrections through persisted task/plan reads without a direct-request replay',async()=>{const fx=fixture();await fx.controller.request('edit');fx.request.mockClear();const fresh=new ChatEditController(fx.deps);await fresh.resume();expect(fx.calls('workflow.task.get')).toHaveLength(1);expect(fx.calls('workflow.plan.get')).toHaveLength(1);expect(fx.calls('workflow.edit.get','workflow.edit.request')).toEqual([]);await fresh.action({...fresh.view()!,action:'refresh'});expect(fx.calls('workflow.plan.get')).toHaveLength(2);});

it('blocks source actions during an active correction while allowing read-only Refresh',async()=>{const fx=fixture();await fx.controller.request('edit');Object.assign(fx.deps,{externalBusy:()=>true});fx.request.mockClear();await expect(fx.controller.action(fx.anchor('apply'))).rejects.toThrow(/active correction/);expect(fx.calls(...MUTATIONS)).toEqual([]);await fx.controller.action(fx.anchor('refresh'));expect(fx.calls('workflow.edit.get').length).toBeGreaterThan(0);});

it('routes a per-file comment to the exact displayed revision without inference and refuses foreign paths/stale cards',async()=>{const fx=fixture();await fx.controller.request('edit');const anchor=fx.anchor('refresh');fx.request.mockClear();await fx.controller.commentFile(anchor,'src/a.ts');expect(fx.patch.addFileComment).toHaveBeenCalledExactlyOnceWith(REV,'src/a.ts');expect(fx.calls(...MUTATIONS)).toEqual([]);await expect(fx.controller.commentFile(anchor,'outside.py')).rejects.toThrow(/outside/);await expect(fx.controller.commentFile({...anchor,patchRevisionId:REV2},'src/a.ts')).rejects.toThrow(/card changed/);expect(fx.patch.addFileComment).toHaveBeenCalledTimes(1);});

describe('retained request recovery',()=>{
 it('continues planning from a refused request without retrying edits or losing its text',async()=>{
  const error=new RpcRequestError('remote','UNSUPPORTED_ISOLATION','workspace must be a clean local Git repository','workflow.edit.request');const f=fixture({requestError:error}),planning=vi.fn(async()=>{});
  f.controller=new ChatEditController({...f.deps,continuePlanning:planning});await expect(f.controller.request('Create a Pong game')).rejects.toBe(error);
  const before=f.calls(...MUTATIONS).length;await f.controller.action(f.anchor('plan'));expect(planning).toHaveBeenCalledExactlyOnceWith('Create a Pong game');expect(f.calls(...MUTATIONS)).toHaveLength(before);expect(f.controller.view()?.instruction).toBe('Create a Pong game');
 });
 it('retries only after an explicit anchored click and keeps uncertain outcomes non-replayable',async()=>{
  const options:{requestError?:unknown}={requestError:new RpcRequestError('remote','STALE_BASE','working tree bytes differ','workflow.edit.request')};const f=fixture(options);
  await expect(f.controller.request('Keep this task')).rejects.toBe(options.requestError);const old=f.anchor('retry');expect(f.calls('workflow.edit.request')).toHaveLength(1);options.requestError=undefined;
  await f.controller.action(old);expect(f.calls('workflow.edit.request')).toHaveLength(2);await expect(f.controller.action(old)).rejects.toThrow(/out of date/);
  const u=fixture({requestError:new RpcRequestError('timeout','UNKNOWN_OUTCOME','lost response','workflow.edit.request')});await u.controller.request('Uncertain task');await expect(u.controller.action(u.anchor('retry'))).rejects.toThrow(/retained request/);expect(u.calls('workflow.edit.request')).toHaveLength(1);
 });
});
