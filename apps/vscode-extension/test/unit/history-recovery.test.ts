import {beforeEach,describe,expect,it,vi} from "vitest";
import type * as vscode from "vscode";
import {Request,type Event,type Session} from "@agent-studio/contracts";
import {AgentStudio,StructuredLog} from "../../src/studio.js";
import {launchWorker,type WorkerConnection} from "../../src/worker-launcher.js";
import {RpcClient} from "../../src/rpc-client.js";
import {FakeTransport,waitFor} from "./helpers.js";
const state=vi.hoisted(()=>({controllers:[] as unknown[]}));
vi.mock("../../src/storage.js",()=>({ensureSessionDir:()=>{},sessionDbPath:()=>"/tmp/history-unit.db",workspaceKey:()=>"fixture"}));
vi.mock("../../src/worker-launcher.js",()=>({launchWorker:vi.fn(),describeWorkerExit:()=>"worker stopped"}));
vi.mock("../../src/session-controller.js",async original=>{
  const actual=await original<typeof import("../../src/session-controller.js")>();
  return {...actual,SessionController:class extends actual.SessionController{constructor(...args:ConstructorParameters<typeof actual.SessionController>){super(args[0],args[1],{...args[2],replayBudget:{maxPages:2,batchPages:1,maxBytes:4096,timeoutMs:1000}});state.controllers.push(this);}}};
});
const id="00000000-0000-4000-8000-000000000001",createdAt="2026-12-10T00:00:00Z";
function fixture(){
  const session:Session={id,workspaceId:"fixture",mode:"PLAN",policy:"MANUAL",policyVersion:0,status:"active",createdAt};
  const events:Event[]=[];let growing=true,reads=0,hold=false,pending:(()=>void)|undefined;
  const transport=new FakeTransport(),rpc=new RpcClient(transport);
  const append=()=>events.push({id:`00000000-0000-4000-8000-${(events.length+10).toString(16).padStart(12,"0")}`,sessionId:id,seq:events.length+1,traceId:id,timestamp:createdAt,payload:{kind:"chat.user_message",runId:id,text:"saved"}});
  transport.onSend=raw=>{const request=Request.parse(raw);if(request.method==="session.list"){transport.deliver({type:"response",id:request.id,result:[session]});return;}if(request.method!=="events.replay")throw Error(`Unexpected ${request.method}`);if(++reads>15)throw Error("fixture fail-safe");const answer=()=>{if(growing)append();transport.deliver({type:"response",id:request.id,result:events.filter(event=>event.seq>(request.params as {afterSeq:number}).afterSeq).slice(0,1)});};if(hold)pending=answer;else answer();};
  const stop=vi.fn(async()=>{rpc.close();return {code:0,signal:null};});
  const conn={rpc,pid:12345,ack:{version:1,peer:{name:"fixture",build:"fixture"}},exited:new Promise(()=>{}),stop} as unknown as WorkerConnection;
  vi.mocked(launchWorker).mockResolvedValue(conn);
  const context={globalStorageUri:{fsPath:"/tmp/fixture",scheme:"test"},extensionUri:{fsPath:"/fixture",scheme:"test"},secrets:{keys:async()=>[],onDidChange:()=>({dispose:()=>{}}),get:async()=>undefined,store:async()=>{},delete:async()=>{}}} as unknown as vscode.ExtensionContext;
  const studio=new AgentStudio(context,new StructuredLog({appendLine:()=>{}}));
  return{studio,rpc,stop,events,append,transport,setGrowing:(value:boolean)=>{growing=value;},holdNext:()=>{hold=true;},release:()=>{hold=false;pending?.();}};
}
beforeEach(()=>{state.controllers.length=0;vi.mocked(launchWorker).mockReset();});
describe("explicit retained-history recovery",()=>{
  it("pins PLAN picker scope without native configuration and revokes it when the worker stops",async()=>{
    const f=fixture();f.setGrowing(false);await f.studio.start();const scope=f.studio.selectionContext();expect(scope.session.mode).toBe("PLAN");scope.assertCurrent();
    await f.studio.stop("scope changed");expect(()=>scope.assertCurrent()).toThrow(/changed/);
  });
  it("offers the same explicit recovery when a live-gap replay reaches its budget",async()=>{
    const f=fixture();f.setGrowing(false);await f.studio.start();expect(f.studio.runtimeStatus.status).toBe("ready");f.append();f.append();f.append();
    f.transport.deliver({type:"notification",method:"event.appended",params:{event:f.events[2]}});
    await waitFor(()=>(state.controllers[0] as {historyReplayCanResume:boolean}).historyReplayCanResume);expect(f.studio.runtimeStatus.status).toBe("failed");expect(f.studio.canResumeHistory).toBe(true);expect(f.stop).not.toHaveBeenCalled();
    await f.studio.resumeHistory();expect(f.studio.runtimeStatus.status).toBe("ready");expect(f.studio.events.map(event=>event.seq)).toEqual([1,2,3]);expect(state.controllers).toHaveLength(1);await f.studio.stop("test cleanup");
  });
  it("preserves a budget-limited healthy worker and explicitly resumes its same controller",async()=>{
    const f=fixture();await f.studio.start();expect(f.studio.workerPid).toBe(12345);expect(f.stop).not.toHaveBeenCalled();expect(f.studio.runtimeStatus.status).toBe("failed");expect(f.studio.session).toBeNull();
    await expect(f.studio.send("blocked")).rejects.toThrow();expect(f.events).toHaveLength(2);
    await f.studio.start();expect(f.events).toHaveLength(2);expect(launchWorker).toHaveBeenCalledOnce();
    f.setGrowing(false);f.append();await f.studio.resumeHistory();expect(f.studio.runtimeStatus.status).toBe("ready");expect(f.studio.session?.id).toBe(id);expect(f.studio.events.map(event=>event.seq)).toEqual([1,2,3]);expect(state.controllers).toHaveLength(1);expect(launchWorker).toHaveBeenCalledOnce();expect(f.stop).not.toHaveBeenCalled();
    expect(f.transport.sent.map(raw=>Request.parse(raw).method).every(method=>["session.list","events.replay"].includes(method))).toBe(true);await f.studio.stop("test cleanup");
  });
  it("retains the advanced cursor after another budget cap without automatic retry",async()=>{
    const f=fixture();await f.studio.start();await f.studio.resumeHistory();expect(f.studio.runtimeStatus.status).toBe("failed");expect(f.events).toHaveLength(4);expect(f.studio.events.at(-1)?.seq).toBe(4);expect(f.stop).not.toHaveBeenCalled();
    f.setGrowing(false);await f.studio.resumeHistory();expect(f.studio.runtimeStatus.status).toBe("ready");expect(state.controllers).toHaveLength(1);await f.studio.stop("test cleanup");
  });
  it("cannot publish ready after its connection/generation was stopped during resume",async()=>{
    const f=fixture();await f.studio.start();f.holdNext();const resumed=f.studio.resumeHistory();const outcome=resumed.catch(()=>{});await Promise.resolve();await f.studio.stop("scope changed");f.release();await outcome;expect(f.studio.runtimeStatus.status).toBe("stopped");expect(f.studio.workerPid).toBeUndefined();expect(f.studio.session).toBeNull();expect(launchWorker).toHaveBeenCalledOnce();
  });
  it("refuses recovery on a closed connection without launching another worker",async()=>{
    const f=fixture();await f.studio.start();f.rpc.close();await expect(f.studio.resumeHistory()).rejects.toThrow();expect(f.studio.runtimeStatus.status).not.toBe("ready");expect(launchWorker).toHaveBeenCalledOnce();await f.studio.stop("test cleanup");
  });
});
