import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as contracts from "../src/index.js";
import { buildSchemas, serializeSchema, sortKeys } from "../scripts/generate-schemas.mjs";
import { PROTOCOLS_DIR } from "./fixtures.js";

const SCHEMAS_DIR = `${PROTOCOLS_DIR}schemas/`;
const EXPECTED_FILES = [
  "context-v9-methods.schema.json",
  "direct-edit-v14-methods.schema.json",
  "event.schema.json",
  "harness-native-v1-methods.schema.json",
  "harness-v10-methods.schema.json",
  "mcp-native-methods.schema.json",
  "mcp-v4-methods.schema.json",
  "message.schema.json",
  "model-assets-v11-methods.schema.json",
  "model-catalog-v12-methods.schema.json",
  "model-v3-methods.schema.json",
  "native-methods.schema.json",
  "orchestrator-v8-methods.schema.json",
  "patch-native-methods.schema.json",
  "patch-v5-methods.schema.json",
  "project-context-v13-methods.schema.json",
  "project-edit-v15-methods.schema.json",
  "reviewer-v7-methods.schema.json",
  "runtime-methods.schema.json",
  "safety-v2-methods.schema.json",
  "session.schema.json",
  "workflow-v6-methods.schema.json",
];

describe("generated JSON Schemas (protocols/schemas)", () => {
  const built = buildSchemas(contracts);

  it("builds exactly the expected files", () => {
    expect(Object.keys(built).sort()).toEqual(EXPECTED_FILES);
  });

  it("committed directory contains exactly the generated files", () => {
    expect(readdirSync(SCHEMAS_DIR).sort()).toEqual(EXPECTED_FILES);
  });

  it.each(EXPECTED_FILES)("%s has no drift from the zod contracts (run `pnpm schemas:generate`)", (file) => {
    const committed = readFileSync(`${SCHEMAS_DIR}${file}`, "utf8");
    expect(committed).toBe(serializeSchema(built[file]));
    expect(committed.endsWith("}\n")).toBe(true);
  });

  it("generation is deterministic", () => {
    const again = buildSchemas(contracts);
    for (const f of EXPECTED_FILES) expect(serializeSchema(again[f])).toBe(serializeSchema(built[f]));
  });

  it("sortKeys sorts recursively and keeps array order", () => {
    expect(JSON.stringify(sortKeys({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: 2 } }))).toBe('{"a":{"c":2,"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it("strict objects are closed in the JSON Schemas", () => {
    const session = built["session.schema.json"] as { additionalProperties?: unknown; $schema?: unknown };
    expect(session.additionalProperties).toBe(false);
    expect(session.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    const text = serializeSchema(built["event.schema.json"]);
    expect(text).not.toContain('"additionalProperties": true');
  });
});
