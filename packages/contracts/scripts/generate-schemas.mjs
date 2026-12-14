// Generates protocols/schemas/*.schema.json from the zod contracts (zod 4 z.toJSONSchema).
// Usage: `pnpm --filter @agent-studio/contracts run schemas:generate` (builds dist first).
// Importing this module has no side effects; files are written only when it is run directly.
import { mkdirSync, writeFileSync } from "node:fs";
import { argv, stdout } from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

/** Recursively sort object keys (arrays keep their order) for deterministic output. */
export function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
    return out;
  }
  return value;
}

/** Canonical file text: sorted keys, 2-space indent, trailing newline. */
export function serializeSchema(schema) {
  return `${JSON.stringify(sortKeys(schema), null, 2)}\n`;
}

function methodMap(methods) {
  const shape = {};
  for (const [name, m] of Object.entries(methods)) shape[name] = z.strictObject({ params: m.params, result: m.result });
  return z.strictObject(shape);
}

/**
 * Build all protocol JSON Schemas from a contracts module (src or dist).
 * @param {typeof import("../src/index.js")} contracts
 * @returns {Record<string, unknown>} file name -> sorted JSON Schema object
 */
export function buildSchemas(contracts) {
  const gen = (schema) => sortKeys(z.toJSONSchema(schema));
  return {
    "project-edit-v15-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.ProjectEditRuntimeMethods) })),
    ...(contracts.DirectEditRuntimeMethods ? { "direct-edit-v14-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.DirectEditRuntimeMethods) })) } : {}),
    "project-context-v13-methods.schema.json": gen(z.strictObject({methods: methodMap(contracts.ProjectContextRuntimeMethods)})),
    "model-catalog-v12-methods.schema.json": gen(z.strictObject({methods: methodMap(contracts.ModelCatalogRuntimeMethods)})),
    "model-assets-v11-methods.schema.json": gen(z.strictObject({methods: methodMap(contracts.ModelAssetRuntimeMethods)})),
    "message.schema.json": gen(contracts.Message),
    "event.schema.json": gen(contracts.Event),
    "session.schema.json": gen(contracts.Session),
    "runtime-methods.schema.json": gen(
      z.strictObject({
        methods: methodMap(contracts.RuntimeMethods),
        notifications: z.strictObject({ ...contracts.RuntimeNotifications }),
      }),
    ),
    "native-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.NativeMethods) })),
    ...(contracts.PatchNativeMethods ? { "patch-native-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.PatchNativeMethods) })) } : {}),
    ...(contracts.PatchRuntimeMethods ? { "patch-v5-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.PatchRuntimeMethods) })) } : {}),
    ...(contracts.WorkflowRuntimeMethods ? { "workflow-v6-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.WorkflowRuntimeMethods) })) } : {}),
    ...(contracts.HarnessRuntimeMethods ? { "harness-v10-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.HarnessRuntimeMethods) })) } : {}),
    ...(contracts.HarnessNativeMethods ? { "harness-native-v1-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.HarnessNativeMethods) })) } : {}),
    ...(contracts.ContextRuntimeMethods ? { "context-v9-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.ContextRuntimeMethods) })) } : {}),
    ...(contracts.OrchestratorRuntimeMethods ? { "orchestrator-v8-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.OrchestratorRuntimeMethods) })) } : {}),
    ...(contracts.ReviewerRuntimeMethods ? { "reviewer-v7-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.ReviewerRuntimeMethods) })) } : {}),
    ...(contracts.McpNativeMethods
      ? { "mcp-native-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.McpNativeMethods) })) }
      : {}),
    ...(contracts.McpRuntimeMethods
      ? { "mcp-v4-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.McpRuntimeMethods) })) }
      : {}),
    ...(contracts.ModelRuntimeMethods
      ? { "model-v3-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.ModelRuntimeMethods) })) }
      : {}),
    ...(contracts.SafetyRuntimeMethods
      ? { "safety-v2-methods.schema.json": gen(z.strictObject({ methods: methodMap(contracts.SafetyRuntimeMethods) })) }
      : {}),
  };
}

const here = dirname(fileURLToPath(import.meta.url));
export const SCHEMAS_DIR = resolve(here, "../../../protocols/schemas");

if (argv[1] && import.meta.url === pathToFileURL(resolve(argv[1])).href) {
  const contracts = await import(pathToFileURL(resolve(here, "../dist/index.js")).href);
  mkdirSync(SCHEMAS_DIR, { recursive: true });
  for (const [file, schema] of Object.entries(buildSchemas(contracts))) {
    writeFileSync(resolve(SCHEMAS_DIR, file), serializeSchema(schema));
    stdout.write(`wrote protocols/schemas/${file}\n`);
  }
}
