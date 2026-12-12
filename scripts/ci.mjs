/** Trusted fixed-argv developer CI runner; dependency acquisition and publishing are separate. */
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCiPlan, ciEnvironment, requireSupportedHost, sourceFingerprint, CI_PHASES } from "./ci-plan.mjs";
import {writeCiReport} from "./ci-report.mjs";

export function execute(step, log, environment) {
  return new Promise(resolveResult => {
    const fd = openSync(log,"wx",0o600);
    const child = spawn(step.command,step.args,{cwd:step.cwd,env:environment,stdio:["ignore",fd,fd],shell:false,detached:true});
    let timedOut = false, spawnFailed = false, terminated = false;
    const signalTree = signal => { if (child.pid) { try { process.kill(-child.pid,signal); } catch(error) { if (error.code !== "ESRCH") throw error; } } };
    let force;
    const stop = () => { terminated = true; signalTree("SIGTERM"); force ??= setTimeout(()=>signalTree("SIGKILL"),5000); };
    const timeout = setTimeout(()=>{timedOut=true;stop();},20*60*1000);
    process.once("SIGINT",stop); process.once("SIGTERM",stop);
    child.once("error",()=>{spawnFailed=true;});
    child.once("close",(status,signal)=>{
      // The process leader can exit on TERM while a descendant ignores it. Reap the
      // remaining owned group before removing the escalation timer.
      if (terminated) signalTree("SIGKILL");
      clearTimeout(timeout); clearTimeout(force); process.removeListener("SIGINT",stop); process.removeListener("SIGTERM",stop); closeSync(fd);
      resolveResult({status,signal,spawnFailed,timedOut,terminated});
    });
  });
}
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
function packageDigest(root) {
  const archive = join(root,"apps/vscode-extension/agent-studio-vscode-linux-x64.vsix");
  return sha(readFileSync(archive));
}
export async function runCi({phase,root,output,nodePath=process.execPath,host={platform:process.platform,arch:process.arch},sourceEnv=process.env,run=execute,now=()=>Date.now()}) {
  requireSupportedHost(host);
  const plan = buildCiPlan(phase,root,nodePath), environment = ciEnvironment(sourceEnv);
  if (phase === "desktop" && !environment.DISPLAY && !environment.WAYLAND_DISPLAY) throw new Error("desktop phase requires an existing local desktop/display; no download or virtual-display claim");
  const evidence = {schemaVersion:1,phase,host,node:process.versions.node,sourceBefore:sourceFingerprint(root),startedAt:new Date(now()).toISOString(),status:"running",steps:[],unverified:["hosted CI is not established by this local run","human security/release acceptance","live provider/model quality","other operating systems and Remote/WSL"]};
  evidence.plannedSteps=plan;
  const persist = () => {writeFileSync(join(output,"evidence.json"),JSON.stringify(evidence,null,2)+"\n",{mode:0o600});writeCiReport(output,evidence,plan);};
  persist();
  let firstDigest;
  try {
    for (const step of plan) {
      const started = now(), log = join(output,`${step.id}.log`);
      evidence.activeStep=step.id;persist();
      process.stdout.write(`[ci] ${phase}/${step.id}\n`);
      const result = await run(step,log,environment);
      delete evidence.activeStep;
      const record = {...step,...result,durationMs:Math.max(0,now()-started),log}; evidence.steps.push(record);
      if (result.status !== 0 || result.signal || result.spawnFailed || result.timedOut || result.terminated) throw new Error(`verification step failed: ${step.id}`);
      if (["pnpm-version","rustc-version","cargo-version"].includes(step.id)) {
        const version = readFileSync(log,"utf8").trim(); record.version=version;
        const valid = step.id === "pnpm-version" ? version === "12.26.0" : version.startsWith(`${step.id === "rustc-version" ? "rustc" : "cargo"} 1.100.1 `);
        if (!valid) {record.validationFailure=`unexpected pinned toolchain: ${step.id}`;throw new Error(record.validationFailure);}
      }
      if (step.id === "release-first") firstDigest=packageDigest(root);
      if (step.id === "release-repeat") {
        const secondDigest=packageDigest(root); evidence.reproducibility={firstSha256:firstDigest,secondSha256:secondDigest,identical:firstDigest===secondDigest};
        if (firstDigest !== secondDigest) {record.validationFailure="repeat candidate archive differs";throw new Error(record.validationFailure);}
      }
      persist();
    }
    evidence.sourceAfter=sourceFingerprint(root);
    if(evidence.sourceAfter.sha256!==evidence.sourceBefore.sha256) throw new Error("source changed during verification; freeze inputs and rerun");
    evidence.status="passed";
  } catch(error) { evidence.status="failed"; evidence.failure=error instanceof Error ? error.message : "verification failed"; }
  delete evidence.activeStep;evidence.finishedAt=new Date(now()).toISOString(); persist();
  return evidence;
}
async function main() {
  const root=resolve(dirname(fileURLToPath(import.meta.url)),".."), args=process.argv.slice(2);
  if (args.length !== 1 || !["--plan",...CI_PHASES.map(phase=>`--${phase}`)].includes(args[0])) throw new Error("usage: node scripts/ci.mjs --plan|--checks|--release|--desktop");
  if (args[0] === "--plan") {
    process.stdout.write(JSON.stringify({schemaVersion:1,requires:"Linux x64 with pinned installed toolchains; desktop phase additionally requires supported local VS Code/isolation/display",phases:Object.fromEntries(CI_PHASES.map(phase=>[phase,buildCiPlan(phase,root,process.execPath)]))},null,2)+"\n"); return;
  }
  requireSupportedHost({platform:process.platform,arch:process.arch});
  if (process.versions.node !== "22.22.1") throw new Error("CI execution requires pinned Node 22.22.1");
  const output=mkdtempSync(join(tmpdir(),"agent-studio-ci-"));
  const result=await runCi({phase:args[0].slice(2),root,output});
  process.stdout.write(`[ci] ${result.status}; evidence=${join(output,"evidence.json")}\n[ci] Persistent results: ${join(output,"index.html")}\n[ci] Text summary: ${join(output,"summary.txt")}\n`);
  if (result.status !== "passed") process.exitCode=1;
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT,`evidence=${output}\n`,{flag:"a"});
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) main().catch(error=>{process.stderr.write(`[ci] ${error instanceof Error ? error.message : "verification failed"}\n`);process.exitCode=1;});
