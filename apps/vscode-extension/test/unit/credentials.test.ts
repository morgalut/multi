import { describe, expect, it } from "vitest";
import type { ModelConnection } from "@agent-studio/contracts";
import { CredentialVault, credentialRefFor, refBelongsTo, validateSecret, type SecretStore } from "../../src/credentials.js";
import { REDACTED, Redactor } from "../../src/redaction.js";
import { RpcRequestError, type ClientMethod, type RuntimeRequester } from "../../src/rpc-client.js";
import { StructuredLog } from "../../src/structured-log.js";

/** A distinctive value that must never appear in any log line, error or notification. */
const SENTINEL = "sk-test-SENTINEL-7f3a9c2e-do-not-log";
const CID = "00000000-0000-4000-8000-0000000000c1";
const CID2 = "00000000-0000-4000-8000-0000000000c2";

export class MemorySecrets implements SecretStore {
  readonly data = new Map<string, string>();
  async get(key: string) {
    return this.data.get(key);
  }
  async store(key: string, value: string) {
    this.data.set(key, value);
  }
  async delete(key: string) {
    this.data.delete(key);
  }
}

class RecordingRpc implements RuntimeRequester {
  readonly calls: Array<{ method: ClientMethod; params: unknown }> = [];
  constructor(private readonly handler: (method: ClientMethod, params: unknown) => unknown = () => ({ accepted: true })) {}
  request<M extends ClientMethod>(method: M, params: never): Promise<never> {
    this.calls.push({ method, params });
    try {
      return Promise.resolve(this.handler(method, params) as never);
    } catch (e) {
      return Promise.reject(e);
    }
  }
}

function mkConnection(over: Partial<ModelConnection> = {}): ModelConnection {
  return {
    id: CID, kind: "openai_compatible", label: "Remote", baseUrl: "https://api.example.com/v1", allowedHosts: ["api.example.com"],
    billing: "metered", dataPolicy: "cloud_allowed", credentialRef: credentialRefFor(CID), pricing: null, createdAt: "2026-12-09T00:00:00.000Z", ...over,
  };
}

function harness() {
  const lines: string[] = [];
  const log = new StructuredLog({ appendLine: (l) => lines.push(l) });
  const secrets = new MemorySecrets();
  const vault = new CredentialVault(secrets, log.redactor, (level, m) => log.log(level, m));
  return { lines, log, secrets, vault };
}

describe("credential references", () => {
  it("are agentStudio.credential.<uuid> and must name the connection's own id", () => {
    expect(credentialRefFor(CID)).toBe(`agentStudio.credential.${CID}`);
    expect(() => credentialRefFor("../../etc")).toThrow();
    expect(refBelongsTo({ id: CID, credentialRef: credentialRefFor(CID) })).toBe(true);
    expect(refBelongsTo({ id: CID, credentialRef: credentialRefFor(CID2) })).toBe(false);
    expect(refBelongsTo({ id: CID, credentialRef: null })).toBe(false);
  });

  it("validates pasted keys without echoing them", () => {
    expect(validateSecret(SENTINEL)).toBeUndefined();
    for (const bad of ["", ` ${SENTINEL}`, `${SENTINEL}\n`, "x".repeat(8193)]) {
      const msg = validateSecret(bad);
      expect(msg).toBeTruthy();
      expect(msg).not.toContain(SENTINEL);
    }
  });
});

describe("CredentialVault", () => {
  it("stores the key in SecretStorage under the ref and provides it to the worker on (re)start", async () => {
    const { vault, secrets, lines } = harness();
    await vault.save(CID, SENTINEL);
    expect(secrets.data.get(`agentStudio.credential.${CID}`)).toBe(SENTINEL);
    const rpc = new RecordingRpc();
    const outcomes = await vault.provideAll(rpc, [mkConnection(), mkConnection({ id: CID2, credentialRef: null, kind: "ollama" })]);
    expect(outcomes).toEqual([{ connectionId: CID, status: "provided" }, { connectionId: CID2, status: "no_credential" }]);
    expect(rpc.calls).toEqual([{ method: "models.credentials.provide", params: { connectionId: CID, secret: SENTINEL } }]);
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("reports a missing stored key without calling the worker", async () => {
    const { vault } = harness();
    const rpc = new RecordingRpc();
    expect(await vault.provide(rpc, mkConnection())).toEqual({ connectionId: CID, status: "missing_secret" });
    expect(rpc.calls).toEqual([]);
  });

  it("never sends a key whose ref names another connection (no forwarding to other hosts)", async () => {
    const { vault } = harness();
    await vault.save(CID2, SENTINEL);
    const rpc = new RecordingRpc();
    const hijack = mkConnection({ id: CID, credentialRef: credentialRefFor(CID2) });
    expect(await vault.provide(rpc, hijack)).toEqual({ connectionId: CID, status: "ref_mismatch" });
    expect(rpc.calls).toEqual([]);
  });

  it("a failed hand-off reports only the error code; neither log nor outcome contains the secret", async () => {
    const { vault, lines } = harness();
    await vault.save(CID, SENTINEL);
    // A faulty peer that echoes the secret in its error message.
    const rpc = new RecordingRpc(() => {
      throw new RpcRequestError("remote", "EGRESS_DENIED", `refused key ${SENTINEL}`, "models.credentials.provide");
    });
    const outcome = await vault.provide(rpc, mkConnection());
    expect(outcome).toEqual({ connectionId: CID, status: "failed", code: "EGRESS_DENIED" });
    expect(JSON.stringify(outcome)).not.toContain(SENTINEL);
    expect(lines.join("\n")).not.toContain(SENTINEL);
  });

  it("removing a connection deletes its secret", async () => {
    const { vault, secrets } = harness();
    await vault.save(CID, SENTINEL);
    await vault.remove(CID);
    expect(secrets.data.size).toBe(0);
    await expect(vault.remove(CID)).resolves.toBeUndefined();
  });
});

describe("output channel redaction guard", () => {
  it("removes every key the vault has seen, even when another component logs it verbatim", async () => {
    const { vault, log, lines } = harness();
    await vault.save(CID, SENTINEL);
    log.log("error", `provider said: invalid key ${SENTINEL}`);
    log.write("worker", { line: { msg: "debug", headers: { authorization: `Bearer ${SENTINEL}` } } });
    log.worker(JSON.stringify({ echoed: SENTINEL }));
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l).not.toContain(SENTINEL);
      expect(l).toContain(REDACTED);
    }
    expect(log.lines().join("\n")).not.toContain(SENTINEL);
    expect(log.redact(`Agent Studio: ${SENTINEL}`)).not.toContain(SENTINEL);
  });

  it("removes credential-shaped values the extension never saw", () => {
    const r = new Redactor();
    const cases = [
      "Authorization: Bearer abcdefghijklmnop123",
      '{"x-api-key":"zzzzzzzzzzzzzzzz"}',
      "x-goog-api-key: AIzaSyA1234567890abcdefghijklmnop",
      "GET https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSecretValue123",
      "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      "token sk-or-v1-0123456789abcdef0123",
      "api_key=hunter2hunter2",
    ];
    for (const c of cases) {
      const out = r.redact(c);
      expect(out, c).toContain(REDACTED);
      expect(out, c).not.toMatch(/abcdefghijklmnop123|zzzzzzzzzzzzzzzz|AIzaSyA1234567890|AIzaSecretValue123|sk-ant-api03-abc|0123456789abcdef0123|hunter2hunter2/);
    }
    expect(r.redact("plain status: 3 models probed on 127.0.0.1")).toBe("plain status: 3 models probed on 127.0.0.1");
  });

  it("removes a key that JSON escaping changed", () => {
    const r = new Redactor();
    const odd = 'sk"weird\\key-123456';
    r.add(odd);
    expect(r.redact(JSON.stringify({ v: odd }))).not.toContain(JSON.stringify(odd).slice(1, -1));
  });
});

it("redacts authorization-style Gemini keys even before registration",()=>{
 const value="AQ."+"fixture_value_".repeat(4);expect(new Redactor().redact("Provider diagnostic: "+value)).not.toContain(value);
});
