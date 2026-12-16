/** Conservative input/output JSON Schema profile before invoking the SDK's bundled AJV compiler.
 * No refs, regexes, formats or composition: unsupported constraints disable the tool, never vanish.
 */
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import type { JsonSchemaType, JsonSchemaValidator, jsonSchemaValidator } from "@modelcontextprotocol/client";
import { DomainError } from "../domain/errors.js";

const ANNOTATIONS = new Set(["title", "description", "default", "examples", "$comment"]);
const LIMITS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems", "minLength", "maxLength", "minProperties", "maxProperties"]);
const TYPES = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);
const DIALECTS = new Set(["https://json-schema.org/draft/2020-12/schema", "http://json-schema.org/draft-07/schema#", "https://json-schema.org/draft-07/schema"]);
const fail = () => new DomainError("CAPABILITY_UNSUPPORTED", "unsupported MCP schema or schema complexity limit");

function checkSchema(schema: unknown): void {
  let bytes: number;
  try { bytes = new TextEncoder().encode(JSON.stringify(schema)).byteLength; } catch { throw fail(); }
  if (bytes > 32 * 1024) throw fail();
  let nodes = 0;
  function walk(value: unknown, depth: number): void {
    if (++nodes > 256 || depth > 16) throw fail();
    if (typeof value === "boolean") return;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw fail();
    for (const [key, entry] of Object.entries(value)) {
      if (ANNOTATIONS.has(key)) continue;
      // GitHub marks argument-to-header metadata; it is not a JSON Schema constraint
      // and grants no transport header forwarding or execution permission.
      if(key==='x-mcp-header'){if(typeof entry!=='string'||!/^[-A-Za-z0-9_]{1,64}$/.test(entry))throw fail();continue;}
      if (key === "$schema") { if (typeof entry !== "string" || !DIALECTS.has(entry)) throw fail(); }
      else if (key === "type") {
        const types = Array.isArray(entry) ? entry : [entry];
        if (types.length === 0 || types.length > 7 || types.some(t => typeof t !== "string" || !TYPES.has(t))) throw fail();
      } else if (key === "properties") {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry) || Object.keys(entry).length > 64) throw fail();
        for (const child of Object.values(entry)) walk(child, depth + 1);
      } else if (key === "items" || key === "additionalProperties") walk(entry, depth + 1);
      else if (key === "required") {
        if (!Array.isArray(entry) || entry.length > 64 || entry.some(v => typeof v !== "string")) throw fail();
      } else if (LIMITS.has(key)) {
        if (typeof entry !== "number" || !Number.isFinite(entry)) throw fail();
      } else if (key === "enum") { if (!Array.isArray(entry) || entry.length === 0 || entry.length > 64) throw fail(); }
      else if (key !== "const") throw fail();
    }
  }
  walk(schema, 0);
}

export class BoundedMcpSchemaValidator implements jsonSchemaValidator {
  private readonly sdk = new AjvJsonSchemaValidator();
  getValidator<T>(schema: unknown): JsonSchemaValidator<T> {
    checkSchema(schema);
    try {
      // The bounded structural check precedes the SDK's dialect/type validation. Its Tool JSON
      // Schema type has explicit optional undefined fields that differ from JsonSchemaType.
      const validate = this.sdk.getValidator<T>(schema as JsonSchemaType);
      return (input) => {
        const result = validate(input);
        return result.valid ? result : { valid: false, data: undefined, errorMessage: "MCP value does not match its approved schema" };
      };
    } catch { throw fail(); }
  }
}
