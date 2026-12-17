import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, PatchRuntimeMethods, type PatchView, type Session } from "@agent-studio/contracts";
import { FakeModel } from "../src/adapters/fake-model.js";
import type { NativeSafetyConnection } from "../src/adapters/native-safety.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { ReviewService } from "../src/review/review-service.js";
import { anchorComment } from "../src/review/comments.js";
import { fixedClock, seqIds, tempDir, type TempDir } from "./helpers.js";

const digest = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
let tmp: TempDir, uow: SqliteUnitOfWork, service: RuntimeService, review: ReviewService, session: Session, view: PatchView;
const ids = seqIds(41);
type NativeRequest = (method: string, params: unknown) => Promise<unknown>;
let native: { request: ReturnType<typeof vi.fn<NativeRequest>>; close: ReturnType<typeof vi.fn> }, release: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  tmp = tempDir();
  uow = SqliteUnitOfWork.open(tmp.db, { ids, clock: fixedClock() });
  service = new RuntimeService({allowTestModels:true, uow, ids, clock: fixedClock(), model: new FakeModel() });
  session = await service.handle("session.create", { workspaceId: "fixture", mode: "CODE", policy: "MANUAL" }) as Session;
  const revision = { id: ids.uuid(), patchId: ids.uuid(), sessionId: session.id, revision: 1, workspaceId: session.workspaceId,
    baseCommit: "a".repeat(40), baseManifestHash: "b".repeat(64), scope: ["a.ts"], requiredTests: [],
    files: [{ path: "a.ts", beforeHash: "c".repeat(64), afterHash: "d".repeat(64), beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 }] };
  view = { revision, patchDigest: digest(revision), state: "review_pending", tests: [] };
  native = { request: vi.fn<NativeRequest>(async (method: string, p: unknown) => {
    const input = p as { request: unknown; decision: string };
    if (method === "patch.revision.get") return view;
    if (method === "patch.revisions") return [{ id: view.revision.id, patchId: view.revision.patchId, sessionId: view.revision.sessionId, revision: 1, patchDigest: view.patchDigest, state: view.state }];
    if (method === "patch.status") return { state: "idle", transactionId: null, revisionId: null, observedStateDigest: "e".repeat(64) };
    if (method === "patch.assess") return { requestDigest: digest(input.request) };
    if (method === "patch.decide") return { receipt: input.decision === "deny" ? null : { token: "f".repeat(64), requestDigest: digest(input.request), expiresAt: Date.now() + 60000, singleUse: true } };
    if (method === "patch.content") return { text: "selected\n" };
    if (method === "patch.execute") return { state: "applied", revisionId: revision.id };
    throw new Error(`Unexpected native method ${method}`);
  }), close: vi.fn() };
  release = vi.fn();
  review = new ReviewService({ service, uow, ids, safety: { acquirePatch: async () => ({ native: native as unknown as NativeSafetyConnection, release }) } });
});
afterEach(async () => { review.close(); await service.dispose(); uow.close(); tmp.cleanup(); });
const get = () => review.handle("patch.get", { sessionId: session.id, revisionId: view.revision.id });
const assess = async () => PatchRuntimeMethods["patch.assess"].result.parse(await review.handle("patch.assess", { sessionId: session.id, revisionId: view.revision.id, editorDigest: "1".repeat(64), kind: "apply" }));

describe("scoped revision review", () => {
  it("keeps one exact approval valid while a chat reply starts and ends, and applies once", async () => {
    const approved = await assess(); let finish!: () => void; const open = new Promise<void>(resolve => { finish = resolve; });
    const { runId } = await service.handle("chat.send", { sessionId: session.id, text: "hello" }) as { runId: string };
    await review.handle("patch.decide", { sessionId: session.id, request: approved.request, shownDigest: approved.requestDigest, decision: "approve" });
    const original = native.request.getMockImplementation()!;
    native.request.mockImplementation(async (method, p) => { if (method === "patch.execute") await open; return original(method, p); });
    const applying = review.handle("patch.execute", { sessionId: session.id, request: approved.request, editorDigest: approved.request.editorDigest });
    await service.settled(runId); finish(); await expect(applying).resolves.toBeDefined();
    expect(native.request.mock.calls.filter(([method]) => method === "patch.execute")).toHaveLength(1); expect(release).not.toHaveBeenCalled();
  });
  it("does not let another conversation release uncaptured file changes", async () => {
    await get(); native.request.mockRejectedValueOnce(new Error("lost response"));
    await expect(review.handle("patch.edit", { sessionId: session.id, path: "a.ts", text: "proposal" })).rejects.toThrow("lost response");
    const other = await service.handle("session.create", { workspaceId: "fixture", mode: "CODE", policy: "MANUAL" }) as Session;
    await expect(review.handle("patch.list", { sessionId: other.id })).rejects.toMatchObject({ code: "CONFLICT" }); expect(release).not.toHaveBeenCalled();
  });
  it("never implicitly discards an uncaptured scratch edit after an uncertain edit result", async () => {
    await get(); native.request.mockRejectedValueOnce(new Error("lost response"));
    await expect(review.handle("patch.edit", { sessionId: session.id, path: "a.ts", text: "proposal" })).rejects.toThrow("lost response");
    expect(() => review.assertScratchCaptured()).toThrow();
    await expect(review.withExclusive(async () => "must not reset scratch")).rejects.toMatchObject({ code: "CONFLICT" });
    await review.handle("patch.close", { sessionId: session.id });
    expect(() => review.assertScratchCaptured()).not.toThrow();
  });
  it("holds the existing patch lease across a materialization callback and revokes the callback port afterward", async () => {
    let releaseStep!: () => void, entered!: () => void;
    const inside = new Promise<void>(resolve => { entered = resolve; });
    const step = new Promise<void>(resolve => { releaseStep = resolve; });
    let escaped!: (method: string, params: unknown) => Promise<unknown>;
    const materialization = review.withExclusive(async request => { escaped = request; entered(); await step; return request("patch.get", { sessionId: session.id, revisionId: view.revision.id }); });
    await inside;
    await expect(get()).rejects.toMatchObject({ code: "CONFLICT" });
    releaseStep(); await materialization;
    await expect(escaped("patch.get", { sessionId: session.id, revisionId: view.revision.id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await get()).toMatchObject({ revision: { id: view.revision.id } });
  });
  it("blocks an orchestration patch before any native apply approval when its standalone reviewer gate is absent", async () => {
    const read = uow.read.bind(uow);
    vi.spyOn(uow, "read").mockImplementation(fn => read(tx => fn({ ...tx, orchestration: { ...tx.orchestration, runs: () => [{ patchId: view.revision.patchId, reviewerReviewId: null }] as never } })));
    await expect(assess()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(native.request.mock.calls.some(([method]) => method === "patch.assess")).toBe(false);
  });
  it.each(["running", "wrong_revision", "partial_scope", "finding"])("refuses %s orchestration review evidence at the original-apply gate", async problem => {
    const reviewId = ids.uuid(), read = uow.read.bind(uow);
    const record = { id: reviewId, state: problem === "running" ? "running" : "completed", sessionId: session.id, workspaceId: session.workspaceId, baseCommit: view.revision.baseCommit, baseManifestHash: view.revision.baseManifestHash, scope: { kind: "patch", patchRevisionId: problem === "wrong_revision" ? ids.uuid() : view.revision.id, paths: problem === "partial_scope" ? [] : ["a.ts"] } };
    vi.spyOn(uow, "read").mockImplementation(fn => read(tx => fn({ ...tx, orchestration: { ...tx.orchestration, runs: () => [{ patchId: view.revision.patchId, reviewerReviewId: reviewId }] as never }, reviewer: { ...tx.reviewer, review: () => record as never, findings: () => problem === "finding" ? [{}] as never : [] } })));
    await expect(assess()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(native.request.mock.calls.some(([method]) => method === "patch.assess")).toBe(false);
  });
  it("does not expose another session's revision or list entries in the same workspace", async () => {
    view = { ...view, revision: { ...view.revision, sessionId: ids.uuid() } };
    view = { ...view, patchDigest: digest(view.revision) };
    await expect(get()).rejects.toMatchObject({ code: "POLICY_DENIED" });
    expect(await review.handle("patch.list", { sessionId: session.id })).toEqual([]);
    expect(uow.read(tx => tx.review.get(view.revision.id))).toBeUndefined();
  });

  it("invalidates exact approval when comments change and never dispatches the old receipt", async () => {
    const approved = await assess();
    await review.handle("patch.decide", { sessionId: session.id, request: approved.request, shownDigest: approved.requestDigest, decision: "approve" });
    await review.handle("patch.comments.add", { sessionId: session.id, revisionId: view.revision.id, path: "a.ts", side: "new", startLine: 0, endLine: 0, body: "Check this line", blocking: true });
    await expect(review.handle("patch.execute", { sessionId: session.id, request: approved.request, editorDigest: approved.request.editorDigest })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(native.request.mock.calls.some(([method]) => method === "patch.execute")).toBe(false);
    expect(uow.read(tx => tx.review.comments(view.revision.id))).toHaveLength(1);
  });

  it("rejects altered revision requests, editor digests and repeated execution", async () => {
    const approved = await assess();
    await expect(review.handle("patch.decide", { sessionId: session.id, request: { ...approved.request, patchDigest: "2".repeat(64) }, shownDigest: approved.requestDigest, decision: "approve" })).rejects.toMatchObject({ code: "STALE_BASE" });
    await review.handle("patch.decide", { sessionId: session.id, request: approved.request, shownDigest: approved.requestDigest, decision: "approve" });
    await expect(review.handle("patch.execute", { sessionId: session.id, request: approved.request, editorDigest: "3".repeat(64) })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    await review.handle("patch.execute", { sessionId: session.id, request: approved.request, editorDigest: approved.request.editorDigest });
    await expect(review.handle("patch.execute", { sessionId: session.id, request: approved.request, editorDigest: approved.request.editorDigest })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(native.request.mock.calls.filter(([method]) => method === "patch.execute")).toHaveLength(1);
  });

  it("rechecks session scope after an asynchronous native response before persistence", async () => {
    native.request.mockImplementationOnce(async () => {
      uow.write(tx => tx.sessions.update({ ...session, mode: "PLAN", policyVersion: 1 }));
      return view;
    });
    await expect(get()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(uow.read(tx => tx.review.get(view.revision.id))).toBeUndefined();
    expect(release).toHaveBeenCalledOnce();
  });

  it("persists comment history and forbids replacement of reviewed bytes or anchors", async () => {
    await get();
    const comment = anchorComment({ id: ids.uuid(), revisionId: view.revision.id, patchId: view.revision.patchId, path: "a.ts", side: "new", startLine: 0, endLine: 0, body: "Keep this feedback", blocking: true }, "selected\n");
    uow.write(tx => tx.review.saveComment(comment));
    expect(() => uow.read(tx => tx.review.save({ ...view, state: "rejected" }))).toThrow();
    expect(() => uow.write(tx => tx.review.save({ ...view, revision: { ...view.revision, baseManifestHash: "9".repeat(64) } }))).toThrow();
    expect(() => uow.write(tx => tx.review.saveComment({ ...comment, body: "silently replaced" }))).toThrow();
    expect(() => uow.write(tx => tx.review.saveComment({ ...comment, id: ids.uuid(), patchId: ids.uuid() }))).toThrow();
    expect(() => uow.write(tx => tx.review.saveComment({ ...comment, id: ids.uuid(), supersedes: ids.uuid() }))).toThrow();
    uow.write(tx => tx.review.saveComment({ ...comment, status: "resolved", resolution: "Human reviewed" }));
    expect(uow.read(tx => tx.review.comment(comment.id))).toMatchObject({ ...comment, status: "resolved", resolution: "Human reviewed" });
  });

  it("rolls back review data and its event together when persistence fails", async () => {
    await get();
    const before = uow.read(tx => tx.events.replay(session.id, 0, 100));
    expect(() => service.reviewTransaction(session.id, { kind: "patch.review_changed", revisionId: view.revision.id, patchDigest: view.patchDigest, change: "state", commentId: null }, tx => {
      tx.review.save({ ...view, state: "rejected" });
      throw new Error("injected failure");
    })).toThrow("injected failure");
    expect(uow.read(tx => tx.review.get(view.revision.id))?.state).toBe("review_pending");
    expect(uow.read(tx => tx.events.replay(session.id, 0, 100))).toEqual(before);
  });

  it.each(["persistence", "content"])("recovers feedback as outdated after native capture succeeds but %s fails", async failure => {
    const first = view;
    const added = await review.handle("patch.comments.add", { sessionId: session.id, revisionId: first.revision.id, path: "a.ts", side: "new", startLine: 0, endLine: 0, body: "Do not lose this feedback", blocking: true });
    const secondRevision = { ...first.revision, id: ids.uuid(), revision: 2 };
    const second: PatchView = { ...first, revision: secondRevision, patchDigest: digest(secondRevision) };
    const original = native.request.getMockImplementation()!;
    native.request.mockImplementation(async (method: string, p: unknown) => {
      if (method === "patch.capture") { view = second; return second; }
      if (failure === "content" && method === "patch.content") throw new Error("injected content failure");
      return original(method, p);
    });
    const failSave = failure === "persistence" ? vi.spyOn(service, "reviewTransaction").mockImplementationOnce(() => { throw new Error("injected persistence failure"); }) : undefined;
    await expect(review.handle("patch.capture", { sessionId: session.id, patchId: first.revision.patchId, scope: ["a.ts"], requiredTests: [] })).rejects.toBeDefined();
    failSave?.mockRestore();
    expect(uow.read(tx => tx.review.get(second.revision.id))).toBeUndefined();
    review.close();
    review = new ReviewService({ service, uow, ids, safety: { acquirePatch: async () => ({ native: native as unknown as NativeSafetyConnection, release }) } });
    await get();
    const recovered = uow.read(tx => tx.review.comments(second.revision.id));
    expect(recovered).toMatchObject([{ body: "Do not lose this feedback", status: "outdated", blocking: true, supersedes: (added as { id: string }).id }]);
    expect(uow.read(tx => tx.review.comments(first.revision.id))).toHaveLength(1);
    await expect(assess()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
  });
});
