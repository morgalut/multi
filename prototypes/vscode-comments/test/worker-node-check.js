'use strict';
// Plain-Node smoke check of the worker protocol (no VS Code). Disposable.
const assert = require('node:assert/strict');
const wc = require('../src/workerClient');
const { MAX_MESSAGE_BYTES } = require('../src/protocol');
(async () => {
  const ok = await wc.startAndHandshake({ transport: 'ipc', offeredVersions: [1] });
  assert.equal(ok.outcome, 'ack');
  const pong = await wc.request(ok, 1, 'ping');
  assert.equal(pong.result.pong, true);
  ok.child.kill();
  const bad = await wc.startAndHandshake({ transport: 'ipc', offeredVersions: [2] });
  assert.equal(bad.outcome, 'reject');
  assert.equal(await wc.waitExit(bad.child), 3);
  const f = await wc.startAndHandshake({ transport: 'fd3', offeredVersions: [1] });
  assert.equal(f.outcome, 'ack');
  f.child.kill();
  const h = Buffer.alloc(4); h.writeUInt32BE(MAX_MESSAGE_BYTES + 1, 0);
  const big = await wc.startAndHandshake({ transport: 'fd3', offeredVersions: [1], rawFirstFrame: h });
  assert.equal(big.outcome, 'reject');
  assert.equal(await wc.waitExit(big.child), 6);
  console.log('worker-node-check: 4 checks passed; node', process.versions.node, 'ack runtime', JSON.stringify(ok.message.runtime));
})().catch((e) => { console.error(e); process.exit(1); });
