/** Scoped immutable source reads only. This cache has no filesystem, provider or approval authority. */
import { createHash } from "node:crypto";
import { canonicalJson, PatchPath, WorkflowFile, Mode, ExecutionPolicy } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
export type SourceFile = Readonly<{ path: string; hash: string; text: string }>;
export interface ReadIdentity { workspaceId: string; sessionId: string; mode: Mode; policy: ExecutionPolicy; policyVersion: number; modelDigest: string; baseCommit: string; snapshotDigest: string; scope: readonly string[]; path: string }
export interface ScopedReadPort {
  get(identity: ReadIdentity, loader: (signal: AbortSignal) => Promise<SourceFile>, signal?: AbortSignal, expectedHash?: string, observe?: (outcome: "hit" | "load" | "coalesced") => void): Promise<SourceFile>;
  invalidate(predicate?: (identity: ReadIdentity) => boolean): number;
}
type Pending = { identity: ReadIdentity; controller: AbortController; waiters: number; invalidated: boolean; done: Promise<SourceFile> };
const cancelled = () => new DomainError("CANCELLED", "scoped source read cancelled");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export function readKey(identity: ReadIdentity): string {
  if (!Mode.safeParse(identity.mode).success || !ExecutionPolicy.safeParse(identity.policy).success || !identity.workspaceId || !identity.sessionId || !Number.isSafeInteger(identity.policyVersion) || identity.policyVersion < 0 || !/^[a-f0-9]{64}$/.test(identity.modelDigest) || !/^[a-f0-9]{64}$/.test(identity.snapshotDigest) || !/^[a-f0-9]{40}$/.test(identity.baseCommit) || !identity.scope.includes(identity.path) || new Set(identity.scope).size !== identity.scope.length || identity.scope.some(p => !PatchPath.safeParse(p).success)) throw new DomainError("INVALID_MESSAGE", "invalid immutable read identity");
  return hash(canonicalJson({ version: "native-source-read-v1", ...identity, scope: [...identity.scope].sort() }));
}
export class ScopedReadCache implements ScopedReadPort {
  private readonly entries = new Map<string, { identity: ReadIdentity; value: SourceFile; bytes: number }>();
  private readonly pending = new Map<string, Pending>();
  private bytes = 0;
  private readonly counts = { hits: 0, misses: 0, loads: 0, coalesced: 0, evictions: 0 };
  constructor(private readonly limits = { maxBytes: 1024 * 1024, maxEntries: 64, maxPending: 8 }) {
    if (Object.values(limits).some(n => !Number.isSafeInteger(n) || n < 1)) throw new DomainError("INVALID_MESSAGE", "invalid source-cache limits");
  }
  stats() { return { ...this.counts, bytes: this.bytes, entries: this.entries.size, pending: this.pending.size }; }
  private verify(value: SourceFile, identity: ReadIdentity, expectedHash?: string): SourceFile {
    const file = WorkflowFile.parse(value);
    if (file.path !== identity.path || hash(file.text) !== file.hash || expectedHash !== undefined && file.hash !== expectedHash) throw new DomainError("STALE_BASE", "cached source does not match its immutable file identity");
    return Object.freeze(file);
  }
  async get(identity: ReadIdentity, loader: (signal: AbortSignal) => Promise<SourceFile>, signal?: AbortSignal, expectedHash?: string, observe?: (outcome: "hit" | "load" | "coalesced") => void): Promise<SourceFile> {
    identity = structuredClone(identity);
    if (signal?.aborted) throw cancelled();
    const key = readKey(identity), cached = this.entries.get(key);
    if (cached) { observe?.("hit"); this.counts.hits++; this.entries.delete(key); this.entries.set(key, cached); return this.verify(cached.value, identity, expectedHash); }
    let job = this.pending.get(key);
    if (job) { if (job.controller.signal.aborted) throw cancelled(); this.counts.coalesced++; observe?.("coalesced"); }
    else {
      if (this.pending.size >= this.limits.maxPending) throw new DomainError("BUDGET_EXCEEDED", "too many pending scoped source reads");
      this.counts.misses++; this.counts.loads++; observe?.("load");
      const controller = new AbortController();
      job = { identity: structuredClone(identity), controller, waiters: 0, invalidated: false, done: Promise.resolve(undefined as never) };
      const current = job;
      job.done = Promise.resolve().then(() => loader(controller.signal)).then(value => {
        if (current.invalidated) throw new DomainError("STALE_BASE", "source-cache generation invalidated during read");
        if (controller.signal.aborted) throw cancelled();
        const file = this.verify(value, identity), bytes = Buffer.byteLength(JSON.stringify(file));
        if (bytes <= this.limits.maxBytes) {
          while (this.entries.size >= this.limits.maxEntries || this.bytes + bytes > this.limits.maxBytes) { const oldest = this.entries.keys().next().value!; this.bytes -= this.entries.get(oldest)!.bytes; this.entries.delete(oldest); this.counts.evictions++; }
          this.entries.set(key, { identity: current.identity, value: file, bytes }); this.bytes += bytes;
        }
        return file;
      }).finally(() => { if (this.pending.get(key) === current) this.pending.delete(key); });
      this.pending.set(key, job);
    }
    const current = job; current.waiters++;
    return new Promise<SourceFile>((resolve, reject) => {
      let settled = false;
      const finish = (error: unknown, value?: SourceFile) => {
        if (settled) return; settled = true; signal?.removeEventListener("abort", onAbort); current.waiters--;
        if (!current.waiters && this.pending.get(key) === current) current.controller.abort();
        if (error) reject(error); else { try { resolve(this.verify(value!, identity, expectedHash)); } catch (e) { reject(e); } }
      };
      const onAbort = () => finish(cancelled());
      signal?.addEventListener("abort", onAbort, { once: true });
      current.done.then(value => finish(null, value), error => finish(error));
    });
  }
  invalidate(predicate: (identity: ReadIdentity) => boolean = () => true): number {
    let count = 0;
    for (const [key, entry] of this.entries) if (predicate(entry.identity)) { this.bytes -= entry.bytes; this.entries.delete(key); count++; }
    for (const job of this.pending.values()) if (predicate(job.identity) && !job.invalidated) { job.invalidated = true; job.controller.abort(); count++; }
    return count;
  }
}
