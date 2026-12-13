import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ScopedReadCache, readKey, type ReadIdentity } from "../src/context/read-cache.js";
const file = (path = "a.ts", text = "source") => ({ path, text, hash: createHash("sha256").update(text).digest("hex") });
const identity: ReadIdentity = { workspaceId: "one", sessionId: "one", mode: "PLAN", policy: "MANUAL", policyVersion: 0, modelDigest: "a".repeat(64), baseCommit: "b".repeat(40), snapshotDigest: "c".repeat(64), scope: ["a.ts"], path: "a.ts" };
describe("shared immutable source cache", () => {
  it("coalesces simultaneous misses and reuses verified immutable results", async () => {
    const cache = new ScopedReadCache(); let calls = 0, release!: () => void;
    const loader = async () => { calls++; await new Promise<void>(r => { release = r; }); return file(); };
    const a = cache.get(identity, loader), b = cache.get(identity, loader); await Promise.resolve(); release();
    expect(await a).toEqual(await b); expect(await cache.get(identity, loader)).toEqual(file()); expect(calls).toBe(1);
    expect(cache.stats()).toMatchObject({ hits: 1, loads: 1, coalesced: 1, entries: 1, pending: 0 });
    expect(Object.isFrozen(await a)).toBe(true);
  });
  it("isolates workspace/session/policy/scope/base/model versions", async () => {
    const cache = new ScopedReadCache(); let calls = 0; const load = async () => { calls++; return file(); };
    const variants = [identity, { ...identity, mode: "CODE" as const }, { ...identity, policy: "AUTO" as const }, { ...identity, baseCommit: "f".repeat(40) }, { ...identity, workspaceId: "two" }, { ...identity, sessionId: "two" }, { ...identity, policyVersion: 1 }, { ...identity, modelDigest: "d".repeat(64) }, { ...identity, snapshotDigest: "e".repeat(64) }, { ...identity, scope: ["a.ts", "b.ts"] }];
    for (const value of variants) await cache.get(value, load);
    expect(calls).toBe(variants.length); expect(new Set(variants.map(readKey)).size).toBe(variants.length);
  });
  it("cancels one follower without cancelling another consumer or poisoning cache", async () => {
    const cache = new ScopedReadCache(), cancel = new AbortController(); let release!: () => void, producerSignal!: AbortSignal;
    const loader = async (signal: AbortSignal) => { producerSignal = signal; await new Promise<void>(r => release = r); return file(); };
    const a = cache.get(identity, loader), b = cache.get(identity, loader, cancel.signal); await Promise.resolve(); cancel.abort();
    await expect(b).rejects.toMatchObject({ code: "CANCELLED" }); expect(producerSignal.aborted).toBe(false); release(); expect(await a).toEqual(file());
  });
  it("rejects invalidated in-flight reads and forged hashes, with bounded eviction", async () => {
    const cache = new ScopedReadCache({ maxBytes: 500, maxEntries: 1, maxPending: 2 }); let release!: () => void;
    const pending = cache.get(identity, async () => { await new Promise<void>(r => release = r); return file(); }); await Promise.resolve(); cache.invalidate(); release();
    await expect(pending).rejects.toMatchObject({ code: "STALE_BASE" });
    await expect(cache.get(identity, async () => ({ ...file(), hash: "0".repeat(64) }))).rejects.toMatchObject({ code: "STALE_BASE" });
    await cache.get(identity, async () => file()); await cache.get({ ...identity, path: "b.ts", scope: ["b.ts"] }, async () => file("b.ts"));
    expect(cache.stats()).toMatchObject({ entries: 1, evictions: 1 }); expect(cache.stats().bytes).toBeLessThanOrEqual(500);
    await expect(cache.get({ ...identity, path: "b.ts", scope: ["b.ts"] }, async () => file("b.ts"), undefined, "f".repeat(64))).rejects.toMatchObject({ code: "STALE_BASE" });
  });
});
it("retains the pending quota until an aborted producer settles, then permits a clean read", async () => {
  const cache = new ScopedReadCache({ maxBytes: 500, maxEntries: 1, maxPending: 1 }), cancel = new AbortController(); let release!: () => void;
  const pending = cache.get(identity, async () => { await new Promise<void>(r => release = r); return file(); }, cancel.signal);
  await Promise.resolve(); cancel.abort(); await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  expect(cache.stats().pending).toBe(1);
  await expect(cache.get({ ...identity, sessionId: "other" }, async () => file())).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
  release(); await new Promise(r => setTimeout(r, 0)); expect(cache.stats()).toMatchObject({ pending: 0, entries: 0 });
  expect(await cache.get(identity, async () => file())).toEqual(file());
});
it("reports each consumer's source without attributing unrelated loads to it", async () => {
  const cache = new ScopedReadCache(), observed: string[] = []; let release!: () => void;
  const a = cache.get(identity, async () => { await new Promise<void>(r => release = r); return file(); }, undefined, undefined, value => observed.push(`a:${value}`));
  const b = cache.get(identity, async () => file(), undefined, undefined, value => observed.push(`b:${value}`));
  await cache.get({ ...identity, sessionId: "unrelated" }, async () => file());
  release(); await Promise.all([a, b]);
  await cache.get(identity, async () => file(), undefined, undefined, value => observed.push(`c:${value}`));
  expect(observed).toEqual(["a:load", "b:coalesced", "c:hit"]);
});
