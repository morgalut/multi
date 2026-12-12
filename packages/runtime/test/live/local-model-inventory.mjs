/** Read-only local model inventory through the existing egress-enforcing gateway. No cloud fallback. */
import { ModelGateway } from "../../dist/models/gateway.js";
import { AdapterRegistry } from "../../dist/models/registry.js";
import { remoteAdapters } from "../../dist/models/adapters/remote.js";
import { CredentialVault } from "../../dist/models/credentials.js";
import process from "node:process";
const connection = { id: "00000000-0000-4000-8000-000000000333", kind: "ollama", label: "explicit local inventory", baseUrl: "http://127.0.0.1:11434", allowedHosts: ["127.0.0.1"], billing: "local", dataPolicy: "local_only", credentialRef: null, pricing: null, createdAt: new Date().toISOString() };
const gateway = new ModelGateway({ registry: new AdapterRegistry(remoteAdapters), vault: new CredentialVault(), limits: { probeTimeoutMs: 5000, maxRetries: 0 } });
try { const models = await gateway.probe(connection, new Date().toISOString()); process.stdout.write(`${JSON.stringify({ available: true, models: models.map(m => m.modelId), cloudCalls: 0 })}\n`); }
catch { process.stdout.write('{"available":false,"cloudCalls":0,"rawDiagnosticsSuppressed":true}\n'); process.exitCode = 1; }
