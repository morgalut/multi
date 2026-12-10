import { describe, expect, it } from "vitest";
import { negotiateVersion, parseHandshakeMessage, parseSessionMessage, SUPPORTED_PROTOCOL_VERSIONS } from "../src/index.js";
import { loadFixture, type HandshakeCase, type MessageCase } from "./fixtures.js";

const messages = loadFixture<{ version: number; cases: MessageCase[] }>("messages.json");
const handshake = loadFixture<{ version: number; cases: HandshakeCase[] }>("handshake.json");

describe("fixtures/messages.json", () => {
  it("has cases for both phases", () => {
    expect(messages.version).toBe(1);
    expect(messages.cases.some((c) => c.phase === "handshake")).toBe(true);
    expect(messages.cases.some((c) => c.phase === "session")).toBe(true);
  });

  it.each(messages.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const r = c.phase === "handshake" ? parseHandshakeMessage(c.input) : parseSessionMessage(c.input);
    expect(r.ok).toBe(c.expect === "valid");
    if (r.ok) {
      expect(r.value).toEqual(c.input);
    } else {
      expect(r.error.code).toBe("INVALID_MESSAGE");
      expect(r.error.message.length).toBeGreaterThan(0);
      expect(r.error.message.length).toBeLessThanOrEqual(4096);
    }
  });
});

describe("parse* never throw", () => {
  const junk: unknown[] = [undefined, null, 0, "", "hello", true, [], {}, { type: "hello" }, Symbol("x"), () => 1, new Uint8Array(4)];
  it.each(junk.map((j, i) => [i, j] as const))("junk #%i", (_i, j) => {
    expect(() => parseHandshakeMessage(j)).not.toThrow();
    expect(() => parseSessionMessage(j)).not.toThrow();
    expect(parseHandshakeMessage(j).ok).toBe(false);
    expect(parseSessionMessage(j).ok).toBe(false);
  });

  it("hello_ack and hello_reject are not valid as the first message to a responder", () => {
    const peer = { name: "x", build: "y" };
    expect(parseHandshakeMessage({ type: "hello_ack", protocol: "agentstudio.rpc", version: 1, peer }).ok).toBe(false);
    expect(parseHandshakeMessage({ type: "hello_reject", protocol: "agentstudio.rpc", reason: "no" }).ok).toBe(false);
    expect(parseSessionMessage({ type: "hello_ack", protocol: "agentstudio.rpc", version: 1, peer }).ok).toBe(false);
    expect(parseSessionMessage({ type: "hello_reject", protocol: "agentstudio.rpc", reason: "no" }).ok).toBe(false);
  });
});

describe("fixtures/handshake.json via negotiateVersion", () => {
  it("has version 1", () => expect(handshake.version).toBe(1));

  it.each(handshake.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const v = negotiateVersion(c.offered, c.supported);
    if (c.expect === "reject") expect(v).toBeNull();
    else expect(v).toBe(c.expect.ack);
  });

  it("ignores non-positive, fractional and unsafe integers", () => {
    expect(negotiateVersion([-1, 0, 1.5, Number.NaN, 2 ** 53], [-1, 0, 1.5, Number.NaN, 2 ** 53])).toBeNull();
    expect(negotiateVersion([3, 1, 2], [2, 3])).toBe(3);
  });

  it("this build supports protocol v1", () => {
    expect(negotiateVersion([1], SUPPORTED_PROTOCOL_VERSIONS)).toBe(1);
  });
});
