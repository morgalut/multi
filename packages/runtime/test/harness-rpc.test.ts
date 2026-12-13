import { expect, it } from "vitest";
import { BoundedHarnessRpc, type HarnessChannel } from "../src/models/harnesses/rpc.js";
import { encodeHarnessMessage, type HarnessMessage } from "../src/models/harnesses/jsonl.js";
class Channel implements HarnessChannel {
  sent: HarnessMessage[] = []; closed = false;
  private data: ((bytes: Uint8Array) => void) | undefined; private ended: (() => void) | undefined;
  send(bytes: Uint8Array) { this.sent.push(JSON.parse(new TextDecoder().decode(bytes))); }
  onData(fn: (bytes: Uint8Array) => void) { this.data = fn; return () => { this.data = undefined; }; }
  onClose(fn: () => void) { this.ended = fn; return () => { this.ended = undefined; }; }
  close() { this.closed = true; }
  push(message: HarnessMessage) { this.data?.(encodeHarnessMessage(message)); }
  disconnect() { this.ended?.(); }
}
async function ready(timeout = 1000) { const channel = new Channel(), rpc = new BoundedHarnessRpc(channel, () => {}, timeout), init = rpc.initialize(); channel.push({ id: 1, result: {} }); await init; return { channel, rpc }; }
it("settles initialization if writing the initialized notification fails", async () => {
  class Broken extends Channel { override send(bytes: Uint8Array) { const message = JSON.parse(new TextDecoder().decode(bytes)); if (message.method === "initialized") throw Error("private failure"); super.send(bytes); } }
  const channel = new Broken(), rpc = new BoundedHarnessRpc(channel, () => {}, 100), pending = rpc.initialize();
  channel.push({ id: 1, result: {} });
  const outcome = await Promise.race([pending.then(() => "resolved", () => "rejected"), new Promise<string>(r => setTimeout(() => r("unsettled"), 30))]);
  expect(outcome).toBe("rejected"); expect(channel.closed).toBe(true); rpc.close();
});
it("initializes once, correlates interleaved responses and bounds pending requests", async () => {
  const { channel, rpc } = await ready();
  try {
    expect(channel.sent.map(m => "method" in m ? m.method : "")).toEqual(["initialize", "initialized"]); await expect(rpc.initialize()).rejects.toMatchObject({ code: "CONFLICT" });
    const a = rpc.request("account/read", {}), b = rpc.request("thread/start", {}); channel.push({ id: 3, result: "thread" }); channel.push({ id: 2, result: "account" }); expect(await a).toBe("account"); expect(await b).toBe("thread");
    const pending = Array.from({ length: 8 }, () => rpc.request("account/read", {}).catch(e => e.code)); await expect(rpc.request("account/read", {})).rejects.toMatchObject({ code: "BUDGET_EXCEEDED" }); rpc.close(); expect(await Promise.all(pending)).toEqual(Array(8).fill("UNKNOWN_OUTCOME")); expect(rpc.stats().pending).toBe(0);
  } finally { rpc.close(); }
});
it("never retries timeout, disconnect, uncertain cancellation or duplicate responses", async () => {
  for (const reason of ["timeout", "disconnect", "abort", "duplicate"]) {
    const { channel, rpc } = await ready(20), controller = new AbortController();
    const pending = rpc.request("turn/start", {}, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ code: reason === "duplicate" ? "PROTOCOL_ERROR" : "UNKNOWN_OUTCOME" });
    if (reason === "disconnect") channel.disconnect(); if (reason === "abort") controller.abort(); if (reason === "duplicate") channel.push({ id: 1, result: {} });
    await rejected; expect(channel.sent.filter(m => "method" in m && m.method === "turn/start")).toHaveLength(1); expect(channel.closed).toBe(true); expect(rpc.stats().pending).toBe(0);
  }
});
it("denies server-side permission/token requests and suppresses raw error secrets", async () => {
  const { channel, rpc } = await ready();
  const pending = rpc.request("turn/start", {}), rejected = expect(pending).rejects.toMatchObject({ code: "POLICY_DENIED" });
  channel.push({ id: "server-1", method: "account/chatgptAuthTokens/refresh", params: { private: "SECRET" } }); await rejected;
  expect(rpc.failureCode).toBe("POLICY_DENIED"); rpc.close(); expect(rpc.failureCode).toBe("POLICY_DENIED");
  expect(JSON.stringify(channel.sent)).not.toContain("SECRET"); expect(channel.sent.at(-1)).toMatchObject({ id: "server-1", error: { code: -32601 } });
  const second = await ready(); const failed = second.rpc.request("turn/start", {}); const error = failed.catch(e => e);
  second.channel.push({ id: 2, error: { code: -32000, message: "SECRET", data: { codexErrorInfo: "unauthorized" } } }); expect(await error).toMatchObject({ code: "CREDENTIAL_MISSING", message: expect.not.stringContaining("SECRET") }); second.rpc.close();
});
