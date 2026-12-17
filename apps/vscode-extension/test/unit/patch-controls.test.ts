import { createHash } from "node:crypto";
import { canonicalActionRequestV2, canonicalJson } from "@agent-studio/contracts";
import { describe, expect, it } from "vitest";
import type { PatchActionRequest, PatchView, Session } from "@agent-studio/contracts";
import { approvePatch, verifyPatch, patchOperationLabel, captureDraftRevision, editorStateDigest } from "../../src/comments/controls.js";
import type { PatchContext } from "../../src/comments/controls.js";
const id = "00000000-0000-4000-8000-000000000001";
const hash = "a".repeat(64);
const session = { id, workspaceId: "workspace", mode: "CODE", policy: "MANUAL", policyVersion: 1, status: "active" } as Session;
const view: PatchView = { revision: { id, patchId: id, sessionId: id, workspaceId: "workspace", revision: 1, baseCommit: "a".repeat(40), baseManifestHash: hash, scope: ["a.txt"], requiredTests: [], files: [{ path: "a.txt", beforeHash: hash, afterHash: "b".repeat(64), beforeExecutable: false, afterExecutable: false, beforeMode: 420, afterMode: 420 }] }, patchDigest: hash, state: "review_pending", tests: [] };
function fixture() {
  let generation = 0;
  const calls: string[] = [];
  const request = { id, sessionId: id, workspaceId: "workspace", taskId: id, agentId: "patch-review-ui", modelId: "human", mode: "CODE", policyVersion: 1, revisionId: id, patchDigest: hash, baseManifestHash: hash, reviewDigest: hash, editorDigest: "0", kind: "apply", transactionId: null, observedStateDigest: hash, expiresAt: Date.now() + 10000 } as PatchActionRequest;
  const context: PatchContext = { session, workspaceRoot: "/workspace", assertCurrent: () => {}, editorDigest: () => String(generation), request: (async (method: string) => { calls.push(method); if (method === "patch.assess") return { request, requestDigest: createHash("sha256").update(canonicalJson(request)).digest("hex"), view, commentCount: 0, openBlockingCount: 0 }; if (method === "patch.decide") return { accepted: true }; return view; }) as PatchContext["request"] };
  return { context, calls, change: () => generation++, view, request };
}
describe("patch approval editor guards", () => {
  it("never dispatches a decision or execution while consent is unanswered",async()=>{
    const f=fixture();let answer!:(value:boolean)=>void,shown!:()=>void;const opened=new Promise<void>(resolve=>{shown=resolve;});
    const operation=approvePatch(f.context,f.view,"apply",()=>{shown();return new Promise<boolean>(resolve=>{answer=resolve;});});
    await opened;expect(f.calls).toEqual(["patch.assess"]);answer(false);expect(await operation).toBeUndefined();expect(f.calls).toEqual(["patch.assess","patch.decide"]);
  });
  it("best-effort denies a rejected consent prompt without execution",async()=>{
    const f=fixture();await expect(approvePatch(f.context,f.view,"apply",async()=>{throw Error("consent UI unavailable");})).rejects.toThrow("consent UI unavailable");
    expect(f.calls).toEqual(["patch.assess","patch.decide"]);
  });
  it.each([true,false])("does not send a second decision when its response is lost (approve=%s)",async yes=>{
    const f=fixture(),original=f.context.request;const decisions:string[]=[];
    f.context.request=(async(...args:Parameters<PatchContext["request"]>)=>{
      if(args[0]==="patch.decide"){decisions.push((args[1] as {decision:string}).decision);throw Error("UNKNOWN_OUTCOME: decision response lost");}
      return original(...args);
    }) as PatchContext["request"];
    await expect(approvePatch(f.context,f.view,"apply",async()=>yes)).rejects.toThrow("UNKNOWN_OUTCOME");
    expect(decisions).toEqual([yes?"approve":"deny"]);expect(f.calls).not.toContain("patch.execute");
  });
  it.each([
    { kind: "rollback" }, { sessionId: "00000000-0000-4000-8000-000000000002" },
    { workspaceId: "other-workspace" }, { mode: "ORCHESTRATOR" }, { policyVersion: 2 },
    { baseManifestHash: "b".repeat(64) },
  ] as Partial<PatchActionRequest>[])("rejects self-consistent assessment outside the displayed intent: %j", async changed => {
    const f = fixture(); Object.assign(f.request, changed);
    let shown = false;
    await expect(approvePatch(f.context, f.view, "apply", async () => { shown = true; return true; })).rejects.toThrow("binding mismatch");
    expect(shown).toBe(false);
    expect(f.calls).toEqual(["patch.assess"]);
  });
  it("rejects dirty editors before requesting any approval", async () => {
    const f = fixture(); f.context.editorDigest = () => { throw Error("dirty source"); };
    await expect(approvePatch(f.context, f.view, "apply", async () => true)).rejects.toThrow("dirty source");
    expect(f.calls).toEqual([]);
  });
  it("denies and never executes when document versions change during the modal", async () => {
    const f = fixture();
    await expect(approvePatch(f.context, f.view, "apply", async () => { f.change(); return true; })).rejects.toThrow("editor");
    expect(f.calls).toEqual(["patch.assess", "patch.decide"]);
  });
  it("rechecks context after the approval receipt before execution", async () => {
    const f = fixture(); let checks = 0;
    f.context.assertCurrent = () => { if (++checks === 4) throw Error("policy changed"); };
    await expect(approvePatch(f.context, f.view, "apply", async () => true)).rejects.toThrow("policy changed");
    expect(f.calls).not.toContain("patch.execute");
  });
  it("dismissed confirmation sends explicit denial", async () => {
    const f = fixture(); await approvePatch(f.context, f.view, "apply", async () => false);
    expect(f.calls).toEqual(["patch.assess", "patch.decide"]);
  });
  it("a dirty buffer introduced during approval denies the request", async () => {
    const f = fixture();
    await expect(approvePatch(f.context, f.view, "apply", async () => {
      f.context.editorDigest = () => { throw Error("unsaved source"); }; return true;
    })).rejects.toThrow("unsaved source");
    expect(f.calls).toEqual(["patch.assess", "patch.decide"]);
  });
  it("a source document change while the receipt is issued blocks execute", async () => {
    const f = fixture(); const original = f.context.request;
    f.context.request = (async (...args: Parameters<PatchContext["request"]>) => {
      const result = await original(...args);
      if (args[0] === "patch.decide") f.change();
      return result;
    }) as PatchContext["request"];
    await expect(approvePatch(f.context, f.view, "apply", async () => true)).rejects.toThrow("editor");
    expect(f.calls).toEqual(["patch.assess", "patch.decide"]);
  });
  it("applies once after unchanged editor and scope checks", async () => {
    const f = fixture(); await approvePatch(f.context, f.view, "apply", async detail => { expect(detail).toContain("Destination project: /workspace"); expect(detail).toContain("Update: /workspace/a.txt"); expect(detail).toContain(hash); return true; });
    expect(f.calls).toEqual(["patch.assess", "patch.decide", "patch.execute"]);
  });
  it("editor digests include versions, closed/opened documents and stable order", () => {
    const a = { uri: "file:///workspace/a", version: 1, dirty: false };
    const b = { uri: "file:///workspace/b", version: 2, dirty: false };
    expect(editorStateDigest([a, b])).toBe(editorStateDigest([b, a]));
    expect(editorStateDigest([a])).not.toBe(editorStateDigest([{ ...a, version: 2 }]));
    expect(editorStateDigest([a])).not.toBe(editorStateDigest([a, b]));
    expect(() => editorStateDigest([{ ...a, dirty: true }])).toThrow("unsaved");
  });
});

describe("draft edits while immutable capture is pending", () => {
  it("keeps newer text and draft metadata while selecting the older captured revision", async () => {
    const document = { version: 1, text: "captured text" };
    const draft = { document, parent: null as PatchView | null, path: "a.txt", patchId: id };
    let finish!: (v: PatchView) => void;
    const pending = captureDraftRevision(draft, 1, () => new Promise(resolve => { finish = resolve; }));
    document.version = 2; document.text = "newer unsent text";
    finish(view);
    const result = await pending;
    expect(result.view).toBe(view);
    expect(result.draft?.document.text).toBe("newer unsent text");
    expect(result.draft?.path).toBe("a.txt");
    expect(result.draft?.parent).toBe(view);
  });
  it("releases draft metadata only when the captured document version is still current", async () => {
    const draft = { document: { version: 1 }, parent: null as PatchView | null };
    expect((await captureDraftRevision(draft, 1, async () => view)).draft).toBeUndefined();
  });
});

it('describes undo as removing a new file or restoring prior content, never creating it again',()=>{
 expect(patchOperationLabel({beforeHash:null,afterHash:hash},'apply')).toBe('Create');expect(patchOperationLabel({beforeHash:null,afterHash:hash},'rollback')).toBe('Remove new file');expect(patchOperationLabel({beforeHash:hash,afterHash:null},'rollback')).toBe('Restore deleted file');expect(patchOperationLabel({beforeHash:hash,afterHash:hash},'rollback')).toBe('Restore previous file');
});

it('a declined check sends no decision and can be approved afterwards for the same revision',async()=>{
 const pending={...view,revision:{...view.revision,requiredTests:[id]},tests:[{actionId:id,state:'pending',exitCode:null,requestDigest:null}]} as PatchView;
 const decisions:unknown[]=[],passed={...pending,tests:[{actionId:id,state:'passed',exitCode:0,requestDigest:hash}]} as PatchView;
 const context:PatchContext={session,workspaceRoot:'/workspace',assertCurrent:()=>{},editorDigest:()=>'0',request:(async(method:string,params:{request?:never;decision?:string})=>{
  if(method==='patch.workspace')return {strictExecution:true,snapshotDigest:hash,baseCommit:'a'.repeat(40),reason:'fixture'};
  if(method==='patch.test.assess')return {requestDigest:createHash('sha256').update(canonicalActionRequestV2(params.request!)).digest('hex')};
  if(method==='patch.test.decide'){decisions.push(params.decision);return {accepted:true};}
  return method==='patch.test.attach'?passed:{};
 }) as PatchContext['request']};
 const check=(yes:boolean)=>verifyPatch(context,pending,'["/bin/busybox","true"]',async()=>yes,async()=>({state:'finished'}) as never);
 expect(await check(false)).toBeUndefined();expect(decisions).toEqual([]);
 expect(await check(true)).toBe(passed);expect(decisions).toEqual(['approve']);
});
