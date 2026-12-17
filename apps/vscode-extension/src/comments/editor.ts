/** Native immutable diff/comment UI. Draft edits remain in untitled documents until approved by the broker. */
import {UserNotice} from "../user-notice.js";
import * as vscode from "vscode";
import {isFileNameOnlyFeedback,REVIEW_FEEDBACK_HINT} from "./feedback.js";
import { randomUUID } from "node:crypto";
import { PatchPath, type PatchView, type ReviewComment } from "@agent-studio/contracts";
import type { ModelUi } from "../model-commands.js";
import { commandInputError, requireWriterSession } from "../safety-command.js";
import { approvePatch, patchOperationLabel, captureDraftRevision, editorStateDigest, verifyPatch, type PatchContext } from "./controls.js";
import { collectGuardedPages } from "../workflow/controls.js";

const SCHEME = "agentstudio-review";
export const PATCH_COMMANDS = {
  draft: "agentStudio.patch.draft", submit: "agentStudio.patch.submit", review: "agentStudio.patch.review",
  addComment: "agentStudio.patch.addComment", addFileComment:"agentStudio.patch.addFileComment", resolveComment: "agentStudio.patch.resolveComment",
  requestChanges: "agentStudio.patch.requestChanges", reject: "agentStudio.patch.reject",
  apply: "agentStudio.patch.apply", rollback: "agentStudio.patch.rollback", finalize: "agentStudio.patch.finalize",
  runTest: "agentStudio.patch.runTest", close: "agentStudio.patch.close",
} as const;
interface Draft { readonly document: vscode.TextDocument; readonly path: string; readonly patchId: string; readonly parent: PatchView | null; readonly context: PatchContext; readonly baseManifestHash: string }
interface Preview { readonly revisionId: string; readonly path: string; readonly side: "old" | "new" }
export interface PatchThreadMetadata { readonly uri: string; readonly startLine: number; readonly endLine: number; readonly comments: readonly { body: string; status: string }[] }

export class PatchEditor implements vscode.Disposable {
  private draft: Draft | undefined;
  private selected: PatchView | undefined;
  private selectedContext: PatchContext | undefined;
  private readonly ownDrafts = new Set<string>();
  private readonly approvalRecords = new Map<string,string>();
  private readonly previews = new Map<string, { readonly ref: Preview; readonly text: string }>();
  private readonly threads: vscode.CommentThread[] = [];
  private readonly threadInfo: PatchThreadMetadata[] = [];
  private readonly controller = vscode.comments.createCommentController("agentStudio.patch", "Agent Studio Patch Review");
  private readonly disposables: vscode.Disposable[];
  private busy = false;
  private blockingComments=0;
  constructor(private readonly context: () => PatchContext, private readonly ui: ModelUi, private readonly trace?:(action:string,revisionId:string|null,detail?:string)=>void) {
    this.disposables = [this.controller, vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: uri => {
        const record=this.approvalRecords.get(uri.toString());if(record!==undefined)return record;
        const item = this.previews.get(uri.toString());
        if (!item) throw new Error("This immutable patch preview is no longer available. Open the revision again.");
        return item.text;
      },
    })];
  }
  get processing():boolean{return this.busy;}
  state(): { draft: { path: string; uri: string } | null; selected: PatchView | null; blockingComments?:number } {
    return { draft: this.draft ? { path: this.draft.path, uri: this.draft.document.uri.toString() } : null, selected: this.selected ?? null,blockingComments:this.blockingComments };
  }
  threadMetadata(): readonly PatchThreadMetadata[] { return this.threadInfo; }
  /** Trusted workflow handoff reuses this review UI and its existing apply/verification guards. */
  async openRevision(revisionId: string, showDiff: boolean|"first"|"all" = "all"): Promise<void> {
    if (this.busy || this.draft && !this.draft.document.isClosed) throw new Error("Close or submit the current patch draft before opening workflow results.");
    this.busy = true;
    try {
      const c = this.checkedContext();
      this.selected = await c.request("patch.get", { sessionId: c.session.id, revisionId });
      c.assertCurrent(); this.selectedContext = c;await this.refreshThreads();
      if(showDiff==="all")await this.reviewAll();
      else if (showDiff) await this.review(showDiff === "first" ? this.selected.revision.files[0]?.path : undefined);
    } finally { this.busy = false; }
  }
  async revisions() { const c = this.context(); return c.request("patch.list", { sessionId: c.session.id }); }
  async comments(): Promise<ReviewComment[]> {
    const c = this.context(); const view = this.selected;
    if (!view) return [];
    return collectGuardedPages(c,async afterId=>{const page=await c.request("patch.comments.list",{sessionId:c.session.id,revisionId:view.revision.id,afterId,limit:32});return {items:page.comments,nextCursor:page.nextCursor};},4096);
  }
  async run(name: keyof typeof PATCH_COMMANDS, resource?:vscode.Uri, suggestedCheck = false): Promise<void> {
    this.trace?.(name,this.selected?.revision.id??null);
    if (this.busy) throw new Error("Another patch review operation is in progress.");
    this.busy = true;
    try {
      if (name === "draft") await this.newDraft();
      else if (name === "submit") await this.submit();
      else if (name === "review") await this.review();
      else if (name === "addComment") await this.addComment();
      else if (name === "addFileComment") {const target=this.reviewTarget(resource);await this.fileComment(target.revisionId,target.path);}
      else if (name === "resolveComment") await this.resolveComment();
      else if (name === "requestChanges" || name === "reject") await this.setState(name === "reject" ? "rejected" : "changes_requested");
      else if (name === "runTest") await this.runTest(suggestedCheck);
      else if (name === "close") {
        if (this.draft && !this.draft.document.isClosed) throw new Error("Submit or close the untitled draft before releasing patch review.");
        const c = this.context(); await c.request("patch.close", { sessionId: c.session.id }); this.selected = undefined; this.clearThreads();
      } else await this.apply(name);
    } finally { this.busy = false; }
  }
  private checkedContext(): PatchContext {
    const c = this.context();
    return { ...c, editorDigest: () => {
      if (!vscode.workspace.isTrusted) throw new Error("Patch actions require a trusted workspace.");
      const documents = vscode.workspace.textDocuments.filter(d => {
        if (d.uri.scheme === SCHEME || this.ownDrafts.has(d.uri.toString())) return false;
        if (d.isUntitled) return d.isDirty;
        const folder = vscode.workspace.getWorkspaceFolder(d.uri);
        return d.uri.scheme === "file" && folder?.uri.fsPath === c.workspaceRoot;
      });
      return editorStateDigest(documents.map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
    } };
  }
  private async pickRevision(): Promise<PatchView | undefined> {
    const c = this.checkedContext();
    let current = false;
    try { this.selectedContext?.assertCurrent(); current = this.selectedContext !== undefined; } catch { /* refresh against a new worker or session */ }
    if (this.selected && current) {
      this.selected = await c.request("patch.get", { sessionId: c.session.id, revisionId: this.selected.revision.id });
      return this.selected;
    }
    const rows = await c.request("patch.list", { sessionId: c.session.id });
    if (rows.length === 0) throw new UserNotice("There is no patch to review yet. Request an edit first.");
    const id = await this.ui.pick(rows.map(r => ({ label: r.id, description: `revision ${r.revision}: ${r.state}`, detail: r.patchDigest, value: r.id })), { title: "Patch revision", placeHolder: "Select an immutable patch revision" });
    if (!id) return undefined;
    c.assertCurrent(); this.selected = await c.request("patch.get", { sessionId: c.session.id, revisionId: id }); this.selectedContext = c;
    return this.selected;
  }
  private async resetScratch(c: PatchContext, parent: PatchView | null): Promise<void> {
    c.assertCurrent(); c.editorDigest();
    const status = await c.request("patch.status", { sessionId: c.session.id });
    if (status.state !== "idle") throw new Error("Complete explicit patch recovery before editing a new revision.");
    await c.request("patch.close", { sessionId: c.session.id });
    await c.request("patch.prepare", { sessionId: c.session.id });
    if (parent) for (const file of parent.revision.files) {
      c.assertCurrent(); c.editorDigest();
      const text = file.afterHash === null ? null : (await c.request("patch.content", { sessionId: c.session.id, revisionId: parent.revision.id, path: file.path, side: "new" })).text;
      await c.request("patch.edit", { sessionId: c.session.id, path: file.path, text });
    }
  }
  private async newDraft(): Promise<void> {
    if (this.draft && !this.draft.document.isClosed) throw new Error("Submit the current draft before creating another.");
    this.draft = undefined;
    const openUris = new Set(vscode.workspace.textDocuments.map(d => d.uri.toString()));
    for (const uri of this.ownDrafts) if (!openUris.has(uri)) this.ownDrafts.delete(uri);
    if (this.ownDrafts.size >= 256) throw new Error("Close old untitled drafts before creating more patch drafts.");
    const c = this.checkedContext(); requireWriterSession(c.session); c.assertCurrent(); c.editorDigest();
    let parent: PatchView | null = null;
    if (this.selected && ["review_pending", "changes_requested"].includes(this.selected.state)) {
      const choice = await this.ui.pick([{ label: "Revise current patch", value: "revise" }, { label: "Start a separate patch", value: "new" }], { title: "Draft revision", placeHolder: "Keep all changed paths and prior comments when revising" });
      if (!choice) return;
      if (choice === "revise") parent = await this.pickRevision() ?? null;
    }
    const path = await this.ui.input({ title: "Draft file change", prompt: "Enter a workspace-relative file path. The draft opens in an untitled editor.", validate: p => PatchPath.safeParse(p).success ? undefined : "Enter a normalized portable relative path." });
    if (path === undefined) return;
    c.assertCurrent(); c.editorDigest(); await this.resetScratch(c, parent);
    const prepared = await c.request("patch.workspace", { sessionId: c.session.id });
    if (!prepared?.strictExecution || prepared.workspaceId !== c.session.workspaceId) throw new Error("Scratch workspace preparation is unavailable.");
    const file = parent?.revision.files.find(f => f.path === path);
    const text = file ? (await c.request("patch.content", { sessionId: c.session.id, revisionId: parent!.revision.id, path, side: "new" })).text : (await c.request("patch.base.content", { sessionId: c.session.id, path })).text;
    c.assertCurrent(); c.editorDigest();
    const document = await vscode.workspace.openTextDocument({ content: text, language: "plaintext" });
    this.ownDrafts.add(document.uri.toString());
    this.draft = { document, path, parent, patchId: parent?.revision.patchId ?? randomUUID(), context: c, baseManifestHash: prepared.snapshotDigest };
    await vscode.window.showTextDocument(document, { preview: false });
    this.ui.info(`Draft ${path} is in an untitled editor. Submit Draft captures it in scratch for review.`);
  }
  private async submit(): Promise<void> {
    const d = this.draft;
    if (!d || d.document.isClosed || !d.document.isUntitled) throw new Error("Open an unsaved Agent Studio draft before submitting.");
    const c = d.context; c.assertCurrent(); c.editorDigest();
    const verify = await this.ui.pick([{ label: "Require verification", value: true }], { title: "Revision verification", placeHolder: "A sandbox test must pass for these exact revision bytes before apply" });
    if (!verify) return;
    const text = d.document.getText(); const version = d.document.version;
    await this.resetScratch(c, d.parent);
    const prepared = await c.request("patch.workspace", { sessionId: c.session.id });
    if (prepared?.snapshotDigest !== d.baseManifestHash) throw new Error("Draft base changed. Recreate the draft against the current base.");
    c.assertCurrent(); c.editorDigest();
    await c.request("patch.edit", { sessionId: c.session.id, path: d.path, text });
    if (d.document.version !== version) throw new Error("The draft changed during capture. Submit it again after reviewing the current text.");
    const scope = [...new Set([...(d.parent?.revision.files.map(f => f.path) ?? []), d.path])];
    const requiredTests = Array.from({ length: Math.max(1, d.parent?.revision.requiredTests.length ?? 0) }, () => randomUUID());
    const captured = await captureDraftRevision(d, version, () => c.request("patch.capture", { sessionId: c.session.id, patchId: d.patchId, scope, requiredTests }));
    this.selected = captured.view;
    this.selectedContext = c; this.draft = captured.draft;
    await this.refreshThreads();
    if (captured.draft) this.ui.warn("The draft changed while capture was pending. The older immutable revision was captured; your newer untitled draft is retained for another submission.");
    await this.reviewAll();
    this.ui.info(`Captured immutable revision ${this.selected.revision.revision}. Review the diff and run required verification before applying.`);
  }
  private previewUri(ref: Preview): vscode.Uri {
    const view = this.selected;
    if (view?.revision.id !== ref.revisionId) throw new Error("Preview revision changed.");
    return vscode.Uri.from({ scheme: SCHEME, path: `/${view.revision.baseManifestHash}/${ref.revisionId}/${ref.side}/${ref.path}` });
  }
  private async loadPreview(c: PatchContext, ref: Preview): Promise<vscode.Uri> {
    const uri = this.previewUri(ref);
    if (!this.previews.has(uri.toString())) {
      if (this.previews.size >= 512) throw new Error("Preview limit reached. Restart the extension to release closed immutable previews.");
      const { text } = await c.request("patch.content", { sessionId: c.session.id, ...ref });
      this.previews.set(uri.toString(), { ref, text });
    }
    return uri;
  }
  private async reviewAll():Promise<void>{
    const view=this.selected;if(!view)throw Error('No selected revision to review.');
    for(const file of view.revision.files){if(this.selected?.revision.id!==view.revision.id)throw Error('Selected revision changed while opening file diffs.');await this.review(file.path);}
  }
  private async review(selectedPath?:string): Promise<void> {
    const view = await this.pickRevision(); if (!view) return;
    const c = this.checkedContext();
    const path = selectedPath ?? await this.ui.pick(view.revision.files.map(f => ({ label: f.path, description: f.beforeHash === null ? "added" : f.afterHash === null ? "deleted" : "modified", value: f.path })), { title: "Patch diff", placeHolder: "Select a changed file; all changed paths are listed" });
    if (!path) return;
    const oldUri = await this.loadPreview(c, { revisionId: view.revision.id, path, side: "old" });
    const newUri = await this.loadPreview(c, { revisionId: view.revision.id, path, side: "new" });
    c.assertCurrent();
    await vscode.commands.executeCommand("vscode.diff", oldUri, newUri, `${path} — revision ${view.revision.revision}`, { preview: false });
    await this.refreshThreads();
  }
  reviewTarget(resource?:vscode.Uri):{revisionId:string;patchDigest:string;path:string}{
    const uri=resource??vscode.window.activeTextEditor?.document.uri;
    const item=uri?this.previews.get(uri.toString()):undefined,view=this.selected;
    if(!item||!view||item.ref.revisionId!==view.revision.id)throw Error('Open the current immutable diff before reviewing this file.');
    return {revisionId:view.revision.id,patchDigest:view.patchDigest,path:item.ref.path};
  }
  async addFileComment(revisionId:string,path:string):Promise<void>{
    if(this.busy)throw Error('Another review operation is in progress.');this.busy=true;
    try{await this.fileComment(revisionId,path);}finally{this.busy=false;}
  }
  private async fileComment(revisionId:string,path:string):Promise<void>{
    if(this.selected?.revision.id!==revisionId||!this.selected.revision.files.some(f=>f.path===path))throw Error('This file is not in the selected diff.');
    await this.review(path);
    await this.addReviewComment({revisionId,path,side:'new'},0,0,true);
  }
  private async addComment():Promise<void>{
    const editor=vscode.window.activeTextEditor,item=editor?this.previews.get(editor.document.uri.toString()):undefined;
    if(!editor||!item||item.ref.revisionId!==this.selected?.revision.id)throw Error('Select lines in the current immutable patch preview before adding feedback.');
    const start=editor.selection.start.line,end=Math.max(start,editor.selection.end.line-(editor.selection.end.character===0&&editor.selection.end.line>start?1:0));
    await this.addReviewComment(item.ref,start,end,false);
  }
  private async addReviewComment(ref:Preview,startLine:number,endLine:number,filewide:boolean):Promise<void>{
    const c=this.checkedContext();c.assertCurrent();const editors=c.editorDigest(),view=this.selected;
    if(!view||view.revision.id!==ref.revisionId||!['review_pending','changes_requested'].includes(view.state))throw Error('Comments require the current unapplied review revision.');
    const body=await this.ui.input({title:filewide?'File review comment':'Line review comment',prompt:filewide?`Describe the requested correction to ${ref.path}. Say what should change, not just the filename.`:'Describe the requested correction or evidence.',validate:s=>s.trim().length===0||s.length>(filewide?4089:4096)?'Enter a nonempty comment within the displayed file review limit.':isFileNameOnlyFeedback(ref.path,s)?REVIEW_FEEDBACK_HINT:undefined});
    if(body===undefined)return;
    const blocking=await this.ui.pick([{label:'Blocking',value:true},{label:'Advisory',value:false}],{title:'Comment importance',placeHolder:'Blocking feedback must be explicitly resolved before apply'});
    if(blocking===undefined)return;
    try{
      c.assertCurrent();if(c.editorDigest()!==editors||this.selected?.revision.id!==ref.revisionId)throw Error('The review context changed while writing the comment.');
      await c.request('patch.comments.add',{sessionId:c.session.id,...ref,startLine,endLine,body:filewide?'[File] '+body:body,blocking});
    }catch(error){
      // Preserve human text on refusal/unknown outcome; never automatically resend it.
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({language:'markdown',content:body}),{preview:false});
      throw error;
    }
    await this.refreshThreads();
  }
  private async resolveComment(): Promise<void> {
    const view = await this.pickRevision(); if (!view) return;
    const comments = (await this.comments()).filter(c => c.status !== "resolved");
    const comment = await this.ui.pick(comments.map(c => ({ label: c.body.slice(0, 120), description: `${c.path}:${c.startLine + 1}; ${c.status}`, detail: c.status === "outdated" ? `Original excerpt: ${c.selectedText}` : c.selectedText, value: c })), { title: "Resolve review comment", placeHolder: "Explicit human resolution retains the original comment and reason" });
    if (!comment) return;
    const resolution = await this.ui.input({ title: "Resolution reason", prompt: "Explain why this comment is resolved. Outdated comments retain their original excerpt.", validate: s => s.length > 0 && s.length <= 4096 ? undefined : "Enter 1–4096 characters." });
    if (resolution === undefined) return;
    const c = this.checkedContext(); c.assertCurrent();
    await c.request("patch.comments.resolve", { sessionId: c.session.id, commentId: comment.id, expectedRevisionId: view.revision.id, resolution });
    await this.refreshThreads();
  }
  private async setState(state: "changes_requested" | "rejected"): Promise<void> {
    const view = await this.pickRevision(); if (!view) return;
    const c = this.checkedContext(); c.assertCurrent();
    this.selected = await c.request("patch.review.setState", { sessionId: c.session.id, revisionId: view.revision.id, expectedDigest: view.patchDigest, state });
    this.ui.info(state === "changes_requested" ? "Changes requested. Revise this patch to retain and remap feedback." : "Patch rejected. No original files changed.");
  }
  private async runTest(suggested: boolean): Promise<void> {
    const view = await this.pickRevision(); if (!view) return;
    const c = this.checkedContext(); requireWriterSession(c.session); c.editorDigest();
    const present=view.revision.files.filter(file=>file.afterHash!==null).map(file=>'/work/'+file.path);
    const argv = suggested&&present.length ? JSON.stringify(['/bin/busybox','ls','--',...present]) : await this.ui.input({ title: "Patch verification command", prompt: "Enter your project test argv, or accept the suggested file-presence check (does not test code behavior). This is a command, not a review comment. To request code changes, cancel and use Send comments to model. Sandbox has BusyBox, not Python/Node.", ...(present.length?{value:JSON.stringify(['/bin/busybox','ls','--',...present])}:{}), placeHolder: '["/bin/sh","/work/scripts/test.sh"]', validate: commandInputError });
    if (argv === undefined) return;
    const result = await verifyPatch(c, view, argv, async detail => {this.trace?.('verification.approval_requested',view.revision.id,detail);const approved=await this.ui.confirm("Approve one patch verification command?",detail,"Approve Once");this.trace?.('verification.approval_decided',view.revision.id,approved?'Approved':'Denied');return approved;}, async operation => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Verifying patch revision", cancellable: true }, (_progress, token) => operation(() => token.isCancellationRequested)));
    if (result) { this.trace?.('verification.finished',view.revision.id,result.tests.map(test=>`${test.state} (exit ${test.exitCode??'unknown'})`).join(', '));this.selected = result; this.ui.info(`Revision verification: ${result.tests.map(t => t.state).join(", ")}.`); }
  }
  private async apply(kind: "apply" | "rollback" | "finalize"): Promise<void> {
    if (this.draft && !this.draft.document.isClosed) throw new Error("Submit the current draft before applying a patch action.");
    const view = await this.pickRevision(); if (!view) return;
    const c = this.checkedContext(); requireWriterSession(c.session);
    if(kind==='apply'){
      const unresolved=(await this.comments()).filter(comment=>comment.status==='outdated'||comment.blocking&&comment.status!=='resolved');c.assertCurrent();
      if(unresolved.length){
        if(await this.ui.confirm('Review comments before file approval',`${unresolved.length} blocking or outdated comment(s) remain. Review the revised diff and explicitly mark satisfied feedback addressed. No project files will be changed in this step.`,'Review comments'))await this.resolveComment();
        this.ui.info('Review comments are retained. When satisfied feedback is resolved, click Approve again to review the exact file changes.');return;
      }
    }
    const label = kind === "apply" ? "Approve and Apply" : kind === "rollback" ? "Approve and Roll Back" : "Approve and Finalize";
    const result = await approvePatch(c, view, kind, async detail => {
      this.trace?.('files.approval_requested',view.revision.id,detail);
      if(this.approvalRecords.size>=64)throw Error('Approval record limit reached. Reload the window before another approval.');
      const uri=vscode.Uri.from({scheme:SCHEME,path:`/approval/${view.revision.id}/${randomUUID()}/approval.txt`});this.approvalRecords.set(uri.toString(),detail);
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:false});
      const paths=view.revision.files.slice(0,4).map(file=>`${patchOperationLabel(file,kind)}: ${c.workspaceRoot}/${file.path}`);
      const shorten=(text:string)=>text.length>180?text.slice(0,90)+' … '+text.slice(-70):text;
      const compact=[`Revision ${view.revision.revision} · ${view.revision.id}`, ...paths.map(shorten),view.revision.files.length>4?`Plus ${view.revision.files.length-4} file(s); see full approval record.`:'',`Exact patch: ${view.patchDigest}`,'Full paths, hashes and verification are open in the read-only approval record. Cancel to inspect it before approving.'].filter(Boolean).join('\n\n');
      const approved=await this.ui.confirm(kind==='apply'?'Approve file changes':kind==='rollback'?'Undo file changes':'Complete file recovery',compact,label);this.trace?.('files.approval_decided',view.revision.id,approved?'Approved':'Denied');return approved;
    });
    if (result) {
      this.trace?.('files.'+result.state,result.revision.id,result.revision.files.map(file=>`${patchOperationLabel(file,kind)}: ${c.workspaceRoot}/${file.path}`).join('\n'));
      this.selected = result;await this.refreshThreads();
      this.ui.info(`Patch state: ${result.state}. Project folder: ${c.workspaceRoot}.`);
      const created=kind==='apply'&&result.state==='applied'?result.revision.files.find(file=>file.beforeHash===null&&file.afterHash!==null):undefined;
      if(created){c.assertCurrent();const uri=vscode.Uri.joinPath(vscode.Uri.file(c.workspaceRoot),created.path);await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:false});}
    }
  }
  private clearThreads(): void { for (const t of this.threads) t.dispose(); this.threads.length = 0; this.threadInfo.length = 0; }
  private async refreshThreads(): Promise<void> {
    const view = this.selected; if (!view) return;
    const c = this.checkedContext(); const comments = await this.comments();this.blockingComments=comments.filter(comment=>comment.status==='outdated'||comment.blocking&&comment.status!=='resolved').length; this.clearThreads();
    for (const comment of comments) {
      const ref: Preview = { revisionId: view.revision.id, path: comment.path, side: comment.side };
      let uri: vscode.Uri; let startLine: number; let endLine: number;
      if (comment.status === "outdated" || !view.revision.files.some(f => f.path === comment.path)) {
        uri = vscode.Uri.from({ scheme: SCHEME, path: `/${view.revision.baseManifestHash}/${view.revision.id}/outdated/${comment.id}/${comment.path}` });
        if (!this.previews.has(uri.toString()) && this.previews.size >= 512) throw new Error("Preview limit reached. Restart the extension to release closed immutable previews.");
        this.previews.set(uri.toString(), { ref, text: `Outdated comment: original excerpt\n\n${comment.selectedText}` });
        startLine = 2; endLine = 2 + Math.max(0, comment.selectedText.split("\n").length - 1);
      } else {
        uri = await this.loadPreview(c, ref); const text = this.previews.get(uri.toString())!.text;
        const max = Math.max(0, text.split("\n").length - 1); startLine = Math.min(comment.startLine, max); endLine = Math.min(comment.endLine, max);
      }
      const content: vscode.Comment = { body: `${comment.body}\n\nStatus: ${comment.status}${comment.resolution ? `\nResolution: ${comment.resolution}` : ""}`, mode: vscode.CommentMode.Preview, author: { name: "Human review" } };
      const thread = this.controller.createCommentThread(uri, new vscode.Range(startLine, 0, endLine, 0), [content]);
      thread.canReply = false; thread.label = `${comment.blocking ? "Blocking" : "Advisory"} · ${comment.status}`;
      thread.state = comment.status === "resolved" ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
      this.threads.push(thread); this.threadInfo.push({ uri: uri.toString(), startLine, endLine, comments: [{ body: comment.body, status: comment.status }] });
    }
  }
  dispose(): void { this.approvalRecords.clear();this.clearThreads(); for (const d of this.disposables) d.dispose(); }
}
