import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reserveRequest, settleCompletedRequest } from "./api-test-budget.mjs";
const url = "https://api.openai.com/v1/chat/completions";
const body = JSON.stringify({ model: "gpt-6-luna", stream: true, max_tokens: 512, messages: [{ role: "user", content: "pong" }] });
test("reservations survive a fresh reader and failures; twenty-fifth request is refused", () => {
  const path = join(mkdtempSync(join(tmpdir(), "agentstudio-budget-")), "ledger.json");
  for (let i = 0; i < 24; i++) reserveRequest(path, "openai_compatible", body, url);
  assert.throws(() => reserveRequest(path, "openai_compatible", body, url), /exhausted/);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).reservations.length, 24);
});
test("explicit six-dollar authorization preserves all prior three-dollar reservations", () => {
  const path = join(mkdtempSync(join(tmpdir(), "agentstudio-budget-")), "ledger.json");
  const reservations = Array.from({ length: 12 }, (_, index) => ({ id: `prior-${index}`, reservedMicroUsd: 250000 }));
  writeFileSync(path, JSON.stringify({ version: 1, maximumMicroUsd: 3000000, reservations }), { mode: 0o600 });
  reserveRequest(path, "openai_compatible", body, url);
  const current = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(current.maximumMicroUsd, 6000000);
  assert.deepEqual(current.reservations.slice(0, 12), reservations);
  assert.equal(current.reservations.length, 13);
});
test("unknown models, tool charges, enlarged bodies and endpoints cannot consume a reservation", () => {
  const path = join(mkdtempSync(join(tmpdir(), "agentstudio-budget-")), "ledger.json");
  for (const [candidate, endpoint] of [
    [body.replace("gpt-6-luna", "other-model"), url],
    [JSON.stringify({ ...JSON.parse(body), tools: [{}] }), url],
    [JSON.stringify({ ...JSON.parse(body), n: 20 }), url],
    [JSON.stringify({ ...JSON.parse(body), max_completion_tokens: 512 }), url],
    [body, "https://other.example/v1/chat/completions"],
    [body.replace("pong", "x".repeat(9000)), url],
    [body.replace("512", "1025"), url],
  ]) assert.throws(() => reserveRequest(path, "openai_compatible", candidate, endpoint), /fixed budget profile/);
  reserveRequest(path, "openai_compatible", body, url);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).reservations.length, 1);
});
test("real-code comparison allows bounded text and output within a conservative quarter-dollar hold", () => {
  const path = join(mkdtempSync(join(tmpdir(), "agentstudio-budget-")), "ledger.json");
  const request = JSON.stringify({ ...JSON.parse(body), max_tokens: 1024, messages: [{ role: "user", content: "x".repeat(7000) }] });
  reserveRequest(path, "openai_compatible", request, url);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).reservations.length, 1);
});
test("completed reported usage can conservatively settle a hold while failed and unknown outcomes remain charged", () => {
  const path = join(mkdtempSync(join(tmpdir(), "agentstudio-budget-")), "ledger.json");
  const reservations = Array.from({ length: 24 }, () => reserveRequest(path, "openai_compatible", body, url));
  const proof = { provider: "openai_compatible", status: 200, finishReason: "stop", inputTokens: 100, outputTokens: 20, evidenceSha256: "a".repeat(64) };
  for (const change of [{ status: 500 }, { inputTokens: null }, { finishReason: "error" }, { provider: "anthropic" }, { outputTokens: 1025 }]) assert.throws(() => settleCompletedRequest(path, reservations[0].id, { ...proof, ...change }));
  assert.throws(() => reserveRequest(path, "openai_compatible", body, url), /exhausted/);
  settleCompletedRequest(path, reservations[0].id, proof);
  assert.throws(() => reserveRequest(path, "openai_compatible", body, url), /exhausted/);
  settleCompletedRequest(path, reservations[1].id, proof);
  reserveRequest(path, "openai_compatible", body, url);
  const ledger = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(ledger.reservations.length, 25);
  assert.deepEqual(ledger.reservations.slice(0, 24), JSON.parse(JSON.stringify(reservations)));
  assert.equal(ledger.settlements[0].chargedMicroUsd, 2000);
  assert.throws(() => settleCompletedRequest(path, reservations[0].id, proof), /already settled/);
});
