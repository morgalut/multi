'use strict';
// DISPOSABLE Stage 00 prototype. Minimal versioned handshake + message validation
// shared by the extension side and the worker side. Not a frozen contract.

const PROTOCOL_NAME = 'agentstudio.runtime';
const MAX_MESSAGE_BYTES = 64 * 1024; // cap per message (prototype value)
const FRAME_HEADER_BYTES = 4; // uint32 BE length prefix for the framed transport

/** Byte length of the JSON encoding of a value. */
function encodedSize(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * Hand-written structural validation (a real implementation would use frozen JSON
 * schemas from packages/contracts). Returns an error string or null.
 * Requests carry an id; notifications must not.
 */
function validateMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return 'not an object';
  const kinds = ['hello', 'hello_ack', 'hello_reject', 'request', 'response', 'notification'];
  if (!kinds.includes(msg.kind)) return `unknown kind ${String(msg.kind)}`;
  switch (msg.kind) {
    case 'hello':
      if (msg.protocol !== PROTOCOL_NAME) return 'wrong protocol name';
      if (!Array.isArray(msg.versions) || msg.versions.length === 0 || msg.versions.length > 8 ||
          !msg.versions.every((v) => Number.isInteger(v) && v > 0)) return 'bad versions';
      return null;
    case 'hello_ack':
      return Number.isInteger(msg.version) ? null : 'bad version';
    case 'hello_reject':
      return typeof msg.reason === 'string' ? null : 'bad reason';
    case 'request':
      if (!Number.isInteger(msg.id) || msg.id <= 0) return 'request needs positive integer id';
      if (typeof msg.method !== 'string' || msg.method.length > 64) return 'bad method';
      return null;
    case 'response':
      if (!Number.isInteger(msg.id) || msg.id <= 0) return 'response needs id';
      return null;
    case 'notification':
      if ('id' in msg) return 'notification must not carry id';
      if (typeof msg.method !== 'string' || msg.method.length > 64) return 'bad method';
      return null;
  }
  return 'unreachable';
}

/** Pick the highest mutually supported version, or null. */
function negotiate(offered, supported) {
  const common = offered.filter((v) => supported.includes(v));
  return common.length ? Math.max(...common) : null;
}

/** Encode a message as a length-prefixed frame. Throws if over cap. */
function encodeFrame(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  if (body.length > MAX_MESSAGE_BYTES) throw new Error(`frame too large: ${body.length}`);
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

/**
 * Incremental frame decoder. The length header is checked BEFORE buffering/parsing
 * the body, so an oversize frame is rejected without allocating or parsing it.
 * onFrame(msg) for valid frames; onError(err) is fatal (caller must close transport).
 */
function createFrameDecoder(onFrame, onError) {
  let buf = Buffer.alloc(0);
  let dead = false;
  return function push(chunk) {
    if (dead) return;
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= FRAME_HEADER_BYTES) {
      const len = buf.readUInt32BE(0);
      if (len > MAX_MESSAGE_BYTES) {
        dead = true;
        onError(new Error(`frame length ${len} exceeds cap ${MAX_MESSAGE_BYTES}`));
        return;
      }
      if (buf.length < FRAME_HEADER_BYTES + len) return;
      const body = buf.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + len);
      buf = buf.subarray(FRAME_HEADER_BYTES + len);
      let msg;
      try {
        msg = JSON.parse(body.toString('utf8'));
      } catch (e) {
        dead = true;
        onError(new Error('malformed JSON frame'));
        return;
      }
      const err = validateMessage(msg);
      if (err) {
        dead = true;
        onError(new Error(`invalid message: ${err}`));
        return;
      }
      onFrame(msg);
    }
  };
}

module.exports = {
  PROTOCOL_NAME,
  MAX_MESSAGE_BYTES,
  encodedSize,
  validateMessage,
  negotiate,
  encodeFrame,
  createFrameDecoder,
};
