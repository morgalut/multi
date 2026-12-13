import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import test from "node:test";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,symlinkSync,openSync,closeSync,ftruncateSync,writeSync,statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {runCi} from "./ci.mjs";
function temporary(run){const root=mkdtempSync(join(tmpdir(),"agent-studio-report-test-"));return Promise.resolve().then(()=>run(root)).finally(()=>rmSync(root,{recursive:true,force:true}));}
const plan=[{id:"contract-tests",group:"Contract validation",command:"node",args:["contracts.test.mjs"],cwd:"/fixture"},{id:"orchestrator-tests",group:"Orchestrator and layer interactions",command:"node",args:["orchestrator.test.mjs"],cwd:"/fixture"}];
const evidence=()=>({schemaVersion:1,phase:"checks",status:"failed",host:{platform:"linux",arch:"x64"},node:"22.22.1",sourceBefore:{sha256:"a".repeat(64),fileCount:12},failure:"contract assertion failed",steps:[{...plan[0],status:7,signal:null,spawnFailed:false,timedOut:false,terminated:false,log:"/untrusted/ignored.log"}],unverified:["hosted CI not run"]});

test("CI retains readable failed results instead of closing with only an evidence path",async()=>temporary(async root=>{
  const result=await runCi({phase:"checks",root,output:root,sourceEnv:{},run:async(_step,log)=>{writeFileSync(log,"retained stderr: assertion failed\n");return {status:9,signal:null,spawnFailed:false,timedOut:false,terminated:false};}});
  assert.equal(result.status,"failed");assert.equal(result.steps[0].status,9);
  assert.ok(existsSync(join(root,"index.html")),"persistent HTML report is missing");assert.ok(existsSync(join(root,"summary.txt")),"persistent text summary is missing");
  const summary=readFileSync(join(root,"summary.txt"),"utf8");assert.match(summary,/failed/);assert.match(summary,/retained stderr/);assert.match(summary,/not_run/);
  assert.equal(JSON.parse(readFileSync(join(root,"evidence.json"),"utf8")).steps[0].status,9);
}));
test("report escapes log HTML, redacts credentials and preserves failed/not-run scope",async()=>temporary(async root=>{
  const {writeCiReport}=await import("./ci-report.mjs"),raw=evidence(),before=JSON.stringify(raw),key="sk-proj-"+"A".repeat(40),bearer="BearerValueNotARealCredential12345";
  writeFileSync(join(root,"contract-tests.log"),`<script>alert('x')</script>\n<img src=x onerror=alert(1)>\nBearer ${bearer}\nAPI_KEY=${key}\n{"api_key":"OpaqueJsonCredentialSentinel"}\nAuthorization: Basic OpaqueBasicCredentialSentinel\nretained stderr: bad contract\n`);
  writeCiReport(root,raw,plan);
  const html=readFileSync(join(root,"index.html"),"utf8"),summary=readFileSync(join(root,"summary.txt"),"utf8");
  assert.ok(html.includes("&lt;script&gt;"));assert.ok(!html.includes("<script>"));assert.ok(!html.includes("<img src=x"));
  for(const output of [html,summary]){for(const credential of [key,bearer,"OpaqueJsonCredentialSentinel","OpaqueBasicCredentialSentinel"])assert.ok(!output.includes(credential));assert.match(output,/REDACTED/);assert.match(output,/failed/);assert.match(output,/not_run/);assert.match(output,/Orchestrator and layer interactions/);assert.match(output,/retained stderr/);}
  assert.equal(JSON.stringify(raw),before);assert.equal(statSync(join(root,"index.html")).mode&0o777,0o600);
}));
test("tail reading is bounded and never follows links or arbitrary log paths",async()=>temporary(async root=>{
  const {readLogTail,writeCiReport}=await import("./ci-report.mjs"),path=join(root,"contract-tests.log"),fd=openSync(path,"w");
  try{writeSync(fd,"OLD_PREFIX");ftruncateSync(fd,5*1024*1024);writeSync(fd,"\nfinal stderr Ω\n",5*1024*1024-Buffer.byteLength("\nfinal stderr Ω\n"),"utf8");}finally{closeSync(fd);}
  const tail=readLogTail(root,"contract-tests");assert.ok(tail.bytesRead<=16384);assert.equal(tail.truncated,true);assert.match(tail.text,/final stderr Ω/);assert.ok(!tail.text.includes("OLD_PREFIX"));
  const external=join(root,"outside.txt");writeFileSync(external,"PRIVATE_FIXTURE_NOT_FOR_REPORT");const output=join(root,"output");mkdirSync(output);symlinkSync(external,join(output,"contract-tests.log"));
  writeCiReport(output,evidence(),plan);const unsafe=readFileSync(join(output,"index.html"),"utf8");assert.ok(!unsafe.includes("PRIVATE_FIXTURE_NOT_FOR_REPORT"));assert.ok(!unsafe.includes('href="contract-tests.log"'));
  assert.throws(()=>readLogTail(root,"../outside"),/safe|invalid/i);
}));
test("a truncated credential line and split UTF-8 prefix are discarded before rendering",async()=>temporary(async root=>{
  const {readLogTail}=await import("./ci-report.mjs");let raw;
  for(let padding=0;padding<64;padding++){const candidate=Buffer.from("prefix\n"+"OpaqueSecretFragmentΩ".repeat(2000)+"\nVisible final Ω"+" ".repeat(padding)+"\n");if((candidate[candidate.length-16384]&0xc0)===0x80){raw=candidate;break;}}
  assert.ok(raw,"fixture starts the bounded read inside a UTF-8 codepoint");writeFileSync(join(root,"contract-tests.log"),raw);
  const tail=readLogTail(root,"contract-tests");assert.equal(tail.bytesRead,16384);assert.equal(tail.discardedPartialLine,true);assert.match(tail.text,/Visible final Ω/);assert.ok(!tail.text.includes("OpaqueSecretFragment"));assert.ok(!tail.text.includes("�"));
}));
test("aborted steps and failed validation remain visible with actual exit evidence",async()=>temporary(async root=>{
  const {writeCiReport}=await import("./ci-report.mjs"),raw=evidence();raw.steps[0]={...raw.steps[0],status:null,signal:"SIGTERM",terminated:true};writeCiReport(root,raw,plan);
  let summary=readFileSync(join(root,"summary.txt"),"utf8");assert.match(summary,/aborted/);assert.match(summary,/SIGTERM/);assert.match(summary,/not_run/);assert.equal(raw.status,"failed");
  raw.steps[0]={...raw.steps[0],status:0,signal:null,terminated:false,validationFailure:"pinned toolchain mismatch"};writeCiReport(root,raw,plan);
  summary=readFileSync(join(root,"summary.txt"),"utf8");assert.match(summary,/failed/);assert.match(summary,/exit=0/);assert.match(summary,/pinned toolchain mismatch/);assert.equal(raw.status,"failed");
}));
