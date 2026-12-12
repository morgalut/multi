import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCiPlan, ciEnvironment, sourceFingerprint } from "./ci-plan.mjs";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { runCi, execute } from "./ci.mjs";
function temporary(run) {
  const root=mkdtempSync(join(tmpdir(),"agent-studio-ci-test-"));
  return Promise.resolve().then(()=>run(root)).finally(()=>rmSync(root,{recursive:true,force:true}));
}
const success = {status:0,signal:null,spawnFailed:false,timedOut:false,terminated:false};
function versions(step,log) { writeFileSync(log,step.id==="pnpm-version" ? "12.26.0\n" : step.id==="rustc-version" ? "rustc 1.100.1 (fixture)\n" : "cargo 1.100.1 (fixture)\n"); }

test("unsupported Linux architectures and other OS fail before any command", async()=>{
  for (const host of [{platform:"darwin",arch:"x64"},{platform:"win32",arch:"x64"},{platform:"linux",arch:"arm64"}]) {
    let executed=false;
    await assert.rejects(()=>runCi({phase:"checks",host,root:"/unused",output:"/unused",run:async()=>{executed=true;return success;}}),/Linux x64/);
    assert.equal(executed,false);
  }
});
test("developer CI strips provider credentials, live toggles and execution overrides",()=>{
  const result=ciEnvironment({PATH:"/bin",HOME:"/fixture",OPENAI_API_KEY:"not-a-real-key",ANTHROPIC_API_KEY:"not-a-real-key",NODE_OPTIONS:"untrusted",AGENTSTUDIO_LIVE_MODEL_TESTS:"1",VSCODE_EXECUTABLE:"download"});
  for (const key of ["OPENAI_API_KEY","ANTHROPIC_API_KEY","NODE_OPTIONS","AGENTSTUDIO_LIVE_MODEL_TESTS","VSCODE_EXECUTABLE"]) assert.equal(Object.hasOwn(result,key),false);
  assert.equal(result.PATH,"/bin"); assert.equal(result.CARGO_BUILD_JOBS,"1"); assert.equal(result.npm_config_offline,"true");
  assert.throws(()=>buildCiPlan("arbitrary-command","/root","/node"),/unknown/);
});
test("first command failure persists evidence and never launches later work",async()=>temporary(async root=>{
  const calls=[];
  const evidence=await runCi({phase:"checks",root,output:root,sourceEnv:{},run:async step=>{calls.push(step.id);return {...success,status:19};}});
  assert.equal(evidence.status,"failed"); assert.deepEqual(calls,["pnpm-version"]);
  assert.equal(JSON.parse(readFileSync(join(root,"evidence.json"),"utf8")).steps[0].status,19);
}));
test("wrong pinned toolchain stops before builds even when executable exits zero",async()=>temporary(async root=>{
  const calls=[];
  const evidence=await runCi({phase:"checks",root,output:root,sourceEnv:{},run:async(step,log)=>{calls.push(step.id);writeFileSync(log,"99.0.0\n");return success;}});
  assert.equal(evidence.status,"failed"); assert.deepEqual(calls,["pnpm-version"]);
  assert.match(evidence.failure,/pinned toolchain/);
}));
test("two successful packaging commands with different bytes fail the reproducibility gate",async()=>temporary(async root=>{
  mkdirSync(join(root,"apps/vscode-extension"),{recursive:true}); let index=0; const calls=[];
  const evidence=await runCi({phase:"release",root,output:root,sourceEnv:{},run:async(step,log)=>{
    calls.push(step.id); versions(step,log);
    if(step.id.startsWith("release-")) writeFileSync(join(root,"apps/vscode-extension/agent-studio-vscode-linux-x64.vsix"),`candidate${index++}`);
    return success;
  }});
  assert.equal(evidence.status,"failed"); assert.equal(evidence.reproducibility.identical,false);
  assert.equal(calls.includes("release-verify"),false);
}));
test("successful commands cannot certify a source tree changed during verification",async()=>temporary(async root=>{
  mkdirSync(join(root,"packages/fixture/src"),{recursive:true});
  const source=join(root,"packages/fixture/src/index.ts"); writeFileSync(source,"export const value = 1;\n");
  const evidence=await runCi({phase:"checks",root,output:root,sourceEnv:{},run:async(step,log)=>{versions(step,log);writeFileSync(source,"export const value = 2;\n");return success;}});
  assert.equal(evidence.status,"failed"); assert.match(evidence.failure,/source changed/);
}));

test("source freeze includes the shared compiler configuration", async()=>temporary(async root=>{
  writeFileSync(join(root,"tsconfig.base.json"),'{"compilerOptions":{"strict":true}}\n');
  const before=sourceFingerprint(root);
  writeFileSync(join(root,"tsconfig.base.json"),'{"compilerOptions":{"strict":false}}\n');
  assert.notEqual(sourceFingerprint(root).sha256,before.sha256);
}));

test("cancelled verification kills its remaining process group after the direct child exits", async()=>temporary(async root=>{
  const ready=join(root,"ready"); let descendant;
  const grandchild='process.on("SIGTERM",()=>{});process.send("ready");setInterval(()=>{},1000);';
  const parent='const {fork}=require("node:child_process");const fs=require("node:fs");const child=fork(process.argv[1],[],{stdio:["ignore","ignore","ignore","ipc"]});process.on("SIGTERM",()=>process.exit(0));child.on("message",()=>fs.writeFileSync(process.argv[2],String(child.pid)));setInterval(()=>{},1000);';
  const fixture=join(root,"descendant.cjs");writeFileSync(fixture,grandchild);
  const running=execute({command:process.execPath,args:["-e",parent,fixture,ready],cwd:root},join(root,"command.log"),{PATH:process.env.PATH});
  try {
    for(let count=0;count<200&&!existsSync(ready);count++)await delay(10);
    assert.ok(existsSync(ready),"owned process fixture became ready");descendant=Number(readFileSync(ready,"utf8"));
    process.emit("SIGTERM");const result=await running;assert.equal(result.terminated,true);
    await delay(100);
    let runningDescendant=false;try{const state=readFileSync(`/proc/${descendant}/stat`,"utf8").split(") ")[1].split(" ")[0];runningDescendant=state!=="Z";}catch(error){if(error.code!=="ENOENT")throw error;}
    assert.equal(runningDescendant,false,"a cancelled verification left its TERM-resistant descendant running");
  } finally {process.emit("SIGTERM");await running;if(descendant){try{process.kill(descendant,"SIGKILL");}catch(error){assert.equal(error.code,"ESRCH");}}}
}));
