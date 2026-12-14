import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { compareStableVersions, installedVersion, installOnlyNewer } from "./install.mjs";

const candidate={extensionId:"agent-studio-dev.agent-studio-vscode",version:"0.1.1"};
const listing=version=>version===null?"other.extension@99.0.0\n":`${candidate.extensionId}@${version}\n`;
function ports(versions){let reads=0;const calls=[];return {calls,list(){calls.push("list");return listing(versions[Math.min(reads++,versions.length-1)]);},validate(){calls.push("validate");},authorize(){calls.push("authorize");return true;},install(){calls.push("install");},verify(){calls.push("verify");}};}
test("stable version comparison is numeric across patch, minor and major",async()=>{
  for(const [a,b,result] of [["0.1.1","0.1.0",1],["0.1.1","0.1.1",0],["0.1.0","0.1.1",-1],["1.10.0","1.9.9",1],["2.0.0","1.99.99",1]])assert.equal(compareStableVersions(a,b),result);
});
test("unsupported or malformed versions fail closed",async()=>{
  for(const value of ["","1.2","01.2.3","v1.2.3","1.2.3-beta","1.2.3+build","1.2.3\n",null])assert.throws(()=>compareStableVersions(value,"0.1.1"));
});
test("installed extension lookup is exact, bounded and rejects ambiguous versions",async()=>{
  assert.equal(installedVersion("other.extension@4.0.0\n",candidate.extensionId),null);
  assert.equal(installedVersion(listing("0.1.0"),candidate.extensionId),"0.1.0");
  assert.throws(()=>installedVersion(listing("0.1.0")+listing("0.1.1"),candidate.extensionId));
  assert.throws(()=>installedVersion("x".repeat(131073),candidate.extensionId));
});
test("first installation and a newer candidate validate, recheck, install once and verify",async()=>{
  for(const current of [null,"0.1.0"]){const p=ports([current,current,"0.1.1"]);assert.equal((await installOnlyNewer(candidate,p)).action,"installed");assert.deepEqual(p.calls,["list","validate","authorize","list","install","list","verify"]);}
});
test("equal or newer installed versions perform no installation or downgrade",async()=>{
  for(const version of ["0.1.1","0.2.0"]){const p=ports([version]);assert.equal((await installOnlyNewer(candidate,p)).action,"skipped");assert.deepEqual(p.calls,["list"]);}
});
test("a concurrent install is rechecked before any mutation",async()=>{
  const p=ports(["0.1.0","0.2.0"]);assert.equal((await installOnlyNewer(candidate,p)).action,"skipped");assert.deepEqual(p.calls,["list","validate","authorize","list"]);
  const changed=ports([null,"0.1.0"]);await assert.rejects(()=>installOnlyNewer(candidate,changed),/changed/);assert.equal(changed.calls.includes("install"),false);
});
test("invalid archives and failed installs never retry or claim success",async()=>{
  const invalid=ports([null]);invalid.validate=()=>{throw Error("invalid archive");};await assert.rejects(()=>installOnlyNewer(candidate,invalid),/invalid archive/);assert.equal(invalid.calls.includes("install"),false);
  const failed=ports([null,null]);failed.install=()=>{failed.calls.push("install");throw Error("installation failed");};await assert.rejects(()=>installOnlyNewer(candidate,failed),/installation failed/);assert.equal(failed.calls.filter(c=>c==="install").length,1);assert.equal(failed.calls.includes("verify"),false);
});
test("wrong post-install version or changed product bytes cannot pass verification",async()=>{
  const wrong=ports([null,null,"0.1.0"]);await assert.rejects(()=>installOnlyNewer(candidate,wrong),/unconfirmed/);
  const corrupt=ports([null,null,"0.1.1"]);corrupt.verify=()=>{throw Error("bytes differ");};await assert.rejects(()=>installOnlyNewer(candidate,corrupt),/bytes differ/);
});
test("extension handshake build matches its release version",async()=>{
  const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));const studio=readFileSync(new URL("../src/studio.ts",import.meta.url),"utf8");assert.equal(studio.match(/export const EXTENSION_BUILD = "([^"]+)"/)?.[1],pkg.version);
});

test("runtime handshake build matches the extension release",async()=>{
 const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
 const source=readFileSync(new URL("../../../packages/runtime/src/worker/main.ts",import.meta.url),"utf8");
 assert.equal(source.match(/export const RUNTIME_BUILD = "([^"]+)"/)?.[1],pkg.version);
});

test("installation requires explicit consent and rechecks versions after waiting",async()=>{
 const denied=ports([null]);denied.authorize=()=>false;await assert.rejects(()=>installOnlyNewer(candidate,denied),/not approved/);assert.equal(denied.calls.includes("install"),false);
 let answer;const pending=ports([null,"0.2.0"]);pending.authorize=()=>new Promise(resolve=>{answer=resolve;});const operation=installOnlyNewer(candidate,pending);assert.equal(pending.calls.includes("install"),false);answer(true);assert.equal((await operation).action,"skipped");assert.equal(pending.calls.includes("install"),false);
});
