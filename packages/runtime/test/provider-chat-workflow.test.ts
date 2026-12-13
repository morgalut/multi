/** Full production service -> gateway -> real HTTP adapter/credential transport with offline response bytes. */
import { describe, expect, it } from "vitest";
import type { Event, ModelInfo, Session } from "@agent-studio/contracts";
import { RuntimeService } from "../src/application/runtime-service.js";
import { ModelGateway } from "../src/models/gateway.js";
import { AdapterRegistry } from "../src/models/registry.js";
import { remoteAdapters } from "../src/models/adapters/remote.js";
import { CredentialVault } from "../src/models/credentials.js";
import { createHttpTransport } from "../src/models/transport.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { fixedClock, seqIds, tempDir } from "./helpers.js";
import { connectionFor, fixtureResponses, loadFixtures } from "./models/provider-harness.js";

describe.each(["openai_compatible","gemini","anthropic"] as const)("production message workflow: %s",kind=>{
  it.each([false,true])("streams an observed outcome with auth failure=%s and retains replayable evidence",async(fail)=>{
    const tmp=tempDir(),ids=seqIds(980),clock=fixedClock(),uow=SqliteUnitOfWork.open(tmp.db,{ids,clock}),vault=new CredentialVault();
    const fixtures=loadFixtures(kind),list=fixtures.find(f=>f.name==="list")!,stream=fixtures.find(f=>f.name===(fail?"stream-auth":"stream-text"))!;
    const responses=[...fixtureResponses(list),...fixtureResponses(stream)],requests:{url:string;headers:Headers}[]=[];
    const fetcher:typeof fetch=async(input,init)=>{
      requests.push({url:String(input),headers:new Headers(init?.headers)});
      const response=responses.shift();if(!response)throw Error("Unexpected provider request: fixture budget exhausted");
      return new Response(new Uint8Array(Buffer.concat(response.body)),{status:response.status,...(response.headers?{headers:response.headers}:{})});
    };
    const gateway=new ModelGateway({registry:new AdapterRegistry(remoteAdapters),vault,transport:connection=>createHttpTransport(connection,vault,{fetch:fetcher})});
    const service=new RuntimeService({uow,ids,clock,gateway}),connection=connectionFor(kind),secret="test-provider-workflow-private-sentinel";
    try{
      const {createdAt:_,...input}=connection;void _;
      await service.handle("models.connections.upsert",{connection:{...input,credentialRef:`agentStudio.credential.${connection.id}`}});
      await service.handle("models.credentials.provide",{connectionId:connection.id,secret});
      const models=await service.handle("models.probe",{connectionId:connection.id}) as ModelInfo[];expect(models.length).toBeGreaterThan(0);
      const session=await service.handle("session.create",{workspaceId:"provider-workflow",mode:"PLAN",policy:"MANUAL"}) as Session;
      await service.handle("session.setModel",{sessionId:session.id,model:{connectionId:connection.id,modelId:models[0]!.modelId},fallback:null});
      const {runId}=await service.handle("chat.send",{sessionId:session.id,text:"Authored offline integration message"}) as {runId:string};await service.settled(runId);
      const replay=await service.handle("events.replay",{sessionId:session.id,afterSeq:0,limit:1000}) as Event[];
      const run=replay.filter(e=>"runId"in e.payload&&e.payload.runId===runId),kinds=run.map(e=>e.payload.kind);
      expect(kinds[0]).toBe("chat.user_message");expect(kinds).toContain("model.run_bound");expect(kinds.at(-1)).toBe(fail?"model.stream_failed":"model.stream_finished");
      expect(run.find(e=>e.payload.kind==="model.run_bound")?.payload).toMatchObject({binding:{providerKind:kind},usedFallback:false});
      if(fail)expect(run.at(-1)?.payload).toMatchObject({code:"CREDENTIAL_MISSING"});
      else expect(run.filter(e=>e.payload.kind==="model.text_delta").length).toBeGreaterThan(0);
      expect(await service.handle("events.replay",{sessionId:session.id,afterSeq:0,limit:1000})).toEqual(replay);
      const header=kind==="gemini"?"x-goog-api-key":kind==="anthropic"?"x-api-key":"authorization";
      expect(requests).toHaveLength(2);expect(requests.every(r=>r.headers.get(header)===(kind==="openai_compatible"?`Bearer ${secret}`:secret))).toBe(true);
      expect(requests.every(r=>!r.url.includes(secret))).toBe(true);expect(JSON.stringify(replay)).not.toContain(secret);
      expect(await service.handle("models.connections.list",{})).toHaveLength(1);
    }finally{await service.dispose();uow.close();tmp.cleanup();}
  });
});
