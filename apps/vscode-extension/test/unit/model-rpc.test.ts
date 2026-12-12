import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcClient, RpcRequestError } from "../../src/rpc-client.js";
import { FakeTransport } from "./helpers.js";

const SID = "00000000-0000-4000-8000-000000000001";
const CID = "00000000-0000-4000-8000-0000000000c1";
const connection = {
  id: CID, kind: "ollama" as const, label: "Local", baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"],
  billing: "local" as const, dataPolicy: "local_only" as const, credentialRef: null, pricing: null,
};
const v3 = (timeoutMs?: number) => {
  const t = new FakeTransport();
  return { t, rpc: new RpcClient(t, { protocolVersion: 3, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }) };
};

afterEach(() => vi.useRealTimers());

describe("Stage 03: model gateway methods (protocol v3)", () => {
  it.each([1, 2])("refuses every model method locally on a v%i connection (nothing is sent)", async (version) => {
    const t = new FakeTransport();
    const rpc = new RpcClient(t, { protocolVersion: version });
    await expect(rpc.request("models.connections.list", {})).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    await expect(rpc.request("models.credentials.provide", { connectionId: CID, secret: "sk-test-never-sent" })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    await expect(rpc.request("session.setModel", { sessionId: SID, model: { connectionId: CID, modelId: "m" }, fallback: null })).rejects.toMatchObject({ code: "VERSION_MISMATCH" });
    expect(t.sent).toEqual([]);
  });

  it("v3 keeps safety methods available (v3 = v2 + model methods); v1 refuses them", async () => {
    const { t, rpc } = v3();
    void rpc.request("safety.cancel", { sessionId: SID }).catch(() => {});
    expect(t.sent).toHaveLength(1);
    rpc.close();
    const t1 = new FakeTransport();
    await expect(new RpcClient(t1, { protocolVersion: 1 }).request("safety.cancel", { sessionId: SID })).rejects.toMatchObject({ code: "UNSUPPORTED_ISOLATION" });
    expect(t1.sent).toEqual([]);
  });

  it("sends typed v3 requests and validates results against the frozen contracts", async () => {
    const { t, rpc } = v3();
    const list = rpc.request("models.connections.list", {});
    expect(t.sent).toEqual([{ type: "request", id: 1, method: "models.connections.list", params: {} }]);
    t.deliver({ type: "response", id: 1, result: [{ ...connection, createdAt: "2026-12-09T00:00:00.000Z" }] });
    await expect(list).resolves.toHaveLength(1);
    // A result that violates the contract closes the connection (fail closed).
    const models = rpc.request("models.list", {});
    t.deliver({ type: "response", id: 2, result: [{ connectionId: CID, modelId: "m", displayName: "m", capabilities: { streaming: "yes" } }] });
    await expect(models).rejects.toMatchObject({ kind: "invalid_result", code: "INVALID_MESSAGE" });
    expect(t.closeReason?.kind).toBe("protocol");
  });

  it("rejects invalid model params locally (foreign credentialRef, empty or oversize secret)", async () => {
    const { t, rpc } = v3();
    await expect(rpc.request("models.connections.upsert", { connection: { ...connection, credentialRef: "other.key" } })).rejects.toMatchObject({ kind: "invalid_params" });
    await expect(rpc.request("models.credentials.provide", { connectionId: CID, secret: "" })).rejects.toMatchObject({ kind: "invalid_params" });
    await expect(rpc.request("models.credentials.provide", { connectionId: CID, secret: "x".repeat(8193) })).rejects.toMatchObject({ kind: "invalid_params" });
    expect(t.sent).toEqual([]);
  });

  const mutations: Array<[string, (rpc: RpcClient) => Promise<unknown>]> = [
    ["models.connections.upsert", (rpc) => rpc.request("models.connections.upsert", { connection })],
    ["models.connections.remove", (rpc) => rpc.request("models.connections.remove", { connectionId: CID })],
    ["models.credentials.provide", (rpc) => rpc.request("models.credentials.provide", { connectionId: CID, secret: "sk-test-SENTINEL-0001" })],
    ["models.credentials.clear", (rpc) => rpc.request("models.credentials.clear", { connectionId: CID })],
    ["session.setModel", (rpc) => rpc.request("session.setModel", { sessionId: SID, model: { connectionId: CID, modelId: "m" }, fallback: null })],
  ];

  it.each(mutations)("R-03: %s whose connection drops is UNKNOWN_OUTCOME and is sent exactly once", async (method, call) => {
    const { t, rpc } = v3();
    const caught = call(rpc).catch((e: unknown) => e);
    t.close({ kind: "remote", message: "worker died" });
    expect(await caught).toMatchObject({ kind: "closed", code: "UNKNOWN_OUTCOME" });
    expect(t.sent.filter((m) => (m as { method?: string }).method === method)).toHaveLength(1);
  });

  it.each(mutations)("R-03: %s that times out is UNKNOWN_OUTCOME (never re-sent)", async (_method, call) => {
    vi.useFakeTimers();
    const { t, rpc } = v3(100);
    const caught = call(rpc).catch((e: unknown) => e);
    vi.advanceTimersByTime(101);
    expect(await caught).toMatchObject({ kind: "timeout", code: "UNKNOWN_OUTCOME" });
    expect(t.sent).toHaveLength(1);
  });

  it.each([
    ["models.connections.list", (rpc: RpcClient) => rpc.request("models.connections.list", {})],
    ["models.probe", (rpc: RpcClient) => rpc.request("models.probe", { connectionId: CID })],
    ["models.list", (rpc: RpcClient) => rpc.request("models.list", {})],
    ["session.getModel", (rpc: RpcClient) => rpc.request("session.getModel", { sessionId: SID })],
  ])("read-only %s that loses its connection is INTERNAL, not UNKNOWN_OUTCOME", async (_m, call) => {
    const { t, rpc } = v3();
    const caught = call(rpc).catch((e: unknown) => e);
    t.close({ kind: "remote", message: "worker died" });
    expect(await caught).toMatchObject({ kind: "closed", code: "INTERNAL" });
  });

  it("the error of a lost credential hand-off does not contain the secret", async () => {
    vi.useFakeTimers();
    const { t, rpc } = v3(100);
    const secret = "sk-test-SENTINEL-0002-abcdef";
    const caught = rpc.request("models.credentials.provide", { connectionId: CID, secret }).catch((e: unknown) => e);
    vi.advanceTimersByTime(101);
    const e = (await caught) as RpcRequestError;
    expect(e).toBeInstanceOf(RpcRequestError);
    expect(`${e.message} ${e.stack ?? ""} ${JSON.stringify(e)}`).not.toContain(secret);
    t.close({ kind: "local", message: "done" });
  });
});
