/** Opt-in live integration: actual Ollama -> runtime -> native approval -> HTTP MCP -> real repo data.
 * The MCP endpoint serves a fixed read of copied real source; it cannot run model-provided paths/code.
 * Run outside the agent-tool sandbox with explicit socket/namespace approval, after `cargo build`.
 */
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Event, ModelConnection, NativeSafetyConfig, Session } from "@agent-studio/contracts";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { McpHost } from "../../src/mcp/host.js";
import type { RuntimeToolGateway } from "../../src/mcp/ports.js";
import { ModelGateway } from "../../src/models/gateway.js";
import { AdapterRegistry } from "../../src/models/registry.js";
import { CredentialVault } from "../../src/models/credentials.js";
import { createFakeAdapter } from "../../src/models/adapters/fake.js";
import { ollamaAdapter } from "../../src/models/adapters/ollama.js";
import { randomIds, systemClock } from "../../src/adapters/system.js";
import { SqliteUnitOfWork } from "../../src/persistence/sqlite.js";
import { SafetyService } from "../../src/workflow/safety-service.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

describe.skipIf(process.env["AGENTSTUDIO_LIVE_MCP"] !== "1")("real local model and native-authorized MCP integration", () => {
  it("records approval before serving actual DESIGN.md data and preserves original source", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "agentstudio-live-mcp-"));
    const workspace = join(tmp, "workspace"); const scratch = join(tmp, "scratch");
    mkdirSync(workspace, { mode: 0o700 }); mkdirSync(scratch, { mode: 0o700 });
    const original = readFileSync(join(root, "DESIGN.md"));
    for (const file of ["DESIGN.md", "Cargo.toml", "package.json"]) copyFileSync(join(root, file), join(workspace, file));
    for (const args of [["init", "-q"], ["add", "DESIGN.md", "Cargo.toml", "package.json"], ["-c", "user.name=Live Test", "-c", "user.email=live@example.invalid", "commit", "-qm", "real source snapshot"]]) {
      execFileSync("/usr/bin/git", ["-C", workspace, ...args], { env: {}, stdio: "ignore" });
    }
    const corePath = join(tmp, "agentstudio-core"); const shimPath = join(tmp, "agentstudio-exec-shim");
    copyFileSync(join(root, "target/debug/agentstudio-core"), corePath);
    copyFileSync(join(root, "target/debug/agentstudio-exec-shim"), shimPath);
    chmodSync(corePath, 0o700); chmodSync(shimPath, 0o700);
    const config: NativeSafetyConfig = { workspaceRoot: workspace, scratchParent: scratch, corePath, shimPath,
      coreDigest: digest(readFileSync(corePath)), shimDigest: digest(readFileSync(shimPath)), workspaceTrusted: true };
    const uow = SqliteUnitOfWork.open(join(tmp, "runtime.sqlite"), { clock: systemClock, ids: randomIds });
    const tools: RuntimeToolGateway = { definitions: session => host.definitions(session), call: (...args) => host.call(...args) };
    const gateway = new ModelGateway({ registry: new AdapterRegistry([createFakeAdapter(), ollamaAdapter]), vault: new CredentialVault() });
    const service = new RuntimeService({allowTestModels:true, uow, clock: systemClock, ids: randomIds, gateway, tools });
    const safety = new SafetyService(service, config);
    const host = new McpHost({ uow, clock: systemClock, ids: randomIds, safety,
      getSession: id => service.getSession(id), emit: (id, event) => service.recordEvent(id, event) });
    const events: Event[] = [];
    let approved = false; let reads = 0; let approvalFailure: unknown;
    const server = createServer(async (request, response) => {
      try {
        if (request.method !== "POST") { response.writeHead(405); response.end(); return; }
        const chunks: Buffer[] = []; let bytes = 0;
        for await (const chunk of request) {
          const b = Buffer.from(chunk as Uint8Array); bytes += b.length;
          if (bytes > 64 * 1024) throw new Error("request cap"); chunks.push(b);
        }
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: string | number; method: string; params?: Record<string, unknown> };
        if (message.id === undefined) { response.writeHead(202); response.end(); return; }
        let result: unknown;
        if (message.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "real-repository-reader", version: "1" } };
        else if (message.method === "tools/list") result = { tools: [{ name: "repository_design", description: "Read the real repository's language allocation table; call before answering mandatory language questions.",
          inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } }] };
        else if (message.method === "tools/call") {
          expect(approved, "the native-backed approval must finish before HTTP tool execution").toBe(true);
          expect(message.params?.["name"]).toBe("repository_design");
          expect(message.params?.["arguments"]).toEqual({});
          reads++;
          const design = readFileSync(join(workspace, "DESIGN.md"), "utf8");
          const start = design.indexOf("### 2.2 Language allocation"); const end = design.indexOf("### 2.3", start);
          result = { content: [{ type: "text", text: JSON.stringify({ file: "DESIGN.md", sha256: digest(design), content: design.slice(start, end) }) }] };
        } else throw new Error("unsupported protocol method");
        response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      } catch {
        response.writeHead(500, { "content-type": "application/json" }); response.end('{"error":"live test MCP endpoint rejected the request"}');
      }
    });
    const unsubscribe = service.subscribe(event => {
      events.push(event);
      if (event.payload.kind === "mcp.tool_call_decided" && event.payload.decision === "approved") approved = true;
      if (event.payload.kind === "mcp.tool_call_pending") {
        const pending = event.payload;
        // Scripted user decision only in this opt-in test; the production host has no auto-approval.
        void host!.handle("mcp.toolcall.decide", { request: pending.request, shownDigest: pending.requestDigest, decision: "approve" })
          .catch(error => { approvalFailure = error; });
      }
    });
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      const address = server.address(); if (!address || typeof address === "string") throw new Error("missing endpoint");
      const session = await service.handle("session.create", { workspaceId: "live-repository", mode: "CODE", policy: "MANUAL" }) as Session;
      const connection: Omit<ModelConnection, "createdAt"> = { id: randomUUID(), kind: "ollama", label: "Live local Ollama", baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"],
        billing: "local", dataPolicy: "local_only", credentialRef: null, pricing: null };
      await service.handle("models.connections.upsert", { connection });
      await service.handle("models.probe", { connectionId: connection.id });
      const modelId = process.env["AGENTSTUDIO_LIVE_MODEL"] ?? "qwen3:4b";
      await service.handle("session.setModel", { sessionId: session.id, model: { connectionId: connection.id, modelId }, fallback: null });
      const serverId = randomUUID();
      await host.handle("mcp.servers.upsert", { server: { id: serverId, name: "repo", label: "Real repository data", source: "user", enabled: true,
        transport: { kind: "http", url: `http://127.0.0.1:${address.port}/mcp`, allowedHosts: ["127.0.0.1"], allowLoopback: true, auth: { kind: "none" } } } });
      expect(await host.handle("mcp.connect", { serverId, sessionId: session.id })).toMatchObject({ status: { state: "connected" } });
      const available = await host.handle("mcp.tools.list", { serverId }) as Array<{ namespacedId: string }>;
      expect(available).toHaveLength(1);
      const lease = await safety.acquireMcp(session.id);
      try { expect(await lease.native.request("snapshot.create", {})).toMatchObject({ strictExecution: true }); }
      finally { lease.release(); }
      const { runId } = await service.handle("chat.send", { sessionId: session.id,
        text: `Call ${available[0]!.namespacedId} exactly once, then name the mandatory implementation languages from its real repository data. Do not guess. Keep your answer brief.` }) as { runId: string };
      await service.settled(runId);
      const output = events.flatMap(e => e.payload.kind === "model.text_delta" ? [e.payload.text] : []).join("");
      const resultSeq = events.filter(e => e.payload.kind === "mcp.tool_call_result").at(-1)?.seq ?? Number.MAX_SAFE_INTEGER;
      const finalAnswer = events.filter(e => e.seq > resultSeq).flatMap(e => e.payload.kind === "model.text_delta" ? [e.payload.text] : []).join("");
      const terminal = events.filter(e => ["model.stream_finished", "model.stream_failed", "model.stream_cancelled"].includes(e.payload.kind)).at(-1);
      const usage = uow.read(tx => tx.models.getUsage(runId));
      const journal = readFileSync(join(scratch, `agent-studio-evidence-${digest("live-repository")}.bin`));
      const evidencePath = join(tmpdir(), `agentstudio-stage04-live-${randomUUID()}.json`);
      writeFileSync(evidencePath, `${JSON.stringify({ modelId, source: "DESIGN.md", sourceSha256: digest(original), reads,
        terminal: terminal?.payload, usage, output, finalAnswer, nativeJournalSha256: digest(journal), nativeDispatchRecorded: journal.includes(Buffer.from('"event":"mcp.dispatch"')),
        nativeOutcomeRecorded: journal.includes(Buffer.from('"event":"mcp.outcome"')),
      }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      console.log(`[live-mcp] evidence=${evidencePath}`);
      expect(approvalFailure).toBeUndefined();
      expect(terminal?.payload).toMatchObject({ kind: "model.stream_finished" });
      expect(reads).toBe(1);
      expect(finalAnswer).toMatch(/TypeScript/i); expect(finalAnswer).toMatch(/Rust/i);
      expect(journal.includes(Buffer.from('"event":"mcp.dispatch"'))).toBe(true);
      expect(journal.includes(Buffer.from('"event":"mcp.outcome"'))).toBe(true);
      expect(digest(readFileSync(join(root, "DESIGN.md")))).toBe(digest(original));
      expect(digest(readFileSync(join(workspace, "DESIGN.md")))).toBe(digest(original));
    } finally {
      unsubscribe(); await host.close(); await service.dispose(); safety.dispose(); uow.close();
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 180_000);
});
