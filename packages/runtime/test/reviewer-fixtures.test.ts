/** Executes only authored fixture modules against disposable state; product REVIEWER never imports these. */
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { describe,expect,it } from "vitest";
import * as jose from "jose";
import { protectedRoute as vulnerableRoute } from "../../../fixtures/reviews/r001-token-expiration/vulnerable.js";
import { protectedRoute as fixedRoute } from "../../../fixtures/reviews/r001-token-expiration/fixed.js";
import { increment as lostIncrement } from "../../../fixtures/reviews/r002-lost-update/vulnerable.js";
import { increment as atomicIncrement } from "../../../fixtures/reviews/r002-lost-update/fixed.js";
import { EmbeddingClient,type EmbeddingProvider,type EmbeddingRequest } from "../../../fixtures/reviews/r003-repeated-embedding/vulnerable.js";
import { ScopedEmbeddingCache } from "../../../fixtures/reviews/r003-repeated-embedding/fixed.js";
import * as duplicated from "../../../fixtures/reviews/r004-duplicate-validation/vulnerable.js";
import * as extracted from "../../../fixtures/reviews/r004-duplicate-validation/fixed.js";
import * as distinct from "../../../fixtures/reviews/r004-duplicate-validation/distinct-rules.js";
import { tempDir } from "./helpers.js";

// Use the pinned official JOSE dev dependency; no JWT implementation ships in the product reviewer.
const now=1800000000,key=new Uint8Array(64).fill(7),wrongKey=new Uint8Array(64).fill(9);
async function token(payload:Record<string,unknown>,algorithm="HS256",signingKey=key){return new jose.SignJWT(payload).setProtectedHeader({alg:algorithm}).sign(signingKey);}
const validClaims={sub:"fixture-user",iss:"fixture-issuer",aud:"fixture-audience",exp:now+60};
describe("authored reviewer correction reproducers",()=>{
 it("R001 reproduces expired access then verifies the real JWT library contract including boundaries",async()=>{
  const expired=await token({...validClaims,exp:now-1});
  expect(vulnerableRoute(jose,expired).status).toBe(200);
  expect((await fixedRoute(jose,expired,key,now)).status).toBe(401);
  expect((await fixedRoute(jose,await token(validClaims),key,now)).status).toBe(200);
  const missing={...validClaims} as Record<string,unknown>;delete missing["exp"];
  const cases=[await token(missing),await token({...validClaims,exp:"malformed"}),await token({...validClaims,exp:now}),await token({...validClaims,iss:"wrong"}),await token({...validClaims,aud:"wrong"}),await token(validClaims,"HS384"),await token(validClaims,"HS256",wrongKey)];
  for(const value of cases)expect((await fixedRoute(jose,value,key,now)).status).toBe(401);
  expect((await fixedRoute(jose,await token({...validClaims,exp:now+1}),key,now)).status).toBe(200);
 });
 it("R002 synchronizes real SQLite readers to reproduce loss, then proves atomic increments/constraints/rollback",async()=>{
  const tmp=tempDir(),a=new DatabaseSync(tmp.db),b=new DatabaseSync(tmp.db);
  try{
   a.exec("PRAGMA journal_mode=WAL; CREATE TABLE counters(id INTEGER PRIMARY KEY,balance INTEGER NOT NULL CHECK(balance>=0));INSERT INTO counters VALUES(1,0)");
   const barrier=()=>{let arrivals=0;let release!:()=>void;const ready=new Promise<void>(r=>{release=r;});return async()=>{if(++arrivals===2)release();await ready;};};
   let rendezvous=barrier();await Promise.all([lostIncrement(a,rendezvous,1),lostIncrement(b,rendezvous,1)]);
   expect(a.prepare("SELECT balance FROM counters WHERE id=1").get()?.["balance"]).toBe(1);
   a.exec("UPDATE counters SET balance=0");rendezvous=barrier();await Promise.all([atomicIncrement(a,rendezvous,1),atomicIncrement(b,rendezvous,1)]);
   expect(a.prepare("SELECT balance FROM counters WHERE id=1").get()?.["balance"]).toBe(2);
   await expect(atomicIncrement(a,async()=>{},-3)).rejects.toThrow();
   a.exec("BEGIN IMMEDIATE");a.prepare("UPDATE counters SET balance=balance+? WHERE id=1").run(5);
   expect(()=>b.prepare("UPDATE counters SET balance=balance+? WHERE id=1").run(1)).toThrow();
   a.exec("ROLLBACK");expect(a.prepare("SELECT balance FROM counters WHERE id=1").get()?.["balance"]).toBe(2);
  }finally{a.close();b.close();tmp.cleanup();}
 });
 it("R003 measures baseline/warm/concurrent invocation counts and exact fixture-vector preservation",async()=>{
  const request:EmbeddingRequest={text:"fixture",provider:"fixture",modelVersion:"v1",dimensions:2,taskType:"retrieval",preprocessingVersion:"p1",normalize:true,authScope:"scope",workspaceId:"one"};
  let baselineCalls=0,warmCalls=0,concurrentCalls=0;
  const vector=(r:EmbeddingRequest)=>Array.from({length:r.dimensions},(_,i)=>r.text.length+i);
  const baseline=new EmbeddingClient({embed:async r=>{baselineCalls++;return vector(r);}});
  const cached=new ScopedEmbeddingCache({embed:async r=>{warmCalls++;return vector(r);}},4);
  const signal=new AbortController().signal,baselineMs:number[]=[],warmMs:number[]=[];
  for(let i=0;i<8;i++){let start=performance.now();const expected=await baseline.vector(request,signal);baselineMs.push(performance.now()-start);start=performance.now();expect(await cached.vector(request,signal)).toEqual(expected);warmMs.push(performance.now()-start);}
  const concurrent=new ScopedEmbeddingCache({embed:async r=>{concurrentCalls++;await new Promise(resolve=>setTimeout(resolve,1));return vector(r);}},4);
  const values=await Promise.all(Array.from({length:4},()=>concurrent.vector(request,signal)));
  expect(values.every(value=>JSON.stringify(value)===JSON.stringify(vector(request)))).toBe(true);
  expect({baselineCalls,warmCalls,concurrentCalls}).toEqual({baselineCalls:8,warmCalls:1,concurrentCalls:1});
  const p95=(values:number[])=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]!;
  writeFileSync("/tmp/agentstudio-stage07-fixture-metrics.json",JSON.stringify({fixture:"R003 deterministic mock vectors; not production retrieval/model quality",samples:8,baselineCalls,warmCalls,concurrentConsumers:4,concurrentCalls,baselineP95Ms:p95(baselineMs),cacheSequenceP95Ms:p95(warmMs),includesFirstCacheMiss:true,rssBytes:process.memoryUsage().rss,exactVectorEquality:true,latencyGainClaimed:false},null,2)+"\n",{mode:0o600});
 });
 it("R003 keys all authority/model inputs, remains bounded and does not cache malformed or failed results",async()=>{
  const r:EmbeddingRequest={text:"fixture",provider:"fixture",modelVersion:"v1",dimensions:2,taskType:"retrieval",preprocessingVersion:"p1",normalize:true,authScope:"scope",workspaceId:"one"};
  let calls=0;const cache=new ScopedEmbeddingCache({embed:async request=>{calls++;return Array.from({length:request.dimensions},(_,i)=>i);}},3),signal=new AbortController().signal;
  await cache.vector(r,signal);await cache.vector(r,signal);expect(calls).toBe(1);
  for(const changed of [{...r,text:"other"},{...r,provider:"other"},{...r,modelVersion:"v2"},{...r,dimensions:3},{...r,taskType:"classification"},{...r,preprocessingVersion:"p2"},{...r,normalize:false},{...r,authScope:"other"},{...r,workspaceId:"two"}])await cache.vector(changed,signal);
  expect(calls).toBe(10);expect(cache.size()).toBeLessThanOrEqual(3);
  let tries=0;const failures=new ScopedEmbeddingCache({embed:async()=>{tries++;if(tries===1)throw Error("cancelled producer");if(tries===2)return[Number.NaN,1];return[0,1];}});
  await expect(failures.vector(r,signal)).rejects.toThrow();await expect(failures.vector(r,signal)).rejects.toThrow();expect(await failures.vector(r,signal)).toEqual([0,1]);expect(tries).toBe(3);
 });
 it("R003 follower cancellation leaves the other consumer and shared producer intact",async()=>{
  const r:EmbeddingRequest={text:"fixture",provider:"fixture",modelVersion:"v1",dimensions:2,taskType:"retrieval",preprocessingVersion:"p1",normalize:true,authScope:"scope",workspaceId:"one"};
  let finish!:(value:number[])=>void,producerSignal:AbortSignal|undefined,calls=0;
  const provider:EmbeddingProvider={embed:async(_r,signal)=>{calls++;producerSignal=signal;return new Promise<number[]>(resolve=>{finish=resolve;});}};
  const cache=new ScopedEmbeddingCache(provider),follower=new AbortController();
  const first=cache.vector(r,new AbortController().signal),second=cache.vector(r,follower.signal);const refused=expect(second).rejects.toThrow("cancelled");follower.abort();await refused;
  expect(producerSignal?.aborted).toBe(false);finish([1,2]);expect(await first).toEqual([1,2]);expect(calls).toBe(1);expect(cache.size()).toBe(1);
 });
 it("R004 characterizes equivalent same-owner validators and retains a distinct-contract no-change case",()=>{
  for(const value of [null,undefined,0,false,""," ","valid"," value ","é"]){expect(extracted.isPrimaryName(value)).toBe(duplicated.isPrimaryName(value));expect(extracted.isSecondaryName(value)).toBe(duplicated.isSecondaryName(value));}
  expect(distinct.isPassword("x")).toBe(true);expect(distinct.isUsername("x")).toBe(true);
 });
});
