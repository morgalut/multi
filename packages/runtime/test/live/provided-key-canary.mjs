/** Explicit owner-provided credential canary. No completion call, retry, account login or raw diagnostics. */
import { readFileSync, lstatSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { stdout } from "node:process";
import { randomUUID } from "node:crypto";
import { ModelGateway } from "../../dist/models/gateway.js";
import { AdapterRegistry } from "../../dist/models/registry.js";
import { remoteAdapters } from "../../dist/models/adapters/remote.js";
import { CredentialVault } from "../../dist/models/credentials.js";
import { createHttpTransport } from "../../dist/models/transport.js";
const path = fileURLToPath(new URL("../../../../.env.local", import.meta.url));
const mode = lstatSync(path);
if (!mode.isFile() || mode.isSymbolicLink() || (mode.mode & 0o077)) throw Error("credential file must be a private regular file");
const source = readFileSync(path, "utf8");
const keys = {
  openai_compatible: [...new Set(source.match(/sk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}/g) ?? [])],
  anthropic: [...new Set(source.match(/sk-ant-[A-Za-z0-9_-]{20,}/g) ?? [])],
};
if (Object.values(keys).some(values => values.length > 1) || !Object.values(keys).some(values => values.length)) throw Error("provider credential selection is missing or ambiguous");
const vault = new CredentialVault(), connections = [], trace = [];
for (const [kind, candidates] of Object.entries(keys)) {
  if (!candidates.length) continue;
  const id = randomUUID(), baseUrl = kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1";
  vault.provide(id, candidates[0]); connections.push({ id, kind, label: "owner-approved live canary", baseUrl, allowedHosts: [new URL(baseUrl).hostname], billing: "metered", dataPolicy: "cloud_allowed", credentialRef: `agentStudio.credential.${id}`, pricing: null, createdAt: new Date().toISOString() });
}
const gateway = new ModelGateway({ registry: new AdapterRegistry(remoteAdapters), vault, limits: { maxRetries: 0, probeTimeoutMs: 20000 }, transport: connection => {
  const inner = createHttpTransport(connection, vault);
  return { request: async (request, signal) => {
    if (request.method !== "GET") throw Error("canary permits model listing only");
    const row = { provider: connection.kind, method: "GET", endpoint: new URL(request.url).pathname, receivedHttpResponse: false, status: null }; trace.push(row);
    const response = await inner.request(request, signal); row.receivedHttpResponse = true; row.status = response.status; return response;
  } };
} });
const results = [];
for (const connection of connections) {
  try {
    const models = await gateway.probe(connection, new Date().toISOString());
    const candidates = models.map(m => m.modelId).filter(id => /^(gpt-6(?:\.\d+)?-(?:luna|terra|sol)|claude-haiku-[45]-[5])(?:$|[-.])/.test(id)).slice(0, 20);
    results.push({ provider: connection.kind, authenticated: true, discoveredModels: models.length, candidateModels: candidates });
  } catch (error) { results.push({ provider: connection.kind, authenticated: false, code: typeof error?.code === "string" && /^[A-Z_]+$/.test(error.code) ? error.code : "UNCLASSIFIED", rawDetailsSuppressed: true }); }
}
for (const connection of connections) vault.clear(connection.id);
const report = { completedAt: new Date().toISOString(), authorizedMaximumUsd: 3, completionCalls: 0, results, trace };
writeFileSync("/tmp/agentstudio-live-canary.json", JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
stdout.write(JSON.stringify(report) + "\n");
