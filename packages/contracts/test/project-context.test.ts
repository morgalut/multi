import { describe, expect, it } from "vitest";
import { PROJECT_CONTEXT_PROTOCOL_VERSION, ProjectContextRuntimeMethods } from "../src/project-context.js";
const id="00000000-0000-4000-8000-000000000001", hash="a".repeat(64);
const input={sessionId:id,snapshotId:id,snapshotDigest:hash,expectedPackDigest:hash,text:"Explain this project",query:"project",required:[],requiredPaths:["README.md"],budget:{maxContextTokens:16384,reservedOutputTokens:4096,reservedSystemTokens:2048,maxBytes:8192,maxItems:8}};
describe("v13 project context chat",()=>{
 it("versions the new request without widening legacy chat.send",()=>{expect(PROJECT_CONTEXT_PROTOCOL_VERSION).toBe(13);expect(ProjectContextRuntimeMethods["context.chat"].params.safeParse(input).success).toBe(true);});
 it.each([{...input,workspaceRoot:"/other"},{...input,expectedPackDigest:"bad"},{...input,budget:{...input.budget,reservedOutputTokens:0}},{...input,text:"x".repeat(16385)}])("rejects invalid or authority-bearing context requests",value=>{expect(ProjectContextRuntimeMethods["context.chat"].params.safeParse(value).success).toBe(false);});
});
