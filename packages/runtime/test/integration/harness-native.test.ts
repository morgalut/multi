/** Explicit stock-reference test inside native isolation; no API key/account files or cloud inference. */
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HarnessRelayLaunchRequest, type Session, type HarnessTurnBinding } from "@agent-studio/contracts";
import { NativeSafetyConnection } from "../../src/adapters/native-safety.js";
import { NativeHarnessAuthority, type NativeHarnessChannel } from "../../src/adapters/native-harness.js";
import { HarnessProviderRelay } from "../../src/models/harnesses/provider-relay.js";
import { BoundedHarnessRpc } from "../../src/models/harnesses/rpc.js";
import { CodexTranscript, codexNativeThreadParams, codexTurnParams, harnessPin, verifyCodexThread, inspectCodexAuxiliary } from "../../src/models/harnesses/codex.js";
import type { HarnessMessage } from "../../src/models/harnesses/jsonl.js";
import { PreparedNativeCodexTurn, type NativeCodexTurnPins } from "../../src/models/harnesses/native-turn.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const hash = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");
const hashFile = async (path: string) => { const digest = createHash("sha256"); for await (const bytes of createReadStream(path)) digest.update(bytes as Buffer); return digest.digest("hex"); };
describe.skipIf(process.env["AGENTSTUDIO_NATIVE_HARNESS"] !== "1")("stock reference through isolated native relay", () => {
  it("runs the reusable prepared-turn service only after exact approval and verifies the full journal", async () => {
    const temporary = mkdtempSync(join(tmpdir(), "agentstudio-harness-service-"));
    const workspace = join(temporary, "workspace"), scratch = join(temporary, "private"), tools = join(temporary, "tools");
    for (const path of [workspace, scratch, tools]) mkdirSync(path, { mode: 0o700 });
    const source = "Scoped service fixture.\n", instruction = "Reply with the single word pong. No tools.";
    writeFileSync(join(workspace, "a.txt"), source);
    for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base"]]) execFileSync("/usr/bin/git", ["-C", workspace, ...args], { env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, stdio: "ignore" });
    const tool = (name: string) => { const path = join(tools, name); copyFileSync(join(root, "target/release", name), path); chmodSync(path, 0o700); return path; };
    const corePath = tool("agentstudio-core"), shimPath = tool("agentstudio-exec-shim");
    const session: Session = { id: randomUUID(), workspaceId: "isolated-harness-service-fixture", mode: "PLAN", policy: "MANUAL", policyVersion: 0, status: "active", createdAt: new Date().toISOString() };
    const native = await NativeSafetyConnection.open({ workspaceRoot: workspace, scratchParent: scratch, corePath, shimPath, coreDigest: await hashFile(corePath), shimDigest: await hashFile(shimPath), workspaceTrusted: true }, session);
    const authority = new NativeHarnessAuthority(native); let prepared: PreparedNativeCodexTurn | undefined, calls = 0;
    try {
      const snapshot = await native.request("snapshot.create", {}) as { baseCommit: string; snapshotDigest: string };
      const executable = realpathSync(process.env["AGENTSTUDIO_CODEX_REFERENCE"] ?? "/home/mor/.local/bin/codex");
      const pins: NativeCodexTurnPins = { sessionId: session.id, workspaceId: session.workspaceId, sessionStatus: session.status, mode: session.mode, policy: session.policy, policyVersion: 0, agentId: "fixture", taskId: randomUUID(), providerId: "fixture-only", instructionDigest: hash(instruction), modelId: "gpt-6-luna", modelDigest: hash("fixture-model"), billing: "local", baseCommit: snapshot.baseCommit, snapshotDigest: snapshot.snapshotDigest, harnessVersion: "0.175.0", schemaDigest: hash(readFileSync(join(root, "fixtures/harnesses/codex-schema-reference.json"))), executableDigest: await hashFile(executable), scope: [{ path: "a.txt", sha256: hash(source) }] };
      const launch = { id: randomUUID(), sessionId: session.id, serverId: randomUUID(), workspaceId: session.workspaceId, mode: session.mode, policyVersion: 0, argv: ["/tools/harness", "app-server", "--listen", "stdio://"], env: { CODEX_EXEC_SERVER_URL: "none", CODEX_HOME: "/tmp/home/.codex" }, secretEnvNames: [], mounts: [{ hostPath: executable, sandboxPath: "/tools/harness" }], workspaceAccess: "snapshot_read_only" as const, network: "denied" as const, expiresAt: Date.now() + 60000 };
      prepared = await PreparedNativeCodexTurn.prepare({ authority, pins, currentPins: () => structuredClone(pins), instruction, launch, addressSpaceBytes: 1073741824, timeoutMs: 60000, infer: async (_signal, emit) => { calls++; emit({ type: "text", text: "pong" }); return { kind: "finished", finishReason: "stop", usage: { inputTokens: 12, outputTokens: 3, costMicroUsd: null, billing: "local" } }; } });
      expect(calls).toBe(0);
      const assessment = prepared.assessment();
      const receipt = await authority.decide(assessment.contextId, assessment.request, assessment.requestDigest, "approve");
      expect(receipt).not.toBeNull(); const events: string[] = [];
      const result = await prepared.start(receipt!.token, event => events.push(event.type));
      expect(result.text).toBe("pong"); expect(result.summary.state).toBe("completed"); expect(calls).toBe(1); expect(events.at(-1)).toBe("finish");
      expect(readFileSync(join(workspace, "a.txt"), "utf8")).toBe(source); expect(prepared.stats()).toMatchObject({ state: "closed", cleanupFailed: false });
      writeFileSync("/tmp/agentstudio-stock-coordinator-result.json", JSON.stringify({ status: "passed", reference: "0.175.0", gatewayCalls: calls, realProviderCalls: 0, events, completeJournalVerified: true, sourceUnchanged: true }) + "\n", { mode: 0o600 });
    } finally { await prepared?.close().catch(() => {}); native.close(); rmSync(temporary, { recursive: true, force: true }); }
  }, 90000);
  it("normalizes one text-only turn without source/tool/home access or real provider credentials", async () => {
    const temporary = mkdtempSync(join(tmpdir(), "agentstudio-harness-stock-")), workspace = join(temporary, "workspace"), scratch = join(temporary, "private"), tools = join(temporary, "tools");
    for (const path of [workspace, scratch, tools]) { mkdirSync(path, { mode: 0o700 }); chmodSync(path, 0o700); }
    const source = "Selected harmless reference source.\n";
    writeFileSync(join(workspace, "a.txt"), source); writeFileSync(join(workspace, "unselected.txt"), "This file must not enter child scope.\n");
    for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base"]]) execFileSync("/usr/bin/git", ["-C", workspace, ...args], { env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, stdio: "ignore" });
    const tool = (name: string) => { const path = join(tools, name); copyFileSync(join(root, "target/release", name), path); chmodSync(path, 0o700); return path; };
    const corePath = tool("agentstudio-core"), shimPath = tool("agentstudio-exec-shim");
    const session: Session = { id: randomUUID(), workspaceId: "isolated-harness-fixture", mode: "PLAN", policy: "MANUAL", policyVersion: 0, status: "active", createdAt: new Date().toISOString() };
    const native = await NativeSafetyConnection.open({ workspaceRoot: workspace, scratchParent: scratch, corePath, shimPath, coreDigest: hash(readFileSync(corePath)), shimDigest: hash(readFileSync(shimPath)), workspaceTrusted: true }, session);
    const authority = new NativeHarnessAuthority(native); let relay: HarnessProviderRelay | undefined, channel: NativeHarnessChannel | undefined, rpc: BoundedHarnessRpc | undefined;
    const trace: string[] = []; let gatewayCalls = 0;
    try {
      const context = await authority.prepare([{ path: "a.txt", sha256: hash(source) }]);
      expect(context.aggregateLimits).toBe(true);
      expect(context.input).not.toContain("unselected.txt");
      const input = `Reply with the single word pong. Do not use tools. Scoped source:\n${context.input}`;
      relay = await HarnessProviderRelay.open({ input, modelId: "gpt-6-luna", pin: "fixture-pin", currentPin: () => "fixture-pin", infer: async (_signal, emit) => { gatewayCalls++; emit({ type: "text", text: "pong" }); return { kind: "finished", finishReason: "stop", usage: { inputTokens: 12, outputTokens: 3, costMicroUsd: null, billing: "local" } }; } });
      const executable = realpathSync(process.env["AGENTSTUDIO_CODEX_REFERENCE"] ?? "/home/mor/.local/bin/codex");
      const request = HarnessRelayLaunchRequest.parse({ harness: { agentId: "reference-fixture", taskId: randomUUID(), modelId: "gpt-6-luna", providerId: "fixture-only", harnessVersion: "0.175.0", schemaDigest: hash(readFileSync(join(root, "fixtures/harnesses/codex-schema-reference.json"))), baseCommit: context.baseCommit, snapshotDigest: context.snapshotDigest, contextDigest: context.bundleDigest, executableDigest: await hashFile(executable), profileVersion: 1, timeoutMs: 60000, maxOutputBytes: 1048576, launch: { id: randomUUID(), sessionId: session.id, serverId: randomUUID(), workspaceId: session.workspaceId, mode: session.mode, policyVersion: session.policyVersion, argv: ["/tools/harness", "app-server", "--listen", "stdio://"], env: { CODEX_EXEC_SERVER_URL: "none", CODEX_HOME: "/tmp/home/.codex" }, secretEnvNames: [], mounts: [{ hostPath: executable, sandboxPath: "/tools/harness" }], workspaceAccess: "snapshot_read_only", network: "denied", expiresAt: Date.now() + 60000 } }, relaySocketPath: relay.socketPath, syntheticTokenDigest: relay.tokenDigest, turnInputDigest: hash(input), addressSpaceBytes: 1073741824 });
      const digest = await authority.assess(context.contextId, request);
      const receipt = await authority.decide(context.contextId, request, digest, "approve"); expect(receipt).not.toBeNull();
      channel = await authority.launch(context.contextId, request, receipt!.token, relay.token);
      // eslint-disable-next-line prefer-const -- Early notifications inspect these placeholders before correlated responses bind them.
      let transcript: CodexTranscript | undefined, binding: HarnessTurnBinding | undefined, publicText = "";
      const pending: HarnessMessage[] = [];
      let finish!: () => void, fail!: (error: Error) => void;
      const complete = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
      // Installed-client reference traffic is evidence, not authorization. Preserve bounded method names only.
      const accept = (message: HarnessMessage) => {
        if (!("method" in message)) throw Error("unexpected response in harness notification stream");
        if (message.method === "warning") writeFileSync("/tmp/agentstudio-stock-warning.json", JSON.stringify(message).split(relay!.token).join("[SYNTHETIC]") + "\n", { mode: 0o600 });
        if (message.method === "turn/completed") { const turn = (message.params as { turn: Record<string, unknown> }).turn; writeFileSync("/tmp/agentstudio-stock-terminal-status.json", JSON.stringify({ keys: Object.keys(turn), itemsView: turn["itemsView"], status: turn["status"], items: Array.isArray(turn["items"]) ? (turn["items"] as Record<string, unknown>[]).map(item => ({ id: item["id"], type: item["type"] })) : null }) + "\n", { mode: 0o600 }); }
        if (inspectCodexAuxiliary(message, true, binding?.threadId)) return;
        if (!transcript) { pending.push(message); return; }
        if (message.method === "turn/completed" && (message.params as { turn: { itemsView?: string } }).turn.itemsView === "summary") {
          void rpc!.request("thread/turns/list", { threadId: binding!.threadId, limit: 1, itemsView: "full" }).then(snapshot => {
            const page = snapshot as { data: Record<string, unknown>[]; nextCursor?: string | null };
            if (page.nextCursor != null) throw Error("additional unapproved thread history exists");
            const thread = { id: binding!.threadId, turns: page.data };
            writeFileSync("/tmp/agentstudio-stock-full-snapshot-status.json", JSON.stringify({ idMatches: thread.id === binding!.threadId, turns: thread.turns.map(turn => ({ id: turn["id"], status: turn["status"], itemsView: turn["itemsView"], items: Array.isArray(turn["items"]) ? (turn["items"] as Record<string, unknown>[]).map(item => ({ id: item["id"], type: item["type"] })) : null })) }) + "\n", { mode: 0o600 });
            if (thread.id !== binding!.threadId || thread.turns.length !== 1 || thread.turns[0]!["id"] !== binding!.turnId || thread.turns[0]!["itemsView"] !== "full") throw Error("full scoped terminal snapshot unavailable");
            const resolved = transcript!.accept({ method: "turn/completed", params: { threadId: binding!.threadId, turn: thread.turns[0]! } });
            for (const event of resolved.events) { if (event.type === "finish") finish(); if (event.type === "error") fail(new Error(event.code)); }
          }).catch(error => fail(error instanceof Error ? error : new Error("full snapshot failed")));
          return;
        }
        const output = transcript.accept(message);
        for (const event of output.events) {
          if (event.type === "text_delta") publicText += event.text;
          if (event.type === "error") { fail(new Error(event.code)); return; }
          if (event.type === "finish") finish();
        }
      };
      channel.onClose(() => { if (transcript?.summary().state !== "completed") fail(new Error("native harness channel ended before verified terminal evidence")); });
      rpc = new BoundedHarnessRpc(channel, message => { try { trace.push(message.method); if (trace.length > 256) throw Error("reference notification budget exceeded"); accept(message); } catch (error) { fail(error instanceof Error ? error : new Error("reference notification rejected")); rpc?.close(); } });
      // Attach before awaiting initialization so an early close cannot create an unhandled promise.
      void complete.catch(() => {});
      await rpc.initialize();
      const seed = { sessionId: session.id, workspaceId: session.workspaceId, mode: session.mode, policy: session.policy, policyVersion: 0, modelId: "gpt-6-luna", modelDigest: hash("fixture-model"), scopeDigest: hash(context.input), contextDigest: hash(input), usageBaseline: { inputTokens: 0, outputTokens: 0 }, scratchRoot: "/work", threadId: "pending", turnId: "pending", billing: "local" as const };
      const thread = await rpc.request("thread/start", codexNativeThreadParams(seed));
      const threadId = (thread as { thread: { id: string } }).thread.id;
      const publicThread = thread as Record<string, unknown>;
      writeFileSync("/tmp/agentstudio-stock-thread-status.json", JSON.stringify({ fields: Object.keys(publicThread), model: publicThread["model"], cwd: publicThread["cwd"], approvalPolicy: publicThread["approvalPolicy"], approvalsReviewer: publicThread["approvalsReviewer"], sandbox: publicThread["sandbox"], instructionSources: publicThread["instructionSources"], runtimeWorkspaceRoots: publicThread["runtimeWorkspaceRoots"], activePermissionProfile: publicThread["activePermissionProfile"], multiAgentMode: publicThread["multiAgentMode"], warnings: pending.filter(m => "method" in m && ["configWarning", "remoteControl/status/changed"].includes(m.method)) }).split(relay.token).join("[SYNTHETIC]") + "\n", { mode: 0o600 });
      verifyCodexThread(thread, { ...seed, threadId });
      const turn = await rpc.request("turn/start", codexTurnParams({ ...seed, threadId }, input));
      const turnId = (turn as { turn: { id: string } }).turn.id;
      binding = { ...seed, threadId, turnId }; transcript = new CodexTranscript(binding, () => harnessPin(binding!));
      for (const message of pending.splice(0)) accept(message);
      const timer = setTimeout(() => fail(new Error("reference turn terminal deadline")), 30000);
      try { await complete; } finally { clearTimeout(timer); }
      expect(publicText).toBe("pong"); expect(gatewayCalls).toBe(1); expect(transcript.summary().state).toBe("completed");
      expect(readFileSync(join(workspace, "a.txt"), "utf8")).toBe(source);
      writeFileSync("/tmp/agentstudio-stock-harness-result.json", JSON.stringify({ status: "passed", reference: "0.175.0", gatewayCalls, realProviderCalls: 0, publicText, methods: trace, sourceUnchanged: true }) + "\n", { mode: 0o600 });
    } catch (error) {
      writeFileSync("/tmp/agentstudio-stock-harness-result.json", JSON.stringify({ status: "failed", gatewayCalls, realProviderCalls: 0, methods: trace, termination: channel?.termination ?? null, error: error instanceof Error ? error.message : "unknown" }) + "\n", { mode: 0o600 }); throw error;
    } finally { rpc?.close(); await channel?.closeAsync().catch(() => {}); await relay?.close(); native.close(); rmSync(temporary, { recursive: true, force: true }); }
  }, 90000);
});
