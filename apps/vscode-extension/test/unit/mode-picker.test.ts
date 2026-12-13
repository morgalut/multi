import {afterEach,describe,expect,it,vi} from "vitest";
import type {Session} from "@agent-studio/contracts";
import type {AgentStudio} from "../../src/studio.js";
import {selectMode} from "../../src/extension.js";
import {window} from "./stubs/vscode.js";
const original:Session={id:"00000000-0000-4000-8000-000000000001",workspaceId:"ws",mode:"CODE",policy:"MANUAL",policyVersion:0,status:"active",createdAt:"2026-12-10T00:00:00Z"};
function fixture(){
  let stale=false;
  const warn=vi.fn(),setMode=vi.fn(async()=>original),setPolicy=vi.fn(async()=>original),togglePolicy=vi.fn(async()=>original);
  const studio={session:original,selectionContext:()=>({session:{...original},assertCurrent:()=>{if(stale)throw Error("Session scope changed; inspect outcome and reopen control");}}),setMode,setPolicy,togglePolicy,log:{redact:(text:string)=>text,log:warn}} as unknown as AgentStudio;
  return{studio,warn,setMode,setPolicy,togglePolicy,invalidate:()=>{stale=true;}};
}
afterEach(()=>vi.restoreAllMocks());
describe("actual mode picker session scope",()=>{
  it.each([{label:"PLAN",mode:"PLAN"},{label:"policy",toggle:true}])("does not apply a stale $label picker to another session",async pick=>{
    const f=fixture();vi.spyOn(window,"showQuickPick").mockImplementation(async()=>{f.invalidate();return pick;});
    expect(await selectMode(f.studio)).toBeUndefined();expect(f.setMode).not.toHaveBeenCalled();expect(f.setPolicy).not.toHaveBeenCalled();expect(f.togglePolicy).not.toHaveBeenCalled();expect(f.warn).toHaveBeenCalledWith("warn",expect.stringContaining("scope changed"));
  });
  it("does not report a late old-session decision as applied",async()=>{
    const f=fixture();vi.spyOn(window,"showQuickPick").mockResolvedValue({label:"PLAN",mode:"PLAN"});f.setMode.mockImplementation(async()=>{f.invalidate();return {...original,mode:"PLAN"};});
    expect(await selectMode(f.studio)).toBeUndefined();expect(f.setMode).toHaveBeenCalledOnce();expect(f.warn).toHaveBeenCalledWith("warn",expect.stringContaining("inspect outcome"));
  });
  it("applies the displayed policy target and permits a normal PLAN selection",async()=>{
    const f=fixture();vi.spyOn(window,"showQuickPick").mockResolvedValueOnce({label:"policy",toggle:true}).mockResolvedValueOnce({label:"PLAN",mode:"PLAN"});
    await selectMode(f.studio);expect(f.setPolicy).toHaveBeenCalledWith("AUTO");await selectMode(f.studio);expect(f.setMode).toHaveBeenCalledWith("PLAN");expect(f.warn).not.toHaveBeenCalled();
  });
});
