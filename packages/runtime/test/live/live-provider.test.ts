/**
 * Opt-in live provider test (Stage 03). Skipped unless AGENTSTUDIO_LIVE_PROVIDER is set.
 * Budget: one listing call and one completion capped at AGENTSTUDIO_LIVE_MAX_TOKENS (default 32).
 *
 *   AGENTSTUDIO_LIVE_PROVIDER=ollama AGENTSTUDIO_LIVE_BASE_URL=http://127.0.0.1:11434 \
 *   AGENTSTUDIO_LIVE_MODEL=qwen3:4b ./scripts/pnpm.sh --filter @agent-studio/runtime exec vitest run test/live
 *
 * Remote providers additionally need AGENTSTUDIO_LIVE_API_KEY (read from the environment only,
 * never written anywhere) and are metered: the cap above bounds the spend.
 */
import { describe, expect, it } from "vitest";
import { ProviderKind, type ModelConnection } from "@agent-studio/contracts";
import { createHttpTransport } from "../../src/models/transport.js";
import { CredentialVault } from "../../src/models/credentials.js";
import { remoteAdapters } from "../../src/models/adapters/remote.js";
import type { ProviderEvent } from "../../src/models/types.js";

const env = process.env;
const kind = env.AGENTSTUDIO_LIVE_PROVIDER;

describe.skipIf(!kind)("live provider (opt-in)", () => {
  it("lists models and streams one bounded completion through the egress-enforcing transport", async () => {
    const providerKind = ProviderKind.parse(kind);
    const baseUrl = env.AGENTSTUDIO_LIVE_BASE_URL ?? "";
    const modelId = env.AGENTSTUDIO_LIVE_MODEL ?? "";
    const secret = env.AGENTSTUDIO_LIVE_API_KEY;
    expect(baseUrl, "AGENTSTUDIO_LIVE_BASE_URL").not.toBe("");
    expect(modelId, "AGENTSTUDIO_LIVE_MODEL").not.toBe("");
    const host = new URL(baseUrl).hostname.toLowerCase();
    const loopback = host === "localhost" || host.startsWith("127.") || host === "[::1]";
    const id = "0a11ce00-0000-4000-8000-00000000live".replace("live", "0001");
    const connection: ModelConnection = {
      id, kind: providerKind, label: "live", baseUrl, allowedHosts: [host],
      billing: loopback ? "local" : "metered", dataPolicy: loopback ? "local_only" : "cloud_allowed",
      credentialRef: secret ? `agentStudio.credential.${id}` : null, pricing: null, createdAt: new Date().toISOString(),
    };
    const vault = new CredentialVault();
    if (secret) vault.provide(id, secret);
    const adapter = remoteAdapters.find((a) => a.kind === providerKind);
    expect(adapter, `adapter for ${providerKind}`).toBeDefined();
    const ctx = { connection, http: createHttpTransport(connection, vault) };
    const signal = AbortSignal.timeout(120_000);

    const models = await adapter!.listModels(ctx, signal);
    expect(models.map((m) => m.modelId)).toContain(modelId);

    const events: ProviderEvent[] = [];
    const maxOutputTokens = Number(env.AGENTSTUDIO_LIVE_MAX_TOKENS ?? 32);
    for await (const e of adapter!.stream(ctx, { modelId, maxOutputTokens, messages: [{ role: "user", content: "Reply with the single word: pong" }] }, signal)) events.push(e);

    const terminal = events.at(-1);
    expect(terminal?.type, JSON.stringify(terminal)).toBe("finish");
    expect(events.filter((e) => e.type === "finish" || e.type === "error")).toHaveLength(1);
    // Reasoning models may spend the whole budget before visible text; still require a usage report.
    const usage = events.find((e) => e.type === "usage");
    expect(usage, "provider reported usage").toBeDefined();
    if (secret) expect(JSON.stringify(events)).not.toContain(secret);
    console.log(`[live] ${providerKind} ${modelId}: ${events.filter((e) => e.type === "text_delta").length} deltas, usage=${JSON.stringify(usage)}, finish=${JSON.stringify(terminal)}`);
  }, 180_000);
});
