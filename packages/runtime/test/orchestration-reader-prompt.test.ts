import {expect,it} from "vitest";
import {orchestrationMessages} from "../src/models/prompt.js";
it("gives read-only analysts an explicit empty-edit and null-verdict contract",()=>{
 const messages=orchestrationMessages("worker","ORCHESTRATOR",0,{task:{role:"reader"},files:[]});
 const text=messages.filter(message=>message.role==="system").map(message=>message.content).join("\n");
 expect(text).toContain('"edits":[]');expect(text).toContain('"verdict":null');expect(text).toContain("read-only analyst");expect(text).not.toContain('"beforeHash":sha256');
});
it("keeps writer proposals and judge verdict contracts distinct",()=>{
 expect(orchestrationMessages("worker","ORCHESTRATOR",0,{task:{role:"writer"}}).some(message=>message.content.includes('"beforeHash":sha256'))).toBe(true);
 expect(orchestrationMessages("judge","ORCHESTRATOR",0,{task:{role:"judge"}}).some(message=>message.content.includes('"accept"|"reject"'))).toBe(true);
});
