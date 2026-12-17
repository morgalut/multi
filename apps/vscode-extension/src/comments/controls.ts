/** Trusted review controls, independent of VS Code so editor races can be tested. */
import {join} from 'node:path';
import { createHash, randomUUID } from "node:crypto";
import { ActionRequestV2, canonicalActionRequestV2, canonicalJson, type PatchView, type Session, type SafetyRunState } from "@agent-studio/contracts";
import type { RuntimeRequester } from "../rpc-client.js";
import { parseCommandArgv, pollApprovedSafetyRun } from "../safety-command.js";

export interface PatchContext {
  session: Session;
  workspaceRoot: string;
  request: RuntimeRequester["request"];
  assertCurrent(): void;
  editorDigest(): string;
}
export interface EditorVersion { readonly uri: string; readonly version: number; readonly dirty: boolean }
export function editorStateDigest(documents: readonly EditorVersion[]): string {
  if (documents.some(d => d.dirty)) throw new Error("Save or discard unsaved source editors before reviewing a patch action.");
  return createHash("sha256").update(canonicalJson([...documents].sort((a, b) => a.uri.localeCompare(b.uri)))).digest("hex");
}
/** Capture immutable bytes without losing edits made while the native RPC is pending. */
export async function captureDraftRevision<D extends { readonly document: { readonly version: number }; readonly parent: PatchView | null }>(draft: D, capturedVersion: number, capture: () => Promise<PatchView>): Promise<{ view: PatchView; draft: D | undefined }> {
  const view = await capture();
  return { view, draft: draft.document.version === capturedVersion ? undefined : { ...draft, parent: view } };
}
export async function approvePatch(context: PatchContext, view: PatchView, kind: "apply" | "rollback" | "finalize", confirm: (detail: string) => Promise<boolean>): Promise<PatchView | undefined> {
  context.assertCurrent();
  const editorDigest = context.editorDigest();
  const sessionId = context.session.id;
  context.assertCurrent();
  const assessed = await context.request("patch.assess", { sessionId, revisionId: view.revision.id, editorDigest, kind });
  const { request, requestDigest } = assessed;
  if (request.kind !== kind || request.sessionId !== sessionId || request.workspaceId !== context.session.workspaceId ||
    request.mode !== context.session.mode || request.policyVersion !== context.session.policyVersion ||
    request.baseManifestHash !== view.revision.baseManifestHash || view.revision.workspaceId !== context.session.workspaceId ||
    request.revisionId !== view.revision.id || request.patchDigest !== view.patchDigest || request.editorDigest !== editorDigest ||
    createHash("sha256").update(canonicalJson(request)).digest("hex") !== requestDigest) throw new Error("Patch approval binding mismatch.");
  const unchanged = () => {
    context.assertCurrent();
    if (context.editorDigest() !== editorDigest) throw new Error("Source editor versions changed. Review the action again.");
  };
  const detail = [
    ...(kind==='apply'?[`Destination project: ${context.workspaceRoot}`,view.revision.files.map(file=>`${file.afterHash===null?'Delete':file.beforeHash===null?'Create':'Update'}: ${join(context.workspaceRoot,file.path)}`).join('\n')]:[]),
    `Action: ${kind}. Revision ${view.revision.revision}: ${view.revision.id}`,
    `Workspace: ${JSON.stringify(context.workspaceRoot)}\nBase: ${view.revision.baseCommit}\nBase manifest: ${view.revision.baseManifestHash}`,
    `Patch digest: ${view.patchDigest}\nRequest digest: ${requestDigest}\nReview digest: ${request.reviewDigest}`,
    `Changed paths (before → after; null means absent):\n${view.revision.files.map(f => `${JSON.stringify(f.path)}\n${f.beforeHash ?? "null"} → ${f.afterHash ?? "null"}`).join("\n")}`,
    `Tests: ${assessed.view.tests.map(t => `${t.actionId}: ${t.state} (exit ${t.exitCode ?? "unknown"})`).join(", ") || "none required"}`,
    `Comments: ${assessed.commentCount}; unresolved blocking: ${assessed.openBlockingCount}.`,
    `Session: ${sessionId}; mode ${request.mode}; ${context.session.policy}; policy version ${request.policyVersion}.`,
    `Recovery transaction: ${request.transactionId ?? "none"}\nObserved filesystem: ${request.observedStateDigest}\nExpires: ${new Date(request.expiresAt).toISOString()}`,
    "Missing parent folders are created for these approved file paths. Empty folders can remain after undo or interruption; unrelated files are never removed.\nThe broker checks exact approved bytes and current disk state. Backups are retained. Interrupted changes require explicit recovery.",
  ].join("\n\n");
  let decided = false;
  try {
    const yes = await confirm(detail);
    unchanged();
    // A lost response is an unknown decision outcome, not permission to send another decision.
    decided = true;
    const result = await context.request("patch.decide", { sessionId, request, shownDigest: requestDigest, decision: yes ? "approve" : "deny" });
    if (!yes) return undefined;
    if (!result.accepted) throw new Error("The native broker did not accept this approval.");
    unchanged();
    return await context.request("patch.execute", { sessionId, request, editorDigest });
  } catch (error) {
    // A dismissed/stale modal must release an untouched rollback preparation where possible.
    // Never retry execution or hide the original failure if the old scope can no longer deny.
    if (!decided) await context.request("patch.decide", { sessionId, request, shownDigest: requestDigest, decision: "deny" }).catch(() => {});
    throw error;
  }
}

export async function verifyPatch(context: PatchContext, view: PatchView, argvText: string, confirm: (detail: string) => Promise<boolean>, run: (operation: (cancelled: () => boolean) => Promise<SafetyRunState>) => Promise<SafetyRunState>): Promise<PatchView | undefined> {
  context.assertCurrent(); context.editorDigest();
  const test = view.tests.find(t => t.state !== "passed");
  if (!test) throw new Error("This revision has no pending required test. Capture a new revision to run different verification.");
  const prepared = await context.request("patch.workspace", { sessionId: context.session.id });
  if (!prepared?.strictExecution || prepared.snapshotDigest !== view.revision.baseManifestHash) throw new Error("Revision-bound sandbox verification is unavailable for this base.");
  const request = ActionRequestV2.parse({ id: test.actionId, sessionId: context.session.id, taskId: randomUUID(), agentId: `patch-test:${view.patchDigest}`, modelId: "human", workspaceId: context.session.workspaceId, mode: context.session.mode, policyVersion: context.session.policyVersion, snapshotDigest: prepared.snapshotDigest, argv: parseCommandArgv(argvText,context.workspaceRoot), cwd: ".", network: "denied", timeoutMs: 30000, maxOutputBytes: 8192, expiresAt: Date.now() + 120000 });
  const shownDigest = createHash("sha256").update(canonicalActionRequestV2(request)).digest("hex");
  const p = { sessionId: context.session.id, revisionId: view.revision.id, request };
  const assessed = await context.request("patch.test.assess", p);
  if (assessed.requestDigest !== shownDigest) throw new Error("Verification command digest mismatch.");
  const yes = await confirm(`Exact argv: ${JSON.stringify(request.argv)}\nDirectory: scratch root\nNetwork: denied; timeout 30 s; output 8192 bytes\nRevision: ${view.revision.id}\nPatch: ${view.patchDigest}\nBase: ${prepared.baseCommit}\nCommand digest: ${shownDigest}\nSandbox: ${prepared.reason}`);
  context.assertCurrent(); context.editorDigest();
  // Declining grants nothing, so nothing is recorded: the native core accepts one decision per required check,
  // and a recorded refusal would block this check for the whole revision.
  if (!yes) return undefined;
  const decision = await context.request("patch.test.decide", { ...p, shownDigest, decision: "approve" });
  if (!decision.accepted) throw new Error("Verification approval was rejected.");
  const result = await run(async cancelled => {
    context.assertCurrent(); context.editorDigest();
    if (cancelled()) throw new Error("Patch verification cancelled before execution.");
    await context.request("patch.test.start", p);
    context.assertCurrent();
    return pollApprovedSafetyRun({assertCurrent:()=>{context.assertCurrent();context.editorDigest();},cancelled,poll:()=>context.request("patch.test.poll",{sessionId:p.sessionId}),cancel:()=>context.request("patch.test.cancel",{sessionId:p.sessionId}),timeoutMs:request.timeoutMs,intervalMs:100});
  });
  context.assertCurrent();context.editorDigest();
  if (result.state === "failed") throw new Error(result.error ?? "Verification failed.");
  return context.request("patch.test.attach", { sessionId: p.sessionId, revisionId: p.revisionId, actionId: request.id });
}

/** Human-visible direction must match the exact native operation, especially undo. */
export function patchOperationLabel(file:Pick<PatchView['revision']['files'][number],'beforeHash'|'afterHash'>,kind:'apply'|'rollback'|'finalize'):string{
 if(kind==='rollback')return file.beforeHash===null?'Remove new file':file.afterHash===null?'Restore deleted file':'Restore previous file';
 if(kind==='finalize')return 'Confirm applied file';
 return file.afterHash===null?'Delete':file.beforeHash===null?'Create':'Update';
}
