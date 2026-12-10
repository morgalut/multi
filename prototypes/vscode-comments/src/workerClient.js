'use strict';
// DISPOSABLE Stage 00 prototype: parent side of the worker handshake.
// Works from the VS Code extension host (process.execPath = Electron binary) and from
// plain Node (for a quick non-VS Code check).

const path = require('node:path');
const { fork, spawn } = require('node:child_process');
const P = require('./protocol');

const WORKER_PATH = path.join(__dirname, 'worker.js');

/** Minimal explicit environment: never forward the extension host env (may hold secrets). */
function workerEnv() {
  return { ELECTRON_RUN_AS_NODE: '1' };
}

function waitExit(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve(child.exitCode);
    child.once('exit', (code) => resolve(code));
  });
}

/**
 * Start a worker and perform the version handshake.
 * opts.transport: 'ipc' | 'fd3'
 * opts.offeredVersions: number[]
 * opts.firstMessage: optional raw object to send instead of a hello (negative tests)
 * opts.rawFirstFrame: optional Buffer written as-is on fd3 (negative tests)
 * Resolves { outcome: 'ack'|'reject'|'timeout'|'exit', message, child, exitCode? }.
 */
function startAndHandshake(opts) {
  const execPath = opts.execPath || process.execPath;
  const timeoutMs = opts.timeoutMs || 10000;
  let child;
  let sendObj;
  let onMessage;
  if (opts.transport === 'ipc') {
    child = fork(WORKER_PATH, ['ipc'], {
      execPath,
      execArgv: [],
      env: workerEnv(),
      serialization: 'json',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    sendObj = (m) => {
      if (P.encodedSize(m) > P.MAX_MESSAGE_BYTES && !opts.allowOversizeSend) {
        throw new Error('refusing to send oversize message');
      }
      child.send(m);
    };
    onMessage = (cb) => child.on('message', (m) => {
      // Parent side also validates every inbound message.
      const err = P.validateMessage(m);
      cb(err ? { kind: 'hello_reject', reason: `parent rejected inbound: ${err}` } : m);
    });
  } else if (opts.transport === 'fd3') {
    child = spawn(execPath, [WORKER_PATH, 'fd3'], {
      env: workerEnv(),
      stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    });
    const sock = child.stdio[3];
    sendObj = (m) => sock.write(P.encodeFrame(m));
    onMessage = (cb) => {
      const push = P.createFrameDecoder(cb, (e) => cb({ kind: 'hello_reject', reason: `parent decoder: ${e.message}` }));
      sock.on('data', push);
    };
    if (opts.rawFirstFrame) {
      sock.write(opts.rawFirstFrame);
    }
  } else {
    return Promise.reject(new Error('unknown transport'));
  }

  let stderr = '';
  child.stderr.on('data', (d) => { if (stderr.length < 4096) stderr += d.toString(); });

  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...r, child, stderr: () => stderr });
    };
    const timer = setTimeout(() => finish({ outcome: 'timeout' }), timeoutMs);
    onMessage((m) => {
      if (m.kind === 'hello_ack') {
        // Parent re-checks that the chosen version is one it offered.
        if (!opts.offeredVersions.includes(m.version)) {
          child.kill();
          return finish({ outcome: 'reject', message: { kind: 'hello_reject', reason: 'worker chose unoffered version' } });
        }
        finish({ outcome: 'ack', message: m, send: sendObj });
      } else if (m.kind === 'hello_reject') {
        finish({ outcome: 'reject', message: m });
      }
    });
    child.once('exit', (code) => finish({ outcome: 'exit', exitCode: code }));
    if (!opts.rawFirstFrame) {
      try {
        sendObj(opts.firstMessage || { kind: 'hello', protocol: P.PROTOCOL_NAME, versions: opts.offeredVersions });
      } catch (e) {
        child.kill();
        finish({ outcome: 'reject', message: { kind: 'hello_reject', reason: `local: ${e.message}` } });
      }
    }
  });
}

/** Send one request after a successful handshake and await its response. */
function request(result, id, method, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('request timeout')), timeoutMs);
    const handler = (m) => {
      if (m && m.kind === 'response' && m.id === id) {
        clearTimeout(t);
        resolve(m);
      }
    };
    if (result.child.channel) {
      result.child.on('message', handler);
    } else {
      const push = P.createFrameDecoder(handler, reject);
      result.child.stdio[3].on('data', push);
    }
    result.send({ kind: 'request', id, method });
  });
}

module.exports = { startAndHandshake, request, waitExit, WORKER_PATH };
