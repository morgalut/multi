'use strict';
const assert = require('node:assert/strict');
const vscode = require('vscode');
const { MAX_MESSAGE_BYTES } = require('../../src/protocol');

const EXT_ID = 'agentstudio-proto.agentstudio-vscode-comments-proto';

async function waitFor(pred, ms = 10000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await pred()) return true;
    await new Promise((r) => setTimeout(r, step));
  }
  return false;
}

suite('Stage 00 prototype: native diff comments on both sides', () => {
  let api;
  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, 'prototype extension is loaded');
    api = await ext.activate();
    console.log('[evidence] vscode.version =', vscode.version, 'host node =', process.versions.node,
      'electron =', process.versions.electron, 'workspace.isTrusted =', vscode.workspace.isTrusted);
  });

  test('vscode.diff opens a native diff between two virtual URIs', async () => {
    const { left, right } = await api.openReviewDiff();
    const found = await waitFor(() => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) =>
      t.input instanceof vscode.TabInputTextDiff &&
      t.input.original.toString() === left.toString() &&
      t.input.modified.toString() === right.toString())));
    assert.ok(found, 'TabInputTextDiff with original=left and modified=right is open');
    console.log('[evidence] diff tab original =', left.toString(), 'modified =', right.toString());
  });

  test('both diff sides are visible text editors', async () => {
    const left = api.leftUri().toString();
    const right = api.rightUri().toString();
    const ok = await waitFor(() => {
      const uris = vscode.window.visibleTextEditors.map((e) => e.document.uri.toString());
      return uris.includes(left) && uris.includes(right);
    });
    console.log('[evidence] visibleTextEditors =', vscode.window.visibleTextEditors.map((e) => e.document.uri.toString()));
    assert.ok(ok, 'left and right documents are both visible editors');
  });

  test('VS Code requested commenting ranges for BOTH diff sides', async () => {
    const left = api.leftUri().toString();
    const right = api.rightUri().toString();
    const ok = await waitFor(() => api.commentingRangeRequests.includes(left) && api.commentingRangeRequests.includes(right));
    console.log('[evidence] commentingRangeRequests =', JSON.stringify([...new Set(api.commentingRangeRequests)]));
    assert.ok(ok, 'commentingRangeProvider was called for original and modified URIs');
  });

  test('comment threads exist on both the original and modified URIs', async () => {
    const left = api.leftUri().toString();
    const right = api.rightUri().toString();
    const byUri = new Map(api.threads.map((t) => [t.uri.toString(), t]));
    assert.ok(byUri.has(left), 'thread on original (left) URI');
    assert.ok(byUri.has(right), 'thread on modified (right) URI');
    assert.equal(byUri.get(left).range.start.line, 1);
    assert.equal(byUri.get(right).range.start.line, 1);
    assert.equal(byUri.get(left).comments.length, 1);
    assert.equal(byUri.get(right).comments.length, 1);
    // A thread the API accepts is not proof of rendering; keep the diff open briefly so a
    // human observer can see both inline threads, and check nothing threw/was disposed.
    await new Promise((r) => setTimeout(r, 1500));
    console.log('[evidence] threads =', JSON.stringify(api.threads.map((t) => ({ uri: t.uri.toString(), line: t.range.start.line, label: t.label }))));
  });
});

suite('Stage 00 prototype: bundled worker handshake', () => {
  let api;
  suiteSetup(async () => {
    api = await vscode.extensions.getExtension(EXT_ID).activate();
  });

  test('evidence only: Electron main-process APIs (utilityProcess) reachable from extension host?', () => {
    let result;
    try {
      const e = require('electron');
      result = { requireElectron: typeof e, utilityProcess: typeof (e && e.utilityProcess) };
    } catch (err) {
      result = { requireElectron: 'throws', error: String(err && err.message).split('\n')[0] };
    }
    console.log('[evidence] electron module from extension host =', JSON.stringify(result),
      'process.type =', String(process.type), 'execArgv =', JSON.stringify(process.execArgv));
  });

  test('fork IPC: v1 accepted, runs on VS Code Electron node, answers ping', async () => {
    const r = await api.workerHandshake('ipc', [1]);
    console.log('[evidence] ipc v1 =', JSON.stringify(r));
    assert.equal(r.outcome, 'ack');
    assert.equal(r.message.version, 1);
    assert.equal(r.message.runtime.electronRunAsNode, true);
    assert.equal(r.message.runtime.node, process.versions.node);
    assert.equal(r.message.runtime.electron, process.versions.electron);
    assert.equal(r.pong.result.pong, true);
  });

  test('fork IPC: mismatched version is rejected and worker exits', async () => {
    const r = await api.workerHandshake('ipc', [2]);
    console.log('[evidence] ipc v2 =', JSON.stringify(r));
    assert.equal(r.outcome, 'reject');
    assert.match(r.message.reason, /no common version/);
    assert.equal(r.exitCode, 3);
  });

  test('fork IPC: request before handshake is rejected', async () => {
    const r = await api.workerHandshake('ipc', [1], { firstMessage: { kind: 'request', id: 1, method: 'ping' } });
    assert.equal(r.outcome, 'reject');
    assert.equal(r.exitCode, 2);
  });

  test('fork IPC: schema-invalid message (notification with id) is rejected', async () => {
    const r = await api.workerHandshake('ipc', [1], { firstMessage: { kind: 'notification', id: 5, method: 'x' } });
    assert.equal(r.outcome, 'reject');
    assert.match(r.message.reason, /notification must not carry id/);
    assert.equal(r.exitCode, 5);
  });

  test('fork IPC: oversize message rejected (post-parse cap)', async () => {
    const big = { kind: 'hello', protocol: 'agentstudio.runtime', versions: [1], pad: 'x'.repeat(MAX_MESSAGE_BYTES + 1) };
    const r = await api.workerHandshake('ipc', [1], { firstMessage: big, allowOversizeSend: true });
    assert.equal(r.outcome, 'reject');
    assert.match(r.message.reason, /exceeds cap/);
    assert.equal(r.exitCode, 4);
  });

  test('private fd3 framed pipe: v1 accepted, mismatch rejected', async () => {
    const ok = await api.workerHandshake('fd3', [1]);
    console.log('[evidence] fd3 v1 =', JSON.stringify(ok));
    assert.equal(ok.outcome, 'ack');
    assert.equal(ok.pong.result.pong, true);
    const bad = await api.workerHandshake('fd3', [7]);
    assert.equal(bad.outcome, 'reject');
    assert.equal(bad.exitCode, 3);
  });

  test('private fd3 framed pipe: oversize length header rejected before body is read', async () => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(MAX_MESSAGE_BYTES + 1, 0);
    const r = await api.workerHandshake('fd3', [1], { rawFirstFrame: header });
    console.log('[evidence] fd3 oversize =', JSON.stringify(r));
    assert.equal(r.outcome, 'reject');
    assert.match(r.message.reason, /exceeds cap/);
    assert.equal(r.exitCode, 6);
  });
});
