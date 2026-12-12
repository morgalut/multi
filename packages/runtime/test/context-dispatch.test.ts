import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { dispatchContext } from "../src/context/dispatch.js";
const id = "00000000-0000-4000-8000-000000000001", text = "secret source body\n", hash = createHash("sha256").update(text).digest("hex");
const input = { inferenceId: id, purpose: "workflow.plan" as const, referenceId: id, model: { connectionId: id, modelId: "fake", providerKind: "fake" as const, capabilityVersion: "a".repeat(64), billing: "local" as const, dataPolicy: "local_only" as const, fallback: null }, modelDigest: "b".repeat(64), messages: [{ role: "system" as const, content: "required instruction" }, { role: "user" as const, content: text }], packet: { files: [{ path: "src/a.ts", hash, text }], feedback: [{ text: "secret user correction" }] }, maxInputBytes: 1024, outputTokens: 100, modelContextTokens: null };
it("binds full-message bytes and source citations without persisting source/feedback bodies in logs", () => {
  const event = dispatchContext(input); expect(event.status).toBe("ready"); expect(event.inputBytes).toBe(Buffer.byteLength(JSON.stringify(input.messages))); expect(event.components).toEqual(["feedback", "files"]);
  expect(JSON.stringify(event)).not.toContain("secret source body"); expect(JSON.stringify(event)).not.toContain("secret user correction");
  expect(dispatchContext({ ...input, messages: [...input.messages, { role: "system", content: "x" }] }).messagesDigest).not.toBe(event.messagesDigest);
  expect(dispatchContext({ ...input, maxInputBytes: 1 }).status).toBe("blocked"); expect(dispatchContext({ ...input, modelContextTokens: 10 }).status).toBe("blocked");
});
it("preserves selection offsets and refuses forged excerpts", () => {
  const selection = { path: "src/a.ts", hash: "c".repeat(64), text, contentHash: hash, startLineOffset: 40 };
  expect(dispatchContext({ ...input, purpose: "reviewer", packet: { files: [selection] } }).files[0]).toMatchObject({ startLine: 40, endLine: 41, fileHash: "c".repeat(64), contentHash: hash });
  expect(() => dispatchContext({ ...input, packet: { files: [{ ...selection, contentHash: "d".repeat(64) }] } })).toThrow(expect.objectContaining({ code: "STALE_BASE" }));
});
