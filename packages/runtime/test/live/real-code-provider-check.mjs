/** Owner-approved real-code comparison. Existing scheduler, gateway, transport, vault and shared test budget. */
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { TextEncoder } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import process from "node:process";
import { ModelGateway } from "../../dist/models/gateway.js";
import { AdapterRegistry } from "../../dist/models/registry.js";
import { remoteAdapters } from "../../dist/models/adapters/remote.js";
import { CredentialVault } from "../../dist/models/credentials.js";
import { createHttpTransport } from "../../dist/models/transport.js";
import { orchestrationMessages } from "../../dist/models/prompt.js";
import { MAXIMUM_MICRO_USD, reserveRequest } from "./api-test-budget.mjs";
import { runLiveCodeEvaluation } from "../../../../workers/eval/live-code.mjs";
const hash = text => createHash("sha256").update(text).digest("hex");
const ledgerPath = "/tmp/agentstudio-owner-api-budget.json";
const definition = [
  { kind: "openai_compatible", model: "gpt-6-luna", baseUrl: "https://api.openai.com/v1", pattern: /sk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}/g },
  { kind: "anthropic", model: "claude-haiku-5-5", baseUrl: "https://api.anthropic.com", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g },
];
async function main() {
  if (process.argv.includes("--plan")) {
    process.stdout.write(`${JSON.stringify({ maximumUsd: MAXIMUM_MICRO_USD / 1000000, maximumAdditionalPosts: 14, perPostReservationUsd: .25, maximumBodyBytes: 8192, maximumOutputTokens: 1024, tools: false, automaticRetries: 0, implicitFallback: false, models: definition.map(d => d.model) })}\n`);
    return;
  }
  const path = fileURLToPath(new URL("../../../../.env.local", import.meta.url));
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077) throw Error("credential file must remain private");
  const source = readFileSync(path, "utf8"), vault = new CredentialVault(), trace = [];
  const providers = definition.map(d => {
    const matches = [...new Set(source.match(d.pattern) ?? [])];
    if (matches.length !== 1) throw Error("credential selection missing or ambiguous");
    const id = randomUUID(); vault.provide(id, matches[0]);
    const pricing = { inputPerMTok: 100000, outputPerMTok: 500000 };
    const connection = { id, kind: d.kind, label: "owner-approved real-code experiment", baseUrl: d.baseUrl, allowedHosts: [new URL(d.baseUrl).hostname], billing: "metered", dataPolicy: "cloud_allowed", credentialRef: `agentStudio.credential.${id}`, pricing, createdAt: new Date().toISOString() };
    const model = { connectionId: id, modelId: d.model, providerKind: d.kind, capabilityVersion: hash("text-only-live-check-2026-12-10"), billing: "metered", dataPolicy: "cloud_allowed", fallback: null };
    return { connection, target: { model, modelDigest: hash(JSON.stringify(model)), pricing, resourceKey: id, contextTokens: null, maxOutputTokens: 1024 } };
  });
  const gateway = new ModelGateway({ registry: new AdapterRegistry(remoteAdapters), vault, limits: { maxRetries: 0 }, transport: connection => {
    const inner = createHttpTransport(connection, vault);
    return { request: async (request, signal) => {
      if (request.method !== "POST") throw Error("real-code test permits fixed completion requests only");
      const reservation = reserveRequest(ledgerPath, connection.kind, request.body, request.url);
      const entry = { id: reservation.id, provider: connection.kind, requestBodyDigest: hash(request.body), requestBodyBytes: new TextEncoder().encode(request.body).byteLength, status: null };
      trace.push(entry);
      const response = await inner.request(request, signal); entry.status = response.status;
      return response;
    } };
  } });
  try {
    const writer = providers[0].target, judge = providers[1].target;
    const report = await runLiveCodeEvaluation({ targets: { writer, judge, secondary: writer }, infer: async (input, signal) => {
      const provider = providers.find(p => p.connection.id === input.target.model.connectionId);
      if (!provider) throw Error("target is outside approved provider set");
      let text = "";
      const outcome = await gateway.run({ primary: { connection: provider.connection, binding: input.target.model, info: null }, fallback: null, messages: orchestrationMessages(input.phase, "ORCHESTRATOR", 1, input.packet), maxOutputTokens: input.maxOutputTokens, maxRetries: 0 }, signal, event => { if (event.type === "text") text += event.text; });
      if (outcome.kind !== "finished" || outcome.finishReason !== "stop") throw Error("provider did not complete a bounded proposal");
      return { text, usage: outcome.usage };
    } });
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    const output = `/tmp/agentstudio-real-code-live-${Date.now()}.json`;
    const totalChargedAndHeldMicroUsd = ledger.reservations.reduce((n, r) => n + (ledger.settlements?.find(s => s.reservationId === r.id)?.chargedMicroUsd ?? r.reservedMicroUsd), 0);
    const evidence = { at: new Date().toISOString(), maximumUsd: MAXIMUM_MICRO_USD / 1000000, grossReservationsUsd: ledger.reservations.length * .25, totalChargedAndHeldUsd: totalChargedAndHeldMicroUsd / 1000000, configuredPricingNotInvoice: true, trace, ...report };
    writeFileSync(output, `${vault.redactKnown(JSON.stringify(evidence, null, 2))}\n`, { mode: 0o600, flag: "wx" });
    process.stdout.write(`${JSON.stringify({ evidence: output, paidCalls: report.paidCalls, totalChargedAndHeldUsd: evidence.totalChargedAndHeldUsd, baseline: report.baseline.passed, totalChecks: report.baseline.total, rows: report.rows.map(row => ({ strategy: row.strategy, status: row.status, correct: row.score?.correct ?? null, candidateCorrect: row.candidateScore?.correct ?? null, error: row.error ?? null, scratch: row.scratch ?? null, calls: row.paidCalls })) })}\n`);
    if (report.rows.filter(row => row.strategy !== "local-only").some(row => row.status !== "waiting_approval" || !row.score.correct)) process.exitCode = 1;
  } finally { for (const provider of providers) vault.clear(provider.connection.id); }
}
main().catch(() => { process.stderr.write("Real-code check stopped; raw diagnostics suppressed. Shared reservations are retained.\n"); process.exitCode = 1; });
