/** Private inference-only endpoint. Existing native receipts authorize launch; this grants no execution/tools. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, randomUUID, createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayEvent, GatewayOutcome } from "../gateway.js";
import { DomainError } from "../../domain/errors.js";

interface Options {
  readonly input: string; readonly modelId: string; readonly pin: string; readonly currentPin: () => string;
  /** Captures the existing gateway's pinned target/context. Child body/headers are never forwarded to it. */
  readonly infer: (signal: AbortSignal, emit: (event: GatewayEvent) => void) => Promise<Pick<GatewayOutcome, "kind" | "finishReason" | "usage">>;
}
const MAX_BODY = 1024 * 1024, MAX_TEXT = 49152;
function includesExactInput(value: unknown, expected: string): boolean {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }]; let nodes = 0, matched = 0;
  const enqueue = (child: unknown, depth: number): boolean => {
    if (depth > 32 || nodes + pending.length >= 8192) return false;
    pending.push({ value: child, depth }); return true;
  };
  while (pending.length) {
    const item = pending.pop()!;
    if (++nodes > 8192 || item.depth > 32) return false;
    if (item.value === expected) matched++;
    if (Array.isArray(item.value)) { for (const child of item.value) if (!enqueue(child, item.depth + 1)) return false; }
    else if (item.value && typeof item.value === "object") {
      const record = item.value as Record<string, unknown>;
      if (typeof record["type"] === "string" && /function_call|tool_call|computer_call|shell_call/.test(record["type"])) return false;
      for (const key in record) if (Object.hasOwn(record, key) && !enqueue(record[key], item.depth + 1)) return false;
    }
  }
  return matched === 1;
}
function responseEvents(model: string, text: string, usage: GatewayOutcome["usage"]): string {
  const id = `resp_${randomUUID()}`, itemId = `msg_${randomUUID()}`;
  const part = { type: "output_text", text, annotations: [] };
  const item = { id: itemId, type: "message", role: "assistant", status: "completed", content: [part] };
  const response = { id, object: "response", model, status: "completed", output: [item], ...(usage.inputTokens !== null && usage.outputTokens !== null ? { usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens } } : {}) };
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.content_part.added", output_index: 0, item_id: itemId, content_index: 0, part: { ...part, text: "" } },
    { type: "response.output_text.delta", output_index: 0, item_id: itemId, content_index: 0, delta: text },
    { type: "response.output_text.done", output_index: 0, item_id: itemId, content_index: 0, text },
    { type: "response.content_part.done", output_index: 0, item_id: itemId, content_index: 0, part },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  return events.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join("");
}
export class HarnessProviderRelay {
  readonly token = randomBytes(32).toString("hex");
  readonly tokenDigest = createHash("sha256").update(this.token).digest("hex");
  readonly socketPath: string;
  private readonly directory: string;
  private readonly directoryIdentity: { dev: number; ino: number };
  private readonly server: Server;
  private claimed = false; private closed = false;
  private readonly controller = new AbortController();
  private closing: Promise<void> | undefined;
  private constructor(private readonly options: Readonly<Options>) {
    this.directory = mkdtempSync(join(tmpdir(), "agentstudio-harness-relay-")); chmodSync(this.directory, 0o700);
    this.directoryIdentity = lstatSync(this.directory);
    this.socketPath = join(this.directory, "provider.sock");
    this.server = createServer({ maxHeaderSize: 16384 }, (req, res) => { void this.handle(req, res).catch(() => this.reject(res, 502)); });
    this.server.maxConnections = 4; this.server.maxRequestsPerSocket = 1; this.server.headersTimeout = 10000; this.server.requestTimeout = 30000; this.server.keepAliveTimeout = 1;
    this.server.on("clientError", (_error, socket) => socket.destroy());
  }
  static async open(options: Options): Promise<HarnessProviderRelay> {
    if (Buffer.byteLength(options.input) < 1 || Buffer.byteLength(options.input) > MAX_TEXT || !options.modelId || options.modelId.length > 256 || !options.pin) throw new DomainError("INVALID_MESSAGE", "invalid bounded harness relay binding");
    const relay = new HarnessProviderRelay(Object.freeze({ ...options }));
    try {
      await new Promise<void>((resolve, reject) => { relay.server.once("error", reject); relay.server.listen(relay.socketPath, () => { relay.server.removeListener("error", reject); resolve(); }); });
      chmodSync(relay.socketPath, 0o600); return relay;
    } catch { await relay.close(); throw new DomainError("UNSUPPORTED_ISOLATION", "private harness relay could not listen"); }
  }
  private reject(res: ServerResponse, status: number): void {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json", connection: "close" }); res.end('{"error":{"message":"Pinned harness inference refused"}}');
  }
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    req.socket.setTimeout(30000, () => req.destroy());
    if (this.closed || this.options.currentPin() !== this.options.pin) return this.reject(res, 403);
    if (req.method !== "POST" || req.url !== "/v1/responses" || req.headers["transfer-encoding"] || req.headers["expect"] || !req.headers["content-type"]?.startsWith("application/json")) return this.reject(res, 400);
    const lengths = req.rawHeaders.filter((_value, index) => index % 2 === 0).filter(name => name.toLowerCase() === "content-length");
    const auths = req.rawHeaders.filter((_value, index) => index % 2 === 0).filter(name => name.toLowerCase() === "authorization");
    const length = Number(req.headers["content-length"]), bearer = Buffer.from(req.headers.authorization ?? ""), expected = Buffer.from(`Bearer ${this.token}`);
    if (auths.length !== 1 || bearer.length !== expected.length || !timingSafeEqual(bearer, expected)) return this.reject(res, 403);
    if (lengths.length !== 1 || !Number.isSafeInteger(length) || length < 1 || length > MAX_BODY) return this.reject(res, 413);
    const parts: Buffer[] = []; let size = 0;
    for await (const chunk of req) { const bytes = Buffer.from(chunk as Uint8Array); size += bytes.length; if (size > length || size > MAX_BODY) return this.reject(res, 413); parts.push(bytes); }
    if (size !== length) return this.reject(res, 400);
    let body: unknown; try { body = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return this.reject(res, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return this.reject(res, 400);
    const record = body as Record<string, unknown>;
    if (record["model"] !== this.options.modelId || record["stream"] !== true || record["previous_response_id"] || !includesExactInput(record["input"], this.options.input)) return this.reject(res, 403);
    if (this.claimed) return this.reject(res, 409);
    if (this.options.currentPin() !== this.options.pin) return this.reject(res, 403);
    this.claimed = true;
    const abort = () => { if (!res.writableEnded) this.controller.abort(); };
    req.once("aborted", abort); res.once("close", abort);
    let text = "";
    try {
      const outcome = await this.options.infer(this.controller.signal, event => {
        if (this.closed || this.controller.signal.aborted || this.options.currentPin() !== this.options.pin) throw new DomainError("STALE_BASE", "harness inference binding changed");
        if (event.type !== "text") throw new DomainError("POLICY_DENIED", "harness relay cannot deliver tools, retries or fallbacks");
        text += event.text; if (Buffer.byteLength(text) > MAX_TEXT) throw new DomainError("BUDGET_EXCEEDED", "harness public text exceeds bound");
      });
      if (this.closed || this.controller.signal.aborted || this.options.currentPin() !== this.options.pin || outcome.kind !== "finished" || outcome.finishReason !== "stop") return this.reject(res, 502);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "close" }); res.end(responseEvents(this.options.modelId, text, outcome.usage));
    } catch { this.controller.abort(); this.reject(res, 502); }
    finally { req.removeListener("aborted", abort); res.removeListener("close", abort); }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true; this.controller.abort();
    this.closing = new Promise<void>(resolve => {
      this.server.close(() => {
        try { const current = lstatSync(this.directory); if (!current.isSymbolicLink() && current.dev === this.directoryIdentity.dev && current.ino === this.directoryIdentity.ino) rmSync(this.directory, { recursive: true, force: true }); } catch { /* missing/replaced private directory is never removed */ }
        resolve();
      }); this.server.closeAllConnections();
    }); return this.closing;
  }
}
