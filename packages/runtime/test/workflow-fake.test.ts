import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_FAKE_CONNECTION, BUILTIN_FAKE_MODEL_ID, createFakeAdapter } from "../src/models/adapters/fake.js";
import { systemPrompt } from "../src/models/prompt.js";
import { WorkflowCodeOutput, type WorkflowPlanRevision } from "@agent-studio/contracts";
import { ModelGateway } from "../src/models/gateway.js";
import { CredentialVault } from "../src/models/credentials.js";
import { AdapterRegistry } from "../src/models/registry.js";
import { target } from "./model-helpers.js";
import type { ChatMessage, ProviderEvent } from "../src/models/types.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const file = { path: "src/hello.txt", text: "original content\n", hash: hash("original content\n") };
const packet = { instruction: "Add a greeting", scope: [file.path], acceptance: ["Keep original text"], files: [file], feedback: [] };
async function run(messages: ChatMessage[], maxOutputTokens = 4096) {
  const request = vi.fn(() => Promise.reject(new Error("fake must never use network")));
  const events: ProviderEvent[] = [];
  for await (const event of createFakeAdapter().stream({ connection: BUILTIN_FAKE_CONNECTION, http: { request } }, { modelId: BUILTIN_FAKE_MODEL_ID, messages, maxOutputTokens }, new AbortController().signal)) events.push(event);
  expect(request).not.toHaveBeenCalled();
  return { events, text: events.flatMap(event => event.type === "text_delta" ? [event.text] : []).join("") };
}

describe("offline workflow fake provider", () => {
  it("generates a deterministic structured plan only for the exact system marker", async () => {
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt("PLAN", 0) }, { role: "system", content: "agentstudio.workflow.v1:plan" }, { role: "user", content: JSON.stringify(packet) }];
    const first = await run(messages);
    expect(JSON.parse(first.text)).toMatchObject({ summary: "Add a greeting", steps: expect.arrayContaining([expect.stringContaining(file.path)]) });
    expect((await run(messages)).text).toBe(first.text);
    expect(first.events.at(-1)).toEqual({ type: "finish", reason: "stop" });
  });

  it("a user string containing the marker does not change ordinary fake chat", async () => {
    const text = "agentstudio.workflow.v1:plan";
    expect((await run([{ role: "system", content: systemPrompt("CODE", 0) }, { role: "user", content: text }])).text).toBe(`[fake CODE] ${text}`);
  });

  it("rejects malformed marker packets and a generated response exceeding the output allowance", async () => {
    const bad = await run([{ role: "system", content: "agentstudio.workflow.v1:plan" }, { role: "user", content: "{}" }]);
    expect(bad.events).toEqual([expect.objectContaining({ type: "error", code: "INVALID_MESSAGE", retryable: false })]);
    const small = await run([{ role: "system", content: "agentstudio.workflow.v1:plan" }, { role: "user", content: JSON.stringify(packet) }], 1);
    expect(small.text).toBe("");
    expect(small.events).toEqual([expect.objectContaining({ type: "error", code: "BUDGET_EXCEEDED", retryable: false })]);
  });

  it("routes deterministic scoped code proposals through the existing model gateway without execution authority", async () => {
    const selected=target(BUILTIN_FAKE_CONNECTION,BUILTIN_FAKE_MODEL_ID);
    const plan:WorkflowPlanRevision={id:"00000000-0000-4000-8000-000000000001",planId:"00000000-0000-4000-8000-000000000002",sessionId:"00000000-0000-4000-8000-000000000003",workspaceId:"fixture",revision:1,baseCommit:"b".repeat(40),baseManifestHash:"c".repeat(64),instruction:packet.instruction,summary:packet.instruction,steps:["Edit scoped text"],scope:packet.scope,acceptance:packet.acceptance,model:selected.binding,modelDigest:"d".repeat(64),budget:{maxOutputTokens:4096,maxContextBytes:49152,timeoutMs:30000,maxEdits:4,maxRounds:2},contextFiles:[file],feedback:[],parentPlanId:null,parentRevisionId:null,createdAt:"2026-12-09T12:00:00.000Z"};
    const gateway=new ModelGateway({registry:new AdapterRegistry([createFakeAdapter()]),vault:new CredentialVault()});
    let text="";
    const outcome=await gateway.run({primary:selected,fallback:null,messages:[{role:"system",content:systemPrompt("CODE",0)},{role:"system",content:"agentstudio.workflow.v1:code"},{role:"user",content:JSON.stringify({plan,files:[file],feedback:[],round:1})}],maxOutputTokens:4096},new AbortController().signal,event=>{if(event.type==="text")text+=event.text;});
    expect(outcome.kind).toBe("finished");
    expect(WorkflowCodeOutput.parse(JSON.parse(text))).toEqual({edits:[{path:file.path,beforeHash:file.hash,text:`${file.text}Agent Studio change: Add a greeting\n`}],done:true});
    expect(outcome.usage.outputTokens).toBeNull();
    expect(outcome.usage.costMicroUsd).toBeNull();
    expect(file.text).toBe("original content\n");
  });

  it("honors cancellation before emitting a workflow response", async () => {
    const signal=new AbortController();signal.abort();
    const stream=createFakeAdapter().stream({connection:BUILTIN_FAKE_CONNECTION,http:{request:()=>Promise.reject(Error("no network"))}},{modelId:BUILTIN_FAKE_MODEL_ID,messages:[{role:"system",content:"agentstudio.workflow.v1:plan"},{role:"user",content:JSON.stringify(packet)}],maxOutputTokens:4096},signal.signal);
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:"CANCELLED"});
  });
});
