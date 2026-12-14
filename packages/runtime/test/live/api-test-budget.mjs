/** Test-only append-only holds and completed-usage settlements. Failed/unknown outcomes retain full holds. */
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { Buffer } from "node:buffer";

// Owner explicitly increased the combined authorization by$3 on2026-12-10; prior holds stay charged.
export const MAXIMUM_MICRO_USD = 6_000_000;
export const RESERVATION_MICRO_USD = 250_000;
export function reserveRequest(path, provider, body, endpoint) {
  const expected = provider === "anthropic"
    ? { model: "claude-haiku-5-5", endpoint: "https://api.anthropic.com/v1/messages" }
    : provider === "openai_compatible"
      ? { model: "gpt-6-luna", endpoint: "https://api.openai.com/v1/chat/completions" } : null;
  if (!expected || endpoint !== expected.endpoint || typeof body !== "string" || Buffer.byteLength(body) > 8192) throw Error("live request outside fixed budget profile");
  const parsed = JSON.parse(body);
  const fields = provider === "anthropic" ? ["model", "max_tokens", "system", "messages", "stream"] : ["model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens"];
  if (!parsed || Object.keys(parsed).some(key => !fields.includes(key)) || parsed.stream !== true
      || !Array.isArray(parsed.messages) || parsed.messages.length < 1 || parsed.messages.length > 4
      || parsed.messages.some(message => !message || Object.keys(message).some(key => !["role", "content"].includes(key)) || !["user", "system", "assistant"].includes(message.role) || typeof message.content !== "string")
      || (parsed.system !== undefined && typeof parsed.system !== "string")
      || (parsed.max_tokens !== undefined && parsed.max_completion_tokens !== undefined)
      || (parsed.stream_options !== undefined && JSON.stringify(parsed.stream_options) !== '{"include_usage":true}')) throw Error("live request outside fixed budget profile");
  const cap = parsed.max_completion_tokens ?? parsed.max_tokens;
  if (parsed.model !== expected.model || !Number.isSafeInteger(cap) || cap < 1 || cap > 1024 || parsed.tools?.length || parsed.service_tier || parsed.prompt_cache_key || parsed.thinking) throw Error("live request outside fixed budget profile");
  // Verified selected models are $0.10/$0.50 per million input/output tokens (2026-12-10).
  // Reserve $0.25:12288 byte-tokens including bounded framing at $10/M input,
  // plus1024 output at $50/M (<$0.175 total, rates100x the verified selected-model prices).
  // No tools, caching controls, retries, parallel choices or premium tiers.
  return withLedger(path, ledger => {
    if (chargedBudget(ledger) + RESERVATION_MICRO_USD > MAXIMUM_MICRO_USD) throw Error("combined live test budget exhausted");
    const reservation = { id: randomUUID(), provider, model: expected.model, reservedMicroUsd: RESERVATION_MICRO_USD, at: new Date().toISOString() };
    ledger.reservations.push(reservation);
    return reservation;
  });
}
/** Fixed text-only Gemini live profile: 2048 body bytes + bounded framing, <=4096 output tokens.
 * At the existing conservative $10/M input and $50/M output rates, <=$0.24576 fits one $0.25 hold.
 * No settlement is attempted for this profile; every hold remains charged until owner reconciliation.
 */
export function reserveGeminiRequest(path,body,endpoint) {
  if(endpoint!=="https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:streamGenerateContent?alt=sse"||typeof body!=="string"||Buffer.byteLength(body)>2048)throw Error("Gemini request outside fixed live profile");
  const p=JSON.parse(body),textParts=value=>Array.isArray(value)&&value.length>0&&value.length<=8&&value.every(v=>v&&Object.keys(v).length===1&&typeof v.text==="string");
  if(!p||Object.keys(p).some(k=>!["contents","systemInstruction","generationConfig"].includes(k))||!Array.isArray(p.contents)||p.contents.length<1||p.contents.length>4||p.contents.some(m=>!m||Object.keys(m).some(k=>!["role","parts"].includes(k))||!["user","model"].includes(m.role)||!textParts(m.parts))||p.systemInstruction!==undefined&&(!p.systemInstruction||Object.keys(p.systemInstruction).some(k=>k!=="parts")||!textParts(p.systemInstruction.parts))||!p.generationConfig||Object.keys(p.generationConfig).some(k=>k!=="maxOutputTokens")||!Number.isSafeInteger(p.generationConfig.maxOutputTokens)||p.generationConfig.maxOutputTokens<1||p.generationConfig.maxOutputTokens>4096)throw Error("Gemini request outside fixed live profile");
  return withLedger(path,ledger=>{if(chargedBudget(ledger)+RESERVATION_MICRO_USD>MAXIMUM_MICRO_USD)throw Error("combined live test budget exhausted");const reservation={id:randomUUID(),provider:"gemini",model:"gemini-2.5-flash-lite",profile:"gemini-text-live-v1",reservedMicroUsd:RESERVATION_MICRO_USD,at:new Date().toISOString()};ledger.reservations.push(reservation);return reservation;});
}
function conservativeUsageCost(inputTokens, outputTokens) {
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || inputTokens > 12288 || !Number.isSafeInteger(outputTokens) || outputTokens < 0 || outputTokens > 1024) throw Error("unknown or out-of-profile usage cannot settle a reservation");
  return inputTokens * 10 + outputTokens * 50;
}
function chargedBudget(ledger) {
  const settlements = ledger.settlements ?? [];
  if (!Array.isArray(settlements) || new Set(settlements.map(s => s.reservationId)).size !== settlements.length) throw Error("invalid budget settlements");
  for (const settlement of settlements) {
    const reservation = ledger.reservations.find(r => r.id === settlement.reservationId);
    if (!reservation || reservation.provider !== settlement.provider || settlement.status !== 200 || settlement.finishReason !== "stop" || !/^[a-f0-9]{64}$/.test(settlement.evidenceSha256) || settlement.chargedMicroUsd !== conservativeUsageCost(settlement.inputTokens, settlement.outputTokens) || settlement.chargedMicroUsd > reservation.reservedMicroUsd) throw Error("invalid budget settlement proof");
  }
  return ledger.reservations.reduce((total, reservation) => total + (settlements.find(s => s.reservationId === reservation.id)?.chargedMicroUsd ?? reservation.reservedMicroUsd), 0);
}
/** Only the trusted test owner supplies proof from a finished200 gateway call with known usage.
 * Charge rates100x current selected-model prices; retain immutable original hold and evidence SHA.
 * Failed, cancelled, truncated, unobserved and missing-usage calls cannot release any allowance.
 */
export function settleCompletedRequest(path, reservationId, proof) {
  return withLedger(path, ledger => {
    const reservation = ledger.reservations.find(r => r.id === reservationId);
    if (!reservation || reservation.provider !== proof.provider || proof.status !== 200 || proof.finishReason !== "stop" || !/^[a-f0-9]{64}$/.test(proof.evidenceSha256)) throw Error("incomplete settlement proof");
    if ((ledger.settlements ?? []).some(s => s.reservationId === reservationId)) throw Error("reservation already settled");
    const chargedMicroUsd = conservativeUsageCost(proof.inputTokens, proof.outputTokens);
    if (chargedMicroUsd > reservation.reservedMicroUsd) throw Error("usage exceeds original reservation");
    const settlement = { reservationId, provider: proof.provider, status: 200, finishReason: "stop", inputTokens: proof.inputTokens, outputTokens: proof.outputTokens, chargedMicroUsd, evidenceSha256: proof.evidenceSha256, at: new Date().toISOString() };
    ledger.settlements = [...(ledger.settlements ?? []), settlement];
    return { chargedMicroUsd, totalChargedAndHeldMicroUsd: chargedBudget(ledger) };
  });
}
function withLedger(path, mutate) {
  const lockPath = `${path}.lock`;
  const fd = openSync(lockPath, "wx", 0o600);
  try {
    let ledger = { version: 1, maximumMicroUsd: MAXIMUM_MICRO_USD, reservations: [] };
    if (existsSync(path)) {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw Error("budget ledger is not private");
      ledger = JSON.parse(readFileSync(path, "utf8"));
    }
    if (ledger.version !== 1 || ![3_000_000, MAXIMUM_MICRO_USD].includes(ledger.maximumMicroUsd) || !Array.isArray(ledger.reservations) || ledger.reservations.length > 256 || new Set(ledger.reservations.map(r => r.id)).size !== ledger.reservations.length || ledger.reservations.some(r => r.reservedMicroUsd !== RESERVATION_MICRO_USD)) throw Error("invalid budget ledger");
    if (ledger.maximumMicroUsd !== MAXIMUM_MICRO_USD) {
      ledger.authorizations = [...(ledger.authorizations ?? []), { previousMaximumMicroUsd: ledger.maximumMicroUsd, maximumMicroUsd: MAXIMUM_MICRO_USD, authority: "owner: additional three dollars for experiments", at: new Date().toISOString() }];
      ledger.maximumMicroUsd = MAXIMUM_MICRO_USD;
    }
    chargedBudget(ledger);
    const result = mutate(ledger);
    const temporary = `${path}.${randomUUID()}.tmp`;
    const temporaryFd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(temporaryFd, `${JSON.stringify(ledger, null, 2)}\n`); fsyncSync(temporaryFd); }
    finally { closeSync(temporaryFd); }
    renameSync(temporary, path);
    const directoryFd = openSync(dirname(path), "r");
    try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    return result;
  } finally { closeSync(fd); unlinkSync(lockPath); }
}
