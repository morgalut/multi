'use strict';
// DISPOSABLE Stage 00 prototype of the bundled runtime worker.
// Transport is chosen by argv[2]: "ipc" (Node fork IPC channel, JSON serialization)
// or "fd3" (length-prefixed JSON frames over a private inherited pipe on fd 3).
// Never uses stdout/stderr for protocol traffic.

const net = require('node:net');
const P = require('./protocol');

const SUPPORTED_VERSIONS = [1];
const transport = process.argv[2];

let negotiated = null;

function runtimeInfo() {
  return {
    node: process.versions.node,
    electron: process.versions.electron || null,
    modules: process.versions.modules,
    electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE === '1',
    pid: process.pid,
  };
}

function handle(msg, send, close) {
  if (negotiated === null) {
    if (msg.kind !== 'hello') {
      send({ kind: 'hello_reject', reason: 'handshake required first' });
      return close(2);
    }
    const v = P.negotiate(msg.versions, SUPPORTED_VERSIONS);
    if (v === null) {
      send({ kind: 'hello_reject', reason: `no common version; worker supports ${SUPPORTED_VERSIONS.join(',')}` });
      return close(3);
    }
    negotiated = v;
    send({ kind: 'hello_ack', version: v, runtime: runtimeInfo() });
    return;
  }
  if (msg.kind === 'request' && msg.method === 'ping') {
    send({ kind: 'response', id: msg.id, result: { pong: true } });
    return;
  }
  if (msg.kind === 'notification') return; // notifications never get a response
  if (msg.kind === 'request') {
    send({ kind: 'response', id: msg.id, error: { code: 'method_not_found' } });
    return;
  }
  send({ kind: 'notification', method: 'protocol_error', params: { reason: 'unexpected kind' } });
}

if (transport === 'ipc') {
  if (typeof process.send !== 'function') process.exit(10);
  const send = (m) => process.send(m);
  const close = (code) => {
    process.disconnect();
    process.exitCode = code;
  };
  process.on('message', (msg) => {
    // Node already parsed the IPC message; the cap here is post-parse (advisory).
    if (P.encodedSize(msg) > P.MAX_MESSAGE_BYTES) {
      send({ kind: 'hello_reject', reason: 'message exceeds cap' });
      return close(4);
    }
    const err = P.validateMessage(msg);
    if (err) {
      send({ kind: 'hello_reject', reason: `invalid message: ${err}` });
      return close(5);
    }
    handle(msg, send, close);
  });
} else if (transport === 'fd3') {
  const sock = new net.Socket({ fd: 3, readable: true, writable: true });
  const send = (m) => sock.write(P.encodeFrame(m));
  const close = (code) => {
    process.exitCode = code;
    sock.end();
  };
  const push = P.createFrameDecoder(
    (msg) => handle(msg, send, close),
    (err) => {
      try { send({ kind: 'hello_reject', reason: err.message }); } catch (_) { /* ignore */ }
      close(6);
    },
  );
  sock.on('data', push);
  sock.on('error', () => process.exit(7));
} else {
  process.exit(9);
}
