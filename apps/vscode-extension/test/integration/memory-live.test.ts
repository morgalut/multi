/** Actual worker/HTTP fault injection; no fake adapter, API charges or user source mutation. */
import {createServer,type ServerResponse} from "node:http";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {launchWorker} from "../../src/worker-launcher.js";
import type {RpcRequestError} from "../../src/rpc-client.js";
const workerPath=fileURLToPath(new URL("../../dist/worker.js",import.meta.url));
const rss=(pid:number|undefined)=>{try{return Number(readFileSync(`/proc/${pid}/status`,"utf8").match(/^VmRSS:\s+(\d+)/m)?.[1]??0);}catch{return null;}};
async function waitFor(check:()=>boolean|Promise<boolean>){const end=Date.now()+5000;while(!await check()){if(Date.now()>end)throw Error("live worker did not settle");await new Promise(r=>setTimeout(r,20));}}
async function fixture(){const directory=mkdtempSync(join(tmpdir(),"agentstudio-memory-live-")),connection=await launchWorker({execPath:"/usr/share/code/code",workerPath,dbPath:join(directory,"runtime.sqlite"),peer:{name:"live-memory",build:"1"}});return {connection,cleanup:async()=>{await connection.stop(1000);rmSync(directory,{recursive:true,force:true});}};}
it("bounds actual RPC bursts and reserves cancellation capacity",async()=>{
 const f=await fixture(),rpc=f.connection.rpc;try{
 const session=await rpc.request("session.create",{workspaceId:"live-memory",mode:"PLAN",policy:"MANUAL"}),before=rss(f.connection.pid);
 const requests=Array.from({length:256},()=>rpc.request("session.list",{workspaceId:"live-memory"})),peak=(Reflect.get(rpc,"pending") as Map<unknown,unknown>).size;
 const cancellation=rpc.request("chat.cancel",{sessionId:session.id,runId:randomUUID()}),results=await Promise.allSettled(requests);expect(await cancellation).toEqual({cancelled:false});
 const rejected=results.filter(r=>r.status==="rejected");writeFileSync("/tmp/agentstudio-live-rpc-memory.json",JSON.stringify({peakPending:peak,accepted:results.length-rejected.length,rejected:rejected.length,rssBeforeKiB:before,rssAfterKiB:rss(f.connection.pid),cancellationAdmitted:true})+"\n");
 expect(peak).toBeLessThanOrEqual(64);expect(rejected.length).toBeGreaterThan(0);expect(rejected.every(r=>(r.reason as RpcRequestError).code==="BUDGET_EXCEEDED")).toBe(true);expect(rpc.closed).toBe(false);expect(await rpc.request("session.get",{sessionId:session.id})).toMatchObject({status:"active"});
 }finally{await f.cleanup();}
});
it("bounds concurrent chats using an actual stalled HTTP peer and frees slots on cancellation",async()=>{
 const responses=new Set<ServerResponse>();let dispatches=0;const server=createServer((req,res)=>{if(req.method==="GET"&&req.url==="/v1/models"){res.writeHead(200,{"content-type":"application/json"});res.end(JSON.stringify({data:[{id:"live-held-stream"}]}));return;}if(req.method!=="POST"){res.writeHead(404);res.end();return;}dispatches++;responses.add(res);res.writeHead(200,{"content-type":"text/event-stream"});res.write(": deliberate live stalled-peer test\n\n");res.on("close",()=>responses.delete(res));req.resume();});
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));const address=server.address();if(!address||typeof address==="string")throw Error("missing endpoint");const f=await fixture(),rpc=f.connection.rpc,accepted:Array<{sessionId:string;runId:string}>=[];
 try{const id=randomUUID();await rpc.request("models.connections.upsert",{connection:{id,kind:"openai_compatible",label:"Live stalled-peer fault injection",baseUrl:`http://127.0.0.1:${address.port}/v1`,allowedHosts:["127.0.0.1"],billing:"local",dataPolicy:"local_only",credentialRef:null,pricing:null}});await rpc.request("models.probe",{connectionId:id});
 const sessions=[];for(let i=0;i<6;i++){const s=await rpc.request("session.create",{workspaceId:"live-stalled",mode:"CODE",policy:"MANUAL"});await rpc.request("session.setModel",{sessionId:s.id,model:{connectionId:id,modelId:"live-held-stream"},fallback:null});sessions.push(s);}
 let refused=0;for(const s of sessions){try{const r=await rpc.request("chat.send",{sessionId:s.id,text:"Live stalled-peer memory test; no tools."});accepted.push({sessionId:s.id,runId:r.runId});}catch(e){expect((e as RpcRequestError).code).toBe("BUDGET_EXCEEDED");refused++;expect(await rpc.request("session.get",{sessionId:s.id})).toMatchObject({status:"active"});}}
 await waitFor(()=>dispatches===accepted.length);writeFileSync("/tmp/agentstudio-live-chat-memory.json",JSON.stringify({accepted:accepted.length,refused,actualHttpDispatches:dispatches,rssKiB:rss(f.connection.pid)})+"\n");expect(accepted).toHaveLength(4);expect(refused).toBe(2);expect(dispatches).toBe(4);
 for(const run of accepted)expect(await rpc.request("chat.cancel",run)).toEqual({cancelled:true});await waitFor(async()=>{const states=await Promise.all(accepted.map(r=>rpc.request("session.get",{sessionId:r.sessionId})));return states.every(s=>s.status==="active");});
 const next=await rpc.request("chat.send",{sessionId:sessions[4]!.id,text:"Verify a freed slot."});accepted.push({sessionId:sessions[4]!.id,runId:next.runId});expect(await rpc.request("chat.cancel",accepted.at(-1)!)).toEqual({cancelled:true});
 }finally{for(const run of accepted)await rpc.request("chat.cancel",run).catch(()=>{});for(const response of responses)response.end();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await f.cleanup();}
});
it("terminates the real worker when its peer stops draining replies",async()=>{
 const f=await fixture(),rpc=f.connection.rpc,input=Reflect.get(Reflect.get(rpc,"transport"),"input") as {pause():void;resume():void};let reads:Promise<unknown>[]=[];
 try{const s=await rpc.request("session.create",{workspaceId:"live-backpressure",mode:"PLAN",policy:"MANUAL"});for(let i=0;i<240;i++)await rpc.request("session.setMode",{sessionId:s.id,mode:i%2?"PLAN":"CODE",expectedPolicyVersion:i});
 input.pause();reads=Array.from({length:40},()=>rpc.request("events.replay",{sessionId:s.id,afterSeq:0,limit:256}));void Promise.allSettled(reads);const result=await Promise.race([f.connection.exited,new Promise<null>(resolve=>setTimeout(()=>resolve(null),2000))]);writeFileSync("/tmp/agentstudio-live-pipe-memory.json",JSON.stringify({workerExit:result,queuedReads:reads.length,rssKiB:rss(f.connection.pid)})+"\n");expect(result?.code).toBe(76);
 }finally{input.resume();await Promise.allSettled(reads);await f.cleanup();}
});
