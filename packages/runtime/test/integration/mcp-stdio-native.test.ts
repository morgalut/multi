/** Real broker + exact file mount + SDK STDIO discovery + approved tool dispatch. */
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { McpRuntimeMethods, type EventPayload, type NativeSafetyConfig, type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { McpHost } from "../../src/mcp/host.js";
import { FakeModel } from "../../src/adapters/fake-model.js";
import { randomIds, systemClock } from "../../src/adapters/system.js";
import { SqliteUnitOfWork } from "../../src/persistence/sqlite.js";
import { SafetyService } from "../../src/workflow/safety-service.js";
const root=fileURLToPath(new URL("../../../../",import.meta.url));
const hash=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
describe.skipIf(process.env["AGENTSTUDIO_NATIVE_MCP"]!=="1")("native sandboxed MCP STDIO",()=>{
  it("does not launch before approval, calls through broker authorization and denies receipt replay",async()=>{
    const tmp=mkdtempSync(join(tmpdir(),"agentstudio-stdio-test-"));
    const workspace=join(tmp,"workspace"),scratch=join(tmp,"scratch"),tools=join(tmp,"tools");
    for(const dir of [workspace,scratch,tools])mkdirSync(dir,{mode:0o700});
    writeFileSync(join(workspace,"fixture.txt"),"unchanged\n");
    for(const args of [["init","-q"],["add","fixture.txt"],["-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","fixture"]])execFileSync("/usr/bin/git",["-C",workspace,...args],{env:{},stdio:"ignore"});
    const copy=(source:string,name:string)=>{const dest=join(tools,name);copyFileSync(join(root,source),dest);chmodSync(dest,0o700);return dest;};
    const corePath=copy("target/debug/agentstudio-core","core"),shimPath=copy("target/debug/agentstudio-exec-shim","shim");
    const fixturePath=copy("target/debug/examples/mcp_fixture","mcp_fixture");
    const config:NativeSafetyConfig={workspaceRoot:workspace,scratchParent:scratch,corePath,shimPath,coreDigest:hash(readFileSync(corePath)),shimDigest:hash(readFileSync(shimPath)),workspaceTrusted:true};
    const uow=SqliteUnitOfWork.open(join(tmp,"db.sqlite"),{clock:systemClock,ids:randomIds});
    const service=new RuntimeService({allowTestModels:true,uow,clock:systemClock,ids:randomIds,model:new FakeModel()});
    const safety=new SafetyService(service,config);const events:EventPayload[]=[];let decisionError:unknown;
    const host=new McpHost({uow,clock:systemClock,ids:randomIds,safety,getSession:id=>service.getSession(id),emit:(sid,event)=>{
      events.push(event);service.recordEvent(sid,event);
      if(event.kind==="mcp.tool_call_pending")void host.handle("mcp.toolcall.decide",{request:event.request,shownDigest:event.requestDigest,decision:"approve"}).catch(e=>{decisionError=e;});
    }});
    try {
      const pin=await service.handle("session.create",{workspaceId:"stdio-test",mode:"CODE",policy:"MANUAL"}) as Session;
      const serverId=randomUUID();
      await host.handle("mcp.servers.upsert",{server:{id:serverId,name:"stdio",label:"STDIO fixture",source:"user",enabled:true,transport:{kind:"stdio",argv:["/tools/server"],env:{},secretEnv:{},mounts:[{hostPath:fixturePath,sandboxPath:"/tools/server"}],workspaceAccess:"snapshot_read_only"}}});
      const result=McpRuntimeMethods["mcp.connect"].result.parse(await host.handle("mcp.connect",{serverId,sessionId:pin.id}));
      expect(result.status.state).toBe("launch_approval_required");expect(result.launch).not.toBeNull();
      expect(await host.handle("mcp.tools.list",{serverId})).toEqual([]);
      const launch=result.launch!;
      expect(await host.handle("mcp.launch.decide",{...launch,shownDigest:launch.requestDigest,requestDigest:undefined,decision:"approve"}).catch(()=>null)).toBeNull(); // extra field is rejected
      expect(await host.handle("mcp.launch.decide",{request:launch.request,shownDigest:launch.requestDigest,decision:"approve"})).toMatchObject({state:"connected"});
      await expect(host.handle("mcp.launch.decide",{request:launch.request,shownDigest:launch.requestDigest,decision:"approve"})).rejects.toMatchObject({code:"STALE_BASE"});
      const tools=host.definitions(pin);expect(tools).toHaveLength(1);
      const resultCall=await host.call(pin,randomUUID(),"call-1",tools[0]!.name,'{"text":"approved through native relay"}',new AbortController().signal);
      expect(decisionError).toBeUndefined();expect(resultCall).toMatchObject({outcome:"ok",content:"approved through native relay"});
      await host.handle("mcp.disconnect",{serverId});
      expect(readFileSync(join(workspace,"fixture.txt"),"utf8")).toBe("unchanged\n");
      const journal=readFileSync(join(scratch,`agent-studio-evidence-${hash("stdio-test")}.bin`));
      for(const event of ["mcp.launch.dispatched","mcp.launch.finished","mcp.dispatch","mcp.outcome"])expect(journal.includes(Buffer.from(event))).toBe(true);
      expect(journal.includes(Buffer.from("approved through native relay"))).toBe(false);
    } finally {await host.close();await service.dispose();safety.dispose();uow.close();rmSync(tmp,{recursive:true,force:true});}
  },30000);
});
