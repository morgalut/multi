/** Read-only review adapter: native diagnostics and plaintext evidence; corrections reuse workflow approval. */
import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalJson, PatchPath, type ReviewerFinding, type ReviewerRecord, type ReviewerScope, type WorkflowPlanView } from "@agent-studio/contracts";
import type { ModelUi, PickItem } from "../model-commands.js";
import type { WorkflowContext } from "../workflow/editor.js";
import { editorStateDigest } from "../comments/controls.js";
import { citationRange, confirmReviewerAction, correctionScopeDisclosure, promptReviewerScope, requireReviewer, scopePaths } from "./controls.js";
import { collectGuardedPages } from "../workflow/controls.js";

const SCHEME = "agentstudio-finding";
const BUDGET = Object.freeze({ maxContextBytes: 32768, maxOutputTokens: 4096, timeoutMs: 30000 });
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const REVIEWER_COMMANDS = {
  reviewFiles: "agentStudio.reviewer.reviewFiles", reviewSelection: "agentStudio.reviewer.reviewSelection", reviewPatch: "agentStudio.reviewer.reviewPatch",
  findings: "agentStudio.reviewer.findings", inspectFinding: "agentStudio.reviewer.inspectFinding", acceptFinding: "agentStudio.reviewer.acceptFinding",
  rejectFinding: "agentStudio.reviewer.rejectFinding", disputeFinding: "agentStudio.reviewer.disputeFinding", resolveFinding: "agentStudio.reviewer.resolveFinding",
  rereview: "agentStudio.reviewer.rereview", createCorrectionPlan: "agentStudio.reviewer.createCorrectionPlan", cancelReview: "agentStudio.reviewer.cancelReview",
  memoryPolicy: "agentStudio.reviewer.memoryPolicy",
} as const;

export class ReviewerEditor implements vscode.TreeDataProvider<ReviewerFinding>, vscode.Disposable {
  private review: ReviewerRecord | undefined;
  private findingRows: ReviewerFinding[] = [];
  private selected: ReviewerFinding | undefined;
  private busy = false;
  private generation = 0;
  private readonly changed = new vscode.EventEmitter<ReviewerFinding | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("agentStudio.reviewer");
  private readonly previews = new Map<string, string>();
  private readonly disposables: vscode.Disposable[];
  constructor(private readonly context: () => WorkflowContext, private readonly ui: ModelUi, private readonly adoptPlan: (view: WorkflowPlanView) => Promise<void>, private readonly selectedPatch: () => string | null) {
    this.disposables = [this.changed, this.diagnostics, vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: uri => { const text = this.previews.get(uri.toString()); if (text === undefined) throw new Error("Open this retained finding again."); return text; },
    }), vscode.workspace.onDidChangeTextDocument(event => { this.generation++; this.diagnostics.delete(event.document.uri); }), vscode.workspace.onDidCloseTextDocument(document => this.diagnostics.delete(document.uri)), vscode.workspace.onDidOpenTextDocument(() => this.publishKnownDiagnostics()), vscode.workspace.onDidSaveTextDocument(() => this.publishKnownDiagnostics())];
  }
  state(): { review: ReviewerRecord | null; findings: readonly ReviewerFinding[]; selectedFinding: ReviewerFinding | null } {
    return { review: this.review ?? null, findings: this.findingRows, selectedFinding: this.selected ?? null };
  }
  contextChanged(): void {
    try {
      const c = this.context();
      if (this.review && (this.review.sessionId !== c.session.id || this.review.workspaceId !== c.session.workspaceId)) { this.review = undefined; this.findingRows = []; this.selected = undefined; this.changed.fire(undefined); }
      if (!this.review || c.session.mode !== "REVIEWER") { this.generation++; this.diagnostics.clear(); }
    }
    catch { this.generation++; this.diagnostics.clear(); }
  }
  getChildren(): ReviewerFinding[] { return this.findingRows; }
  getTreeItem(finding: ReviewerFinding): vscode.TreeItem {
    const item = new vscode.TreeItem(finding.title);
    item.id = finding.id; item.description = `${finding.severity} · ${finding.verification} · ${finding.lifecycle}`;
    item.tooltip = `${finding.citation.path}:${finding.citation.startLine + 1}\nConfidence: ${finding.confidence}; ${finding.introduced}; ${finding.evidenceState}\n${finding.impact}\nCitation validity does not itself prove the semantic claim.`;
    item.iconPath = new vscode.ThemeIcon(finding.lifecycle === "resolved" ? "pass" : finding.lifecycle === "rejected" ? "circle-slash" : "search");
    item.command = { command: REVIEWER_COMMANDS.inspectFinding, title: "Inspect retained finding", arguments: [finding.id] };
    return item;
  }
  private async checkedContext(): Promise<WorkflowContext> {
    const c = this.context(); c.assertCurrent();
    const model = await c.request("reviewer.model", { sessionId: c.session.id }); c.assertCurrent();
    return { ...c, model: model.model, modelDigest: model.modelDigest, editorDigest: () => {
      c.assertCurrent();
      const documents = vscode.workspace.textDocuments.filter(d => {
        if ([SCHEME, "agentstudio-review", "agentstudio-plan"].includes(d.uri.scheme)) return false;
        return d.isUntitled ? d.isDirty : d.uri.scheme === "file" && vscode.workspace.getWorkspaceFolder(d.uri)?.uri.fsPath === c.workspaceRoot;
      });
      return editorStateDigest(documents.map(d => ({ uri: d.uri.toString(), version: d.version, dirty: d.isDirty })));
    } };
  }
  async run(name: keyof typeof REVIEWER_COMMANDS, findingId?: string): Promise<void> {
    if (name === "cancelReview") { await this.cancel(); return; }
    if (this.busy) throw new Error("A read-only review operation is in progress. Cancel it or wait.");
    this.busy = true;
    try {
      if (name === "reviewFiles") {
        const c = await this.checkedContext(); requireReviewer(c.session);
        await promptReviewerScope(c, () => this.ui.input({ title: "Read-only review file scope", prompt: "Enter a JSON array of 1–8 workspace-relative files. No source edits or commands will run.", placeHolder: '["src/hello.ts"]', validate: value => { try { scopePaths(value); return undefined; } catch { return "Enter 1–8 unique portable relative paths."; } } }), (text, pinned) => this.start({ kind: "files", paths: scopePaths(text), patchRevisionId: null, selection: null }, null, pinned));
      } else if (name === "reviewSelection") await this.selection();
      else if (name === "reviewPatch") await this.patch();
      else if (name === "rereview") { const c = await this.checkedContext(); requireReviewer(c.session); const old = await this.chooseReview(c); c.assertCurrent(); if (old) await this.start(old.scope, old.id, c); }
      else if (name === "findings") { await this.refresh(); await vscode.commands.executeCommand("agentStudio.reviewer.focus"); }
      else if (name === "inspectFinding") await this.inspect(findingId);
      else if (name === "createCorrectionPlan") await this.handoff();
      else if (name === "memoryPolicy") {
        const c = await this.checkedContext(); const policy = await c.request("reviewer.memoryPolicy", { sessionId: c.session.id }); c.assertCurrent(); this.ui.info(policy.reason);
      } else await this.disposition(name === "acceptFinding" ? "accepted" : name === "rejectFinding" ? "rejected" : name === "disputeFinding" ? "disputed" : "resolved");
    } finally { this.busy = false; }
  }
  private async includeModel(c: WorkflowContext, scope: ReviewerScope): Promise<boolean | undefined> {
    const extent = scope.selection ? `Whole selected lines ${scope.selection.startLine + 1}–${scope.selection.endLine + 1} in ${JSON.stringify(scope.selection.path)}` : `${scope.kind}: ${JSON.stringify(scope.paths)}`;
    return this.ui.pick([{ label: "Deterministic only", description: "Local static evidence; no provider request", detail: extent, value: false }, { label: "Include selected model", description: `${c.model?.modelId ?? "unknown"} · ${c.model?.billing ?? "unknown"} · ${c.model?.dataPolicy ?? "unknown"}`, detail: `${extent}. Model findings remain unverified candidates; no fallback, tool execution or source writes.`, value: true }], { title: "Read-only review analysis", placeHolder: "Choose whether the declared file/line context may be sent to the selected model" });
  }
  private async start(scope: ReviewerScope, parentReviewId: string | null, c: WorkflowContext): Promise<void> {
    c.assertCurrent(); requireReviewer(c.session); c.editorDigest();
    const digest = c.editorDigest();
    const includeModel = await this.includeModel(c, scope); if (includeModel === undefined) return;
    c.assertCurrent(); if (c.editorDigest() !== digest) throw new Error("Source editors changed while choosing review analysis. Review the scope again.");
    const retained = parentReviewId ? this.selected : undefined;
    this.review = await c.request("reviewer.start", { sessionId: c.session.id, expectedModelDigest: c.modelDigest!, scope, includeModel, budget: BUDGET, parentReviewId });
    c.assertCurrent(); if (c.editorDigest() !== digest) throw new Error("Source editors changed during review capture. Inspect the retained review before another request.");
    this.selected = retained;
    this.review = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Read-only source review", cancellable: true }, async (_progress, cancellation) => {
      let review = this.review!; const deadline = Date.now() + 130000;
      while (review.state === "running") {
        c.assertCurrent();
        if (cancellation.isCancellationRequested) return c.request("reviewer.cancel", { sessionId: c.session.id, reviewId: review.id });
        if (Date.now() > deadline) throw new Error("Review response is uncertain; inspect persisted history before starting another review.");
        await delay(100); c.assertCurrent(); review = await c.request("reviewer.get", { sessionId: c.session.id, reviewId: review.id }); c.assertCurrent();
      }
      return review;
    });
    c.assertCurrent();
    await this.refresh();
    this.ui.info(`Read-only review ${this.review.state}; ${this.findingRows.length} finding(s). Verification, confidence and human disposition are distinct.`);
  }
  private async selection(): Promise<void> {
    const c = await this.checkedContext(); requireReviewer(c.session); c.editorDigest(); const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file" || vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath !== c.workspaceRoot || editor.selection.isEmpty) throw new Error("Select source lines in the trusted workspace before reviewing a selection.");
    const path = vscode.workspace.asRelativePath(editor.document.uri, false); if (!PatchPath.safeParse(path).success) throw new Error("Selection path is unsupported.");
    const startLine = editor.selection.start.line; const endLine = editor.selection.end.line - (editor.selection.end.character === 0 && editor.selection.end.line > startLine ? 1 : 0);
    await this.start({ kind: "selection", paths: [path], patchRevisionId: null, selection: { path, startLine, endLine } }, null, c);
  }
  private async patch(): Promise<void> {
    const c = await this.checkedContext(); requireReviewer(c.session); c.editorDigest();
    let id = this.selectedPatch();
    if (!id) {
      const rows = await c.request("patch.list", { sessionId: c.session.id });
      c.assertCurrent();
      id = await this.ui.pick(rows.map(r => ({ label: r.id, description: `revision ${r.revision}: ${r.state}`, value: r.id })), { title: "Read-only patch review", placeHolder: "Select an immutable patch revision" }) ?? null;
      c.assertCurrent();
    }
    if (!id) return;
    const patch = await c.request("patch.get", { sessionId: c.session.id, revisionId: id }); c.assertCurrent();
    if (patch.revision.files.length > 8) throw new Error("Read-only review currently supports at most eight changed files in a patch.");
    await this.start({ kind: "patch", paths: patch.revision.files.map(f => f.path), patchRevisionId: id, selection: null }, null, c);
  }
  private async chooseReview(pinned?: WorkflowContext): Promise<ReviewerRecord | undefined> {
    const c = pinned ?? await this.checkedContext(); c.assertCurrent();
    let id = this.review?.sessionId === c.session.id ? this.review.id : undefined;
    if (!id) {
      let cursor: string | null = null;
      for (let pages = 0; pages < 128; pages++) {
        const page: { items: ReviewerRecord[]; nextCursor: string | null } = await c.request("reviewer.list", { sessionId: c.session.id, afterId: cursor, limit: 16 }); c.assertCurrent();
        const items: PickItem<{ id: string } | { next: true }>[] = page.items.map(r => ({ label: r.id, description: `${r.scope.kind}; ${r.state}`, value: { id: r.id } }));
        if (page.nextCursor) items.push({ label: "Next page", value: { next: true } });
        const choice = await this.ui.pick(items, { title: "Retained read-only review", placeHolder: "History does not replay analysis or mutation" });
        c.assertCurrent();
        if (!choice) return undefined; if ("id" in choice) { id = choice.id; break; }
        if (page.nextCursor === null || page.nextCursor === cursor) throw new Error("Review history cursor did not advance."); cursor = page.nextCursor;
      }
    }
    if (!id) return undefined;
    this.review = await c.request("reviewer.get", { sessionId: c.session.id, reviewId: id }); c.assertCurrent(); return this.review;
  }
  async refresh(): Promise<void> {
    const review = await this.chooseReview(); if (!review) return;
    const c = await this.checkedContext(); const findings=await collectGuardedPages<ReviewerFinding>(c,afterId=>c.request("reviewer.findings",{sessionId:c.session.id,reviewId:review.id,afterId,limit:16}),128);
    this.findingRows = findings;
    if (this.selected?.sessionId === c.session.id) this.selected = await c.request("reviewer.finding.get", { sessionId: c.session.id, findingId: this.selected.id });
    else this.selected = undefined;
    this.changed.fire(undefined); this.publishDiagnostics(c, review, findings);
  }
  private async chooseFinding(id?: string, forcePick = false): Promise<ReviewerFinding | undefined> {
    await this.refresh(); const c = await this.checkedContext();
    const selectedId = id ?? (forcePick ? undefined : this.selected?.id) ?? await this.ui.pick(this.findingRows.map(f => ({ label: f.title, description: `${f.severity}; ${f.verification}; ${f.lifecycle}`, detail: `${f.citation.path}:${f.citation.startLine + 1}; ${f.confidence} confidence`, value: f.id })), { title: "Review finding", placeHolder: "Select a finding; source citation is not semantic proof" });
    if (!selectedId) return undefined;
    this.selected = await c.request("reviewer.finding.get", { sessionId: c.session.id, findingId: selectedId }); c.assertCurrent(); return this.selected;
  }
  private async inspect(id?: string): Promise<void> {
    const f = await this.chooseFinding(id, id === undefined); if (!f) return;
    const c = await this.checkedContext();
    const origin = await c.request("reviewer.get", { sessionId: c.session.id, reviewId: f.reviewId }); c.assertCurrent();
    if (origin.snapshotDigest !== f.snapshotDigest) throw new Error("Finding provenance does not match the retained review snapshot.");
    const text = [`${f.severity}: ${f.title}`, `Verification: ${f.verification}; confidence: ${f.confidence}; source: ${f.source}`, `Lifecycle: ${f.lifecycle}; evidence: ${f.evidenceState}; ${f.introduced}`, `Review: ${f.reviewId}\nSnapshot: ${f.snapshotDigest}\nFingerprint: ${f.fingerprint}`, `Captured model: ${origin.model.modelId}; billing ${origin.model.billing}; egress ${origin.model.dataPolicy}\nModel analysis requested: ${origin.includeModel}\nDeterministic findings do not imply the selected model was invoked.`, `Citation: ${JSON.stringify(f.citation.path)}:${f.citation.startLine + 1}-${f.citation.endLine + 1} (${f.citation.side})\nFile hash: ${f.citation.fileHash}\n${f.citation.excerpt}`, `Trigger: ${f.trigger}\nImpact: ${f.impact}\nRoot cause: ${f.rootCause}`, `Reproduction/evidence: ${f.reproduction}`, `Suggested correction: ${f.correction}\nAcceptance: ${f.acceptance.join("; ")}`, `Human disposition: ${f.dispositionReason ?? "none"}\nSupersedes: ${f.supersedes ?? "none"}\nResolution review: ${f.resolutionReviewId ?? "none"}`, "Citation validity alone does not prove a semantic claim. No source edits, commands or memory promotion occur from this preview."].join("\n\n");
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${f.snapshotDigest}/${f.reviewId}/${f.id}/${hash(f)}` });
    if (!this.previews.has(uri.toString()) && this.previews.size >= 256) throw new Error("Retained preview limit reached. Restart the extension to release closed previews.");
    this.previews.set(uri.toString(), text); const document = await vscode.workspace.openTextDocument(uri); await vscode.window.showTextDocument(document, { preview: false });
  }
  private async disposition(disposition: "accepted" | "rejected" | "disputed" | "resolved"): Promise<void> {
    const finding = await this.chooseFinding(); if (!finding) return;
    const c = await this.checkedContext(); c.editorDigest();
    const reason = await this.ui.input({ title: "Finding disposition reason", prompt: "Record the evidence and reason. Human acceptance does not change semantic verification.", validate: v => v.trim().length > 0 && v.length <= 4096 ? undefined : "Enter 1–4096 characters." });
    if (reason === undefined) return;
    const labels = { accepted: "Accept Finding", rejected: "Reject Finding", disputed: "Dispute Finding", resolved: "Resolve Finding" };
    const resolutionReviewId = disposition === "resolved" && this.review?.state === "completed" ? this.review.id : null;
    const result = await confirmReviewerAction(c, `${finding.title}\nVerification: ${finding.verification}; ${finding.evidenceState}\nSnapshot: ${finding.snapshotDigest}\nFingerprint: ${finding.fingerprint}\nDecision: ${disposition}\nReason: ${reason}\nResolution review: ${resolutionReviewId ?? "none"}\n\nThis changes retained metadata only. It cannot authorize source edits or prove the finding.`, detail => this.ui.confirm("Record finding disposition?", detail, labels[disposition]), () => c.request("reviewer.disposition", { sessionId: c.session.id, findingId: finding.id, expectedFingerprint: finding.fingerprint, disposition, reason, resolutionReviewId }));
    if (result) { this.selected = result; await this.refresh(); this.ui.info(`Finding ${disposition}; original evidence retained.`); }
  }
  private async handoff(): Promise<void> {
    const finding = await this.chooseFinding(); if (!finding) return;
    const c = await this.checkedContext();
    if (c.session.mode !== "PLAN") throw new Error("Switch to PLAN before creating a correction plan. REVIEWER cannot write scratch or source.");
    if (finding.lifecycle !== "accepted" || !["supported", "reproduced"].includes(finding.verification) || finding.evidenceState !== "current") throw new Error("A correction handoff requires an accepted finding with current supported evidence. Citation validity alone is insufficient.");
    const origin = await c.request("reviewer.get", { sessionId: c.session.id, reviewId: finding.reviewId }); c.assertCurrent();
    const extent = correctionScopeDisclosure(origin.scope, finding.citation.path);
    const result = await confirmReviewerAction(c, `${finding.title}\nVerification: ${finding.verification}; lifecycle: ${finding.lifecycle}\nSnapshot: ${finding.snapshotDigest}\nFingerprint: ${finding.fingerprint}\nModel: ${c.model?.modelId ?? "unknown"}; ${c.model?.billing ?? "unknown"}; ${c.model?.dataPolicy ?? "unknown"}\n\n${extent}\n\nCreate a scoped correction plan. The plan, generated scratch edits, verification and source apply retain separate approvals.`, detail => this.ui.confirm("Create a correction plan for the selected finding?", detail, "Create Correction Plan"), () => c.request("reviewer.handoff", { sessionId: c.session.id, findingId: finding.id, expectedFingerprint: finding.fingerprint, expectedModelDigest: c.modelDigest! }));
    if (result) { await this.adoptPlan(result); await this.refresh(); this.ui.info("Correction plan proposed. Use the existing workflow controls to review and approve it."); }
  }
  private async cancel(): Promise<void> {
    if (!this.review) return; const c = await this.checkedContext();
    this.review = await c.request("reviewer.cancel", { sessionId: c.session.id, reviewId: this.review.id }); c.assertCurrent(); await this.refresh();
  }
  private publishKnownDiagnostics(): void {
    if (!this.review) return;
    try { this.publishDiagnostics(this.context(), this.review, this.findingRows); } catch { this.diagnostics.clear(); }
  }
  private publishDiagnostics(c: WorkflowContext, review: ReviewerRecord, findings: ReviewerFinding[]): void {
    const generation = ++this.generation; this.diagnostics.clear(); const grouped = new Map<string, { uri: vscode.Uri; diagnostics: vscode.Diagnostic[] }>();
    for (const finding of findings) {
      if (finding.evidenceState !== "current" || finding.lifecycle === "resolved" || finding.lifecycle === "rejected" || finding.citation.side === "old" || finding.reviewId !== review.id || finding.snapshotDigest !== review.snapshotDigest || !PatchPath.safeParse(finding.citation.path).success) continue;
      const uri = vscode.Uri.joinPath(vscode.Uri.file(c.workspaceRoot), ...finding.citation.path.split("/"));
      // Original bytes enter the product only through the native read gateway. Inspect
      // buffers the user already opened; do not follow a newly substituted filesystem link.
      const document = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString()); c.assertCurrent();
      if (!document) continue;
      if (document.isDirty || Buffer.byteLength(document.getText()) > 16384) continue;
      const range = citationRange(document.getText(), finding.citation); if (!range) continue;
      const severity = finding.severity === "P0" || finding.severity === "P1" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
      const diagnostic = new vscode.Diagnostic(new vscode.Range(range.startLine, 0, range.endLine, document.lineAt(range.endLine).text.length), `${finding.title}\n${finding.verification}; ${finding.confidence} confidence; ${finding.introduced}. Evidence: ${finding.evidenceState}.`, severity);
      diagnostic.source = "Agent Studio Reviewer"; diagnostic.code = finding.severity;
      const group = grouped.get(uri.toString()) ?? { uri, diagnostics: [] }; group.diagnostics.push(diagnostic); grouped.set(uri.toString(), group);
    }
    if (generation !== this.generation) return;
    for (const group of grouped.values()) this.diagnostics.set(group.uri, group.diagnostics);
  }
  dispose(): void { this.generation++; this.findingRows = []; for (const d of this.disposables) d.dispose(); }
}
