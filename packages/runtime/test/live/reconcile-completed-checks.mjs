/** Offline owner-run reconciliation of preserved, completed gateway evidence; never makes requests. */
import { readFileSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import process from "node:process";
import { settleCompletedRequest } from "./api-test-budget.mjs";
const ledgerPath = "/tmp/agentstudio-owner-api-budget.json";
for (const path of process.argv.slice(2)) {
  if (!/^\/tmp\/agentstudio-(?:paid-|real-code-live-)\d+\.json$/.test(path)) throw Error("unsupported preserved evidence path");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024 || stat.mode & 0o077) throw Error("evidence must be bounded/private");
  const bytes = readFileSync(path), report = JSON.parse(bytes), evidenceSha256 = createHash("sha256").update(bytes).digest("hex");
  const already = new Set((JSON.parse(readFileSync(ledgerPath, "utf8")).settlements ?? []).map(s => s.reservationId));
  let settled = 0;
  if (Array.isArray(report.results)) {
    if (report.results.length !== report.trace.length) throw Error("ambiguous completion evidence");
    for (let i = 0; i < report.results.length; i++) {
      const result = report.results[i], trace = report.trace[i];
      if (result.outcome !== "finished" || result.finishReason !== "stop" || result.provider !== trace.provider || trace.status !== 200) throw Error("failed/unknown evidence cannot settle");
      if (already.has(trace.reservationId)) continue;
      settleCompletedRequest(ledgerPath, trace.reservationId, { provider: result.provider, status: 200, finishReason: "stop", inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens, evidenceSha256 }); settled++;
    }
  } else {
    const calls = report.rows.flatMap(row => row.calls ?? []);
    if (calls.length !== report.trace.length || report.trace.some(t => t.status !== 200)) throw Error("incomplete real-code evidence");
    for (const provider of ["openai_compatible", "anthropic"]) {
      const model = provider === "anthropic" ? "claude-haiku-5-5" : "gpt-6-luna";
      const observed = calls.filter(c => c.modelId === model), traces = report.trace.filter(t => t.provider === provider);
      if (observed.length !== traces.length) throw Error("ambiguous provider evidence");
      // Parallel requests lack per-call correlation in the historical report. Charge each at
      // that provider group's MAX observed input AND output usage, a conservative upper bound.
      const inputTokens = Math.max(...observed.map(c => c.usage.inputTokens)), outputTokens = Math.max(...observed.map(c => c.usage.outputTokens));
      if (observed.some(c => !Number.isSafeInteger(c.usage.inputTokens) || !Number.isSafeInteger(c.usage.outputTokens))) throw Error("unknown usage cannot settle");
      for (const trace of traces) {
        if (already.has(trace.id)) continue;
        settleCompletedRequest(ledgerPath, trace.id, { provider, status: 200, finishReason: "stop", inputTokens, outputTokens, evidenceSha256 }); settled++;
      }
    }
  }
  process.stdout.write(`${JSON.stringify({ evidenceSha256, completedReservationsSettled: settled, unknownReservationsUnchanged: true, conservativeRatesMultiple: 100 })}\n`);
}
const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
const total = ledger.reservations.reduce((n, r) => n + (ledger.settlements?.find(s => s.reservationId === r.id)?.chargedMicroUsd ?? r.reservedMicroUsd), 0);
process.stdout.write(`${JSON.stringify({ maximumMicroUsd: ledger.maximumMicroUsd, totalChargedAndHeldMicroUsd: total, reservations: ledger.reservations.length, settlements: ledger.settlements?.length ?? 0 })}\n`);
