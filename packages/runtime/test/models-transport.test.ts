import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelConnection } from "@agent-studio/contracts";
import { DomainError } from "../src/domain/errors.js";
import { CredentialVault } from "../src/models/credentials.js";
import { ProviderError } from "../src/models/errors.js";
import { createHttpTransport, denyAllTransport, isLoopbackHost, type TransportOptions } from "../src/models/transport.js";
import type { HttpRequest } from "../src/models/types.js";

const SECRET = "sk-test-transport-0123456789abcdef";

it('human model mutations refuse even same-origin string-body redirect replay',async()=>{
 let calls=0;const c=connection({baseUrl:'http://127.0.0.1:11434',allowedHosts:['127.0.0.1'],dataPolicy:'local_only',credentialRef:null});
 const http=createHttpTransport(c,new CredentialVault(),{fetch:async()=>{calls++;return new Response(null,{status:307,headers:{location:'/other'}});}});
 await expect(http.request({method:'POST',url:c.baseUrl+'/api/pull',headers:{'content-type':'application/json'},body:'{"model":"fixture"}',allowRedirects:false,credential:{kind:'none'},timeoutMs:1000},new AbortController().signal)).rejects.toMatchObject({code:'EGRESS_DENIED'});expect(calls).toBe(1);
});

it('streams local model bytes once and refuses redirect replay',async()=>{
 const server=await serve((_req,res)=>res.writeHead(307,{location:'/other'}).end());
 const vault=new CredentialVault(),c=connection({baseUrl:`http://127.0.0.1:${server.port}`,allowedHosts:['127.0.0.1'],dataPolicy:'local_only',credentialRef:null});
 const http=createHttpTransport(c,vault);let produced=0;
 await expect(http.request({method:'POST',url:c.baseUrl+'/api/blobs/hash',headers:{'content-type':'application/octet-stream'},streamBody:(async function*(){produced++;yield Buffer.from('GGUF-fixture');})(),credential:{kind:'none'},timeoutMs:1000},new AbortController().signal)).rejects.toMatchObject({code:'EGRESS_DENIED'});
 expect(produced).toBe(1);expect(server.requests).toHaveLength(1);expect(server.requests[0]?.body).toBe('GGUF-fixture');
});
const CONN_ID = "11111111-1111-4111-8111-111111111111";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface TestServer {
  readonly port: number;
  readonly requests: Recorded[];
  close(): Promise<void>;
}

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

async function serve(handler: (req: IncomingMessage, res: ServerResponse, rec: Recorded) => void): Promise<TestServer> {
  const requests: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("utf8")));
    req.on("end", () => {
      const rec = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(rec);
      handler(req, res, rec);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const s: TestServer = {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  servers.push(s);
  return s;
}

function connection(over: Partial<ModelConnection> = {}): ModelConnection {
  return {
    id: CONN_ID,
    kind: "openai_compatible",
    label: "test",
    baseUrl: "http://127.0.0.1/",
    allowedHosts: ["127.0.0.1"],
    billing: "metered",
    dataPolicy: "cloud_allowed",
    credentialRef: `agentStudio.credential.${CONN_ID}`,
    pricing: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    ...over,
  };
}

function vaultWithSecret(): CredentialVault {
  const v = new CredentialVault();
  v.provide(CONN_ID, SECRET);
  return v;
}

function req(url: string, over: Partial<HttpRequest> = {}): HttpRequest {
  return { method: "GET", url, headers: {}, credential: { kind: "bearer" }, timeoutMs: 5000, ...over };
}

async function failure(p: Promise<unknown>): Promise<DomainError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as Error).message).not.toContain(SECRET);
    return e as DomainError;
  }
  throw new Error("expected a failure");
}

const never = (() => {
  throw new Error("network must not be touched");
}) as unknown as typeof fetch;

function transport(conn = connection(), opts: TransportOptions = {}, vault = vaultWithSecret()) {
  return createHttpTransport(conn, vault, opts);
}

describe("loopback detection", () => {
  it.each([
    ["localhost", true],
    ["127.0.0.1", true],
    ["127.255.3.4", true],
    ["[::1]", true],
    ["128.0.0.1", false],
    ["127.0.0.256", false],
    ["localhost.example.com", false],
    ["a.localhost", false],
    ["0.0.0.0", false],
    ["[::ffff:127.0.0.1]", false],
  ])("%s -> %s", (h, want) => expect(isLoopbackHost(h)).toBe(want));
});

describe("egress policy (checked before any network access)", () => {
  it("refuses hosts outside the allowlist", async () => {
    const e = await failure(transport(connection(), { fetch: never }).request(req("http://localhost:1/x"), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
  });

  it("requires https for non-loopback hosts", async () => {
    const conn = connection({ allowedHosts: ["api.example.com"] });
    const e = await failure(transport(conn, { fetch: never }).request(req("http://api.example.com/v1/models"), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
    expect(e.message).toMatch(/https is required/);
  });

  it("keeps local_only connections on loopback", async () => {
    const conn = connection({ allowedHosts: ["api.example.com"], dataPolicy: "local_only" });
    const e = await failure(transport(conn, { fetch: never }).request(req("https://api.example.com/v1"), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
  });

  it("refuses credentials embedded in URLs (userinfo or key-like query parameters)", async () => {
    const t = transport(connection(), { fetch: never });
    expect((await failure(t.request(req("http://user:pw@127.0.0.1/"), new AbortController().signal))).code).toBe("EGRESS_DENIED");
    expect((await failure(t.request(req("http://127.0.0.1/v1?key=abc"), new AbortController().signal))).code).toBe("EGRESS_DENIED");
    expect((await failure(t.request(req("ftp://127.0.0.1/"), new AbortController().signal))).code).toBe("EGRESS_DENIED");
  });

  it.each(["Authorization", "x-api-key", "X-Goog-Api-Key", "cookie", "Proxy-Authorization"])("refuses caller-supplied %s header", async (h) => {
    const e = await failure(transport(connection(), { fetch: never }).request(req("http://127.0.0.1/", { headers: { [h]: "x" } }), new AbortController().signal));
    expect(e.code).toBe("POLICY_DENIED");
  });

  it("CREDENTIAL_MISSING when the placement needs a secret and none was provided", async () => {
    const e = await failure(transport(connection(), { fetch: never }, new CredentialVault()).request(req("http://127.0.0.1/"), new AbortController().signal));
    expect(e.code).toBe("CREDENTIAL_MISSING");
  });

  it("the deny-all transport (fake provider) never reaches the network", async () => {
    expect((await failure(denyAllTransport.request(req("http://127.0.0.1/"), new AbortController().signal))).code).toBe("EGRESS_DENIED");
  });
});

describe("requests to an allowlisted loopback server", () => {
  it("attaches the bearer credential and streams the body", async () => {
    const s = await serve((_q, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("hello ");
      setTimeout(() => res.end("world"), 10);
    });
    const r = await transport().request(req(`http://127.0.0.1:${s.port}/v1/chat`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } }), new AbortController().signal);
    expect(r.status).toBe(200);
    expect(r.header("content-type")).toBe("text/plain");
    expect(await r.text(1024)).toBe("hello world");
    expect(s.requests[0]?.headers["authorization"]).toBe(`Bearer ${SECRET}`);
    expect(s.requests[0]?.body).toBe("{}");
  });

  it("attaches a header-placed credential and sends nothing for placement none", async () => {
    const s = await serve((_q, res) => res.end("ok"));
    const t = transport();
    await (await t.request(req(`http://127.0.0.1:${s.port}/a`, { credential: { kind: "header", name: "x-api-key" } }), new AbortController().signal)).text(100);
    await (await t.request(req(`http://127.0.0.1:${s.port}/b`, { credential: { kind: "none" } }), new AbortController().signal)).text(100);
    expect(s.requests[0]?.headers["x-api-key"]).toBe(SECRET);
    expect(s.requests[0]?.headers["authorization"]).toBeUndefined();
    expect(JSON.stringify(s.requests[1]?.headers)).not.toContain(SECRET);
  });

  it("follows at most 3 same-origin redirects, re-checking each hop", async () => {
    const s = await serve((q, res) => {
      const n = Number(q.url?.slice(1) || "0");
      if (n < 5) {
        res.writeHead(307, { location: `/${n + 1}` });
        res.end();
      } else res.end("done");
    });
    const ok = await transport().request(req(`http://127.0.0.1:${s.port}/2`), new AbortController().signal);
    expect(await ok.text(100)).toBe("done");
    expect(s.requests.map((r) => r.url)).toEqual(["/2", "/3", "/4", "/5"]);
    const e = await failure(transport().request(req(`http://127.0.0.1:${s.port}/0`), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
  });

  it("denies a cross-host redirect; the target never receives the request or the credential", async () => {
    const target = await serve((_q, res) => res.end("stolen"));
    const origin = await serve((_q, res) => {
      res.writeHead(302, { location: `http://localhost:${target.port}/collect` });
      res.end();
    });
    const conn = connection({ allowedHosts: ["127.0.0.1", "localhost"] });
    const e = await failure(transport(conn).request(req(`http://127.0.0.1:${origin.port}/`), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
    expect(target.requests).toEqual([]);
    expect(origin.requests).toHaveLength(1);
  });

  it("denies a same-host redirect to another port", async () => {
    const target = await serve((_q, res) => res.end("stolen"));
    const origin = await serve((_q, res) => {
      res.writeHead(308, { location: `http://127.0.0.1:${target.port}/` });
      res.end();
    });
    expect((await failure(transport().request(req(`http://127.0.0.1:${origin.port}/`), new AbortController().signal))).code).toBe("EGRESS_DENIED");
    expect(target.requests).toEqual([]);
  });

  it("denies an https -> http downgrade redirect without a second request", async () => {
    const calls: string[] = [];
    const fake = (async (url: URL | string) => {
      calls.push(String(url));
      return new Response(null, { status: 301, headers: { location: "http://api.example.com/v1/models" } });
    }) as unknown as typeof fetch;
    const conn = connection({ allowedHosts: ["api.example.com"] });
    const e = await failure(transport(conn, { fetch: fake }).request(req("https://api.example.com/v1/models"), new AbortController().signal));
    expect(e.code).toBe("EGRESS_DENIED");
    expect(calls).toEqual(["https://api.example.com/v1/models"]);
  });

  it("caps text() at maxBytes", async () => {
    const s = await serve((_q, res) => res.end("x".repeat(10_000)));
    const r = await transport().request(req(`http://127.0.0.1:${s.port}/`), new AbortController().signal);
    const e = await failure(r.text(1000));
    expect(e.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("connect timeout (no response headers) is a retryable PROVIDER_UNAVAILABLE", async () => {
    const s = await serve(() => {
      /* never respond */
    });
    const e = await failure(transport(connection(), { connectTimeoutMs: 80 }).request(req(`http://127.0.0.1:${s.port}/`), new AbortController().signal));
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.code).toBe("PROVIDER_UNAVAILABLE");
    expect((e as ProviderError).retryable).toBe(true);
  });

  it("idle-read timeout ends a stalled body stream", async () => {
    const s = await serve((_q, res) => {
      res.writeHead(200);
      res.write("first");
    });
    const r = await transport(connection(), { idleTimeoutMs: 80 }).request(req(`http://127.0.0.1:${s.port}/`), new AbortController().signal);
    const chunks: string[] = [];
    const e = await failure(
      (async () => {
        for await (const c of r.body) chunks.push(new TextDecoder().decode(c));
      })(),
    );
    expect(chunks.join("")).toBe("first");
    expect(e.code).toBe("PROVIDER_UNAVAILABLE");
    expect(e.message).toMatch(/idle/);
  });

  it("total timeout bounds the whole request and is not retryable", async () => {
    const s = await serve((_q, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write("."), 20);
      res.on("close", () => clearInterval(t));
    });
    const r = await transport().request(req(`http://127.0.0.1:${s.port}/`, { timeoutMs: 120 }), new AbortController().signal);
    const e = await failure(r.text(1_000_000));
    expect(e.code).toBe("PROVIDER_UNAVAILABLE");
    expect(e instanceof ProviderError && e.retryable).toBe(false);
  });

  it("caller cancellation before and during the body yields CANCELLED", async () => {
    const s = await serve((_q, res) => {
      res.writeHead(200);
      res.write("a");
    });
    const pre = new AbortController();
    pre.abort();
    expect((await failure(transport().request(req(`http://127.0.0.1:${s.port}/`), pre.signal))).code).toBe("CANCELLED");
    const ac = new AbortController();
    const r = await transport().request(req(`http://127.0.0.1:${s.port}/`), ac.signal);
    setTimeout(() => ac.abort(), 30);
    expect((await failure(r.text(1000))).code).toBe("CANCELLED");
  });

  it("maps a refused connection to a retryable PROVIDER_UNAVAILABLE without leaking details", async () => {
    const s = await serve((_q, res) => res.end());
    const port = s.port;
    await s.close();
    servers.splice(servers.indexOf(s), 1);
    const e = await failure(transport().request(req(`http://127.0.0.1:${port}/`), new AbortController().signal));
    expect(e.code).toBe("PROVIDER_UNAVAILABLE");
    expect((e as ProviderError).retryable).toBe(true);
    expect(e.message).toMatch(/^network error/);
  });
});
