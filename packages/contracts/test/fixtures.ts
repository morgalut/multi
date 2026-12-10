import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PROTOCOLS_DIR = fileURLToPath(new URL("../../../protocols/", import.meta.url));

export function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(`${PROTOCOLS_DIR}fixtures/${name}`, "utf8")) as T;
}

export interface MessageCase {
  name: string;
  phase: "handshake" | "session";
  expect: "valid" | "invalid";
  input: unknown;
}

export interface FrameCase {
  name: string;
  hex: string;
  max: number;
  expect: "frames" | "oversize" | "incomplete" | "invalid_utf8" | "invalid_json";
  count?: number;
}

export interface HandshakeCase {
  name: string;
  offered: number[];
  supported: number[];
  expect: { ack: number } | "reject";
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error(`bad hex: ${hex}`);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
