'use strict';
// DISPOSABLE Stage 00 prototype. Not production code; do not extend.
// Demonstrates: virtual preview URIs (TextDocumentContentProvider), native vscode.diff,
// CommentController + commentingRangeProvider, comment threads on BOTH diff sides,
// and a bundled worker started with VS Code's Electron runtime.

const vscode = require('vscode');
const workerClient = require('./workerClient');

const SCHEME = 'agentstudio-proto';

// Synthetic snapshot/revision content. URIs encode snapshot + revision + side (DESIGN 8.2).
const CONTENT = new Map([
  ['/snap-0001/base/sample.ts', 'export function add(a: number, b: number) {\n  return a - b;\n}\n'],
  ['/snap-0001/rev-0001/sample.ts', 'export function add(a: number, b: number) {\n  return a + b;\n}\n'],
]);

function leftUri() {
  return vscode.Uri.from({ scheme: SCHEME, path: '/snap-0001/base/sample.ts', query: 'side=old' });
}
function rightUri() {
  return vscode.Uri.from({ scheme: SCHEME, path: '/snap-0001/rev-0001/sample.ts', query: 'side=new' });
}

function activate(context) {
  const commentingRangeRequests = []; // evidence: which documents VS Code asked about

  const provider = {
    provideTextDocumentContent(uri) {
      return CONTENT.get(uri.path) ?? '';
    },
  };
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME, provider));

  const controller = vscode.comments.createCommentController('agentstudio-proto.review', 'Agent Studio Proto Review');
  controller.commentingRangeProvider = {
    provideCommentingRanges(document) {
      commentingRangeRequests.push(document.uri.toString());
      if (document.uri.scheme !== SCHEME) return [];
      return [new vscode.Range(0, 0, Math.max(0, document.lineCount - 1), 0)];
    },
  };
  context.subscriptions.push(controller);

  const threads = [];
  function makeComment(body) {
    return {
      body: new vscode.MarkdownString(body),
      mode: vscode.CommentMode.Preview,
      author: { name: 'prototype' },
    };
  }

  async function openReviewDiff() {
    const left = leftUri();
    const right = rightUri();
    await vscode.commands.executeCommand('vscode.diff', left, right, 'sample.ts (base ↔ rev-0001)');
    const tOld = controller.createCommentThread(left, new vscode.Range(1, 0, 1, 0), [
      makeComment('OLD side: `a - b` is the original implementation (anchor side=old, line 2).'),
    ]);
    tOld.label = 'old-side';
    tOld.contextValue = 'side=old';
    const tNew = controller.createCommentThread(right, new vscode.Range(1, 0, 1, 0), [
      makeComment('NEW side: proposed `a + b` (anchor side=new, line 2).'),
    ]);
    tNew.label = 'new-side';
    tNew.contextValue = 'side=new';
    tOld.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    tNew.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    threads.push(tOld, tNew);
    return { left, right, threads: [tOld, tNew] };
  }

  context.subscriptions.push(vscode.commands.registerCommand('agentstudioProto.openReviewDiff', openReviewDiff));

  async function workerHandshake(transport, offeredVersions, extra = {}) {
    if (!vscode.workspace.isTrusted) {
      // Fail closed: no process execution in untrusted workspaces.
      return { outcome: 'refused_untrusted' };
    }
    const r = await workerClient.startAndHandshake({
      transport,
      offeredVersions,
      execPath: process.execPath,
      ...extra,
    });
    let pong = null;
    if (r.outcome === 'ack') {
      pong = await workerClient.request(r, 1, 'ping');
      r.child.kill();
    }
    const exitCode = await workerClient.waitExit(r.child);
    return {
      outcome: r.outcome,
      message: r.message,
      pong,
      exitCode,
      hostExecPath: process.execPath,
      hostVersions: { node: process.versions.node, electron: process.versions.electron },
    };
  }

  // Test-only API surface of the disposable prototype.
  return {
    SCHEME,
    controller,
    threads,
    commentingRangeRequests,
    openReviewDiff,
    workerHandshake,
    leftUri,
    rightUri,
  };
}

function deactivate() {}

module.exports = { activate, deactivate };
