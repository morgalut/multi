import { describe, expect, it } from "vitest";
import { BoundedMcpSchemaValidator } from "../src/mcp/schema.js";

describe("bounded MCP schema validation", () => {
  it("validates nested arguments without coercion, adding defaults or removing fields", () => {
    const validator = new BoundedMcpSchemaValidator();
    const check = validator.getValidator({ type: "object", properties: {
      count: { type: "integer", minimum: 1, maximum: 4, default: 1 },
      values: { type: "array", maxItems: 2, items: { type: "string", maxLength: 10 } },
    }, required: ["count"], additionalProperties: false });
    expect(check(Object.freeze({ count: 2, values: Object.freeze(["a"]) })).valid).toBe(true);
    for (const bad of [{}, { count: "2" }, { count: 0 }, { count: 5 }, { count: 2, extra: true }, { count: 2, values: [1] }]) {
      const before = JSON.stringify(bad);
      expect(check(bad).valid).toBe(false);
      expect(JSON.stringify(bad)).toBe(before);
    }
  });

  it("refuses references, regexes and unsupported semantics rather than ignoring constraints", () => {
    const validator = new BoundedMcpSchemaValidator();
    for (const schema of [
      { type: "object", $ref: "https://attacker.invalid/schema.json" },
      { type: "object", properties: { input: { type: "string", pattern: "(a+)+$" } } },
      { type: "object", patternProperties: { ".*": { type: "string" } } },
      { type: "object", unevaluatedProperties: false },
      { type: "object", allOf: [{ type: "object" }] },
    ]) expect(() => validator.getValidator(schema)).toThrowError(/unsupported MCP schema/);
  });

  it("caps schema depth, node count and serialized size before compilation", () => {
    const validator = new BoundedMcpSchemaValidator();
    let schema: Record<string, unknown> = { type: "string" };
    for (let i = 0; i < 18; i++) schema = { type: "array", items: schema };
    expect(() => validator.getValidator(schema)).toThrow();
    expect(() => validator.getValidator({ type: "object", description: "x".repeat(32769) })).toThrow();
    const properties = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`p${i}`, { type: "string" }]));
    expect(() => validator.getValidator({ type: "object", properties })).toThrow();
    const loop: Record<string, unknown> = { type: "object" }; loop["properties"] = { loop };
    expect(() => validator.getValidator(loop)).toThrow();
  });
});

it('accepts bounded GitHub header annotations while enforcing owner and repository constraints',()=>{
 const v=new BoundedMcpSchemaValidator();const check=v.getValidator({type:'object',properties:{owner:{type:'string','x-mcp-header':'owner',minLength:1},repo:{type:'string','x-mcp-header':'repo'}},required:['owner','repo']});
 expect(check({owner:'morgalut',repo:'multi'}).valid).toBe(true);expect(check({owner:'',repo:3}).valid).toBe(false);
 expect(()=>v.getValidator({type:'string','x-mcp-header':{evil:true}})).toThrow();
});
