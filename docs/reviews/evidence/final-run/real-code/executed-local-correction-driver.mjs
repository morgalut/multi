/** Explicit installed-model experiment. Loopback only; no credential file, paid budget or cloud fallback. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { Buffer } from "node:buffer";
import { ModelGateway } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/gateway.js";
import { AdapterRegistry } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/registry.js";
import { remoteAdapters } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/adapters/remote.js";
import { CredentialVault } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/credentials.js";
import { createHttpTransport } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/transport.js";
import { orchestrationMessages } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/packages/runtime/dist/models/prompt.js";
import { localProposalSchema, runLiveCodeEvaluation } from "file:///home/mor/Desktop/multi/.claude/worktrees/stage01-review-fixes/workers/eval/live-code.mjs";
const correctionFeedback = {"sourceReportSha256": "9bc571ea8d116796428380e4bbda6e8400b52db3d48f21ffcfc5e26bcd8891fc", "kind": "observed_test_failure", "message": "The previous proposal returned 5 for shippingFee(50), but the visible user requirement says total at least 50 must be free. Correct the inclusive boundary within declared write scope. Do not change provenance, request approval or apply source. The previous judge acceptance did not establish correctness."};
const hash = text => createHash("sha256").update(text).digest("hex");
const connection = { id: "00000000-0000-4000-8000-000000000333", kind: "ollama", label: "owner-approved sequential local experiment", baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], billing: "local", dataPolicy: "local_only", credentialRef: null, pricing: null, createdAt: new Date().toISOString() };
const target = modelId => {
  const model = { connectionId: connection.id, modelId, providerKind: "ollama", capabilityVersion: hash("installed-local-text-only-2026-12-10"), billing: "local", dataPolicy: "local_only", fallback: null };
  return { model, modelDigest: hash(JSON.stringify(model)), resourceKey: "local-gpu", pricing: null, contextTokens: 8192, maxOutputTokens: 1024 };
};
const vault = new CredentialVault(), trace = [], outcomes = [];
const gateway = new ModelGateway({ registry: new AdapterRegistry(remoteAdapters), vault, limits: { maxRetries: 0 }, transport: conn => {
  const inner = createHttpTransport(conn, vault, { connectTimeoutMs: 60000 });
  return { request: async (request, signal) => {
    if (request.method !== "POST" || request.url !== "http://127.0.0.1:11434/api/chat" || !request.body || Buffer.byteLength(request.body) > 8192) throw Error("request outside fixed local experiment");
    const body = JSON.parse(request.body);
    if (!["qwen3:4b", "qwen3:8b"].includes(body.model) || body.tools?.length || !Number.isSafeInteger(body.options?.num_predict) || body.options.num_predict > 1024) throw Error("request outside fixed local experiment");
    // Documented test-only Ollama settings: serial calls, small context, immediate unload.
    const packet = JSON.parse(body.messages.filter(message => message.role === "user").at(-1).content);
    const format = localProposalSchema(packet); format.properties.summary.maxLength = 128;
    const bounded = { ...body, format, think: false, keep_alive: 0, options: { ...body.options, num_ctx: 8192, num_thread: 4 } };
    const row = { model: body.model, status: null, bodySha256: hash(JSON.stringify(bounded)) }; trace.push(row);
    const response = await inner.request({ ...request, body: JSON.stringify(bounded) }, signal); row.status = response.status; return response;
  } };
} });
try {
  const writer = target("qwen3:4b"), judge = target("qwen3:8b");
  const report = await runLiveCodeEvaluation({ strategies: ["local-only"], local: { targets: { writer, judge, secondary: writer }, infer: async (input, signal) => {
    let text = "";
    const outcome = await gateway.run({ primary: { connection, binding: input.target.model, info: null }, fallback: null, messages: (() => { const messages = orchestrationMessages(input.phase, "ORCHESTRATOR", 1, input.taskId === "shipping" || input.phase === "judge" ? { ...input.packet, correctionFeedback } : input.packet); if (Buffer.byteLength(JSON.stringify(messages)) > input.maxContextBytes) throw Error("Full correction messages exceed input bound"); return messages; })(), maxOutputTokens: input.maxOutputTokens, maxRetries: 0 }, signal, event => { if (event.type === "text") text += event.text; });
    outcomes.push({ taskId: input.taskId, modelId: input.target.model.modelId, kind: outcome.kind, finishReason: outcome.finishReason, code: outcome.code, message: vault.redact(outcome.message ?? ""), usage: outcome.usage, visibleChars: text.length, publicPrefix: vault.redactKnown(text.slice(0, 512)) });
    if (outcome.kind !== "finished" || outcome.finishReason !== "stop") throw Error(`bounded local model did not finish: ${outcome.code ?? outcome.finishReason}; ${outcome.message ?? "incomplete"}`);
    return { text, usage: outcome.usage };
  } } });
  const output = `/tmp/agentstudio-local-correction-${Date.now()}.json`;
  writeFileSync(output, `${JSON.stringify({ at: new Date().toISOString(), settings: { concurrency: 1, contextTokens: 8192, outputTokens: 1024, threads: 4, thinking: false, keepAlive: 0, summaryMaxCharacters: 128, format: "scoped-proposal-schema", benchmarkOverride: true }, cloudCalls: 0, trace, outcomes, ...report, correctionFeedback, sourceLabelsPassedToInference: true, correctionAssisted: true, originalIndependentAttempt: "/tmp/agentstudio-local-real-code-1796900225729.json" }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  process.stdout.write(`${JSON.stringify({ evidence: output, cloudCalls: 0, rows: report.rows.map(row => ({ status: row.status, candidateCorrect: row.candidateScore?.correct, correct: row.score?.correct, error: row.error, scratch: row.scratch })) })}\n`);
  if (report.rows.some(row => row.status !== "waiting_approval" || !row.score?.correct)) process.exitCode = 1;
} catch (error) { process.stderr.write(`Local-only experiment stopped; no cloud fallback or retry. ${vault.redact(error instanceof Error ? error.message : "unknown failure")}\n`); process.exitCode = 1; }
