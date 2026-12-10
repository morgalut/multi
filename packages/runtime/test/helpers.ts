import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FrameDecoder, encodeFrame } from "@agent-studio/contracts";
import type { Readable, Writable } from "node:stream";
import type { Clock, IdGenerator } from "../src/ports/index.js";

export function seqIds(prefix = 0): IdGenerator {
  let n = 0;
  return {
    uuid: () => {
      n++;
      const hex = (prefix * 1_000_000 + n).toString(16).padStart(12, "0");
      return `00000000-0000-4000-8000-${hex}`;
    },
  };
}

export function fixedClock(start = Date.UTC(2026, 11, 8, 12, 0, 0)): Clock {
  let t = start;
  return { nowIso: () => new Date(t++).toISOString() };
}

export interface TempDir {
  readonly dir: string;
  readonly db: string;
  cleanup(): void;
}

export function tempDir(): TempDir {
  const dir = mkdtempSync(join(tmpdir(), "agent-studio-runtime-"));
  return { dir, db: join(dir, "runtime.db"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Minimal framed client over a pair of streams (test-side initiator). */
export class FrameClient {
  readonly messages: unknown[] = [];
  private readonly decoder = new FrameDecoder();
  private waiters: Array<{ pred: (m: unknown) => boolean; resolve: (m: unknown) => void }> = [];
  ended = false;

  constructor(
    private readonly toWorker: Writable,
    fromWorker: Readable,
  ) {
    fromWorker.on("data", (chunk: Buffer) => {
      for (const m of this.decoder.push(new Uint8Array(chunk))) {
        this.messages.push(m);
        this.waiters = this.waiters.filter((w) => {
          if (w.pred(m)) {
            w.resolve(m);
            return false;
          }
          return true;
        });
      }
    });
    fromWorker.on("end", () => (this.ended = true));
  }

  send(msg: unknown): void {
    this.toWorker.write(encodeFrame(msg));
  }

  raw(bytes: Uint8Array): void {
    this.toWorker.write(bytes);
  }

  wait<T = Record<string, unknown>>(pred: (m: Record<string, unknown>) => boolean, timeoutMs = 5000): Promise<T> {
    const p = pred as (m: unknown) => boolean;
    const found = this.messages.find(p);
    if (found !== undefined) return Promise.resolve(found as T);
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timed out waiting for message")), timeoutMs);
      this.waiters.push({
        pred: p,
        resolve: (m) => {
          clearTimeout(t);
          resolve(m as T);
        },
      });
    });
  }

  response(id: number): Promise<Record<string, unknown>> {
    return this.wait((m) => m["type"] === "response" && m["id"] === id);
  }

  hello(versions: number[] = [1]): void {
    this.send({ type: "hello", protocol: "agentstudio.rpc", versions, peer: { name: "test", build: "dev" } });
  }
}
