/** Persistent static developer evidence. No browser launch, remote content or executable log markup. */
import {Buffer} from "node:buffer";
import {constants,openSync,closeSync,fstatSync,lstatSync,readSync,writeFileSync,fchmodSync,ftruncateSync} from "node:fs";
import {join,resolve} from "node:path";
import process from "node:process";
import {pathToFileURL} from "node:url";
const MAX_TAIL=16384,MAX_STEPS=64;
const safeId=id=>{if(typeof id!=="string"||!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id))throw Error("Invalid safe log basename");return id;};
export function redactReport(value){
  return String(value??"")
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|$)/g,"[REDACTED PRIVATE KEY]")
    .replace(/["']?\bauthorization["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\r\n]+)/gi,"Authorization=[REDACTED]")
    .replace(/\bBearer\s+[^\s"'<>]+/gi,"Bearer [REDACTED]")
    .replace(/\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})/g,"[REDACTED]")
    .replace(/["']?\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;<>]+)/gi,"$1=[REDACTED]");
}
const ansi=new RegExp(String.fromCharCode(27)+"\\[[0-?]*[ -/]*[@-~]","g");
function text(value,max=8192){return redactReport(String(value??"").slice(0,max)).replace(ansi,"").split("").filter(char=>char==="\n"||char==="\t"||char.charCodeAt(0)>=32&&char.charCodeAt(0)!==127).join("");}
const html=value=>text(value,MAX_TAIL+1024).replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
function boundedFile(path,maximum,tail=false){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw Error("Not a single-link regular evidence file");
    if(!tail&&stat.size>maximum)throw Error("Evidence file exceeds report bound");
    const bytes=Buffer.alloc(Math.min(maximum,stat.size)),count=readSync(fd,bytes,0,bytes.length,tail?Math.max(0,stat.size-bytes.length):0);
    const truncated=stat.size>count;let retained=bytes.subarray(0,count);
    // A truncated first line may contain only a credential suffix or half a UTF-8 codepoint.
    // Discard it before decoding/redaction rather than exposing an unrecognizable secret fragment.
    if(tail&&truncated){const newline=retained.indexOf(10);retained=newline<0?Buffer.alloc(0):retained.subarray(newline+1);}
    return {text:retained.toString("utf8"),bytesRead:count,truncated,discardedPartialLine:tail&&truncated};
  }finally{closeSync(fd);}
}
export function readLogTail(directory,id){
  safeId(id);
  try{const value=boundedFile(join(directory,`${id}.log`),MAX_TAIL,true);return {...value,available:true,text:text(value.text,MAX_TAIL)};}
  catch{return {text:"Log unavailable or unsafe; raw evidence was not followed.",bytesRead:0,truncated:false,available:false};}
}
function writePrivate(path,contents){
  const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw Error("Unsafe report destination");fchmodSync(fd,0o600);ftruncateSync(fd,0);writeFileSync(fd,contents);}finally{closeSync(fd);}
}
function disposition(record,active){
  if(!record)return active?"running":"not_run";
  if(record.validationFailure)return "failed";
  if((record.terminated||record.signal)&&!record.timedOut)return "aborted";
  if(record.status!==0||record.signal||record.spawnFailed||record.timedOut)return "failed";
  return "passed";
}
export function writeCiReport(directory,evidence,plan=evidence.plannedSteps??evidence.steps??[]){
  const root=lstatSync(directory);if(!root.isDirectory()||root.isSymbolicLink())throw Error("Report directory must be a real directory");
  if(!Array.isArray(plan)||plan.length>MAX_STEPS||!Array.isArray(evidence.steps)||evidence.steps.length>MAX_STEPS)throw Error("Report step inventory exceeds bound");
  const records=new Map();for(const record of evidence.steps){safeId(record.id);if(records.has(record.id))throw Error("Duplicate recorded report step");records.set(record.id,record);}
  const ids=new Set(),steps=[];
  for(const step of [...plan,...evidence.steps.filter(step=>!plan.some(planned=>planned.id===step.id))]){
    const id=safeId(step.id);if(ids.has(id))throw Error("Duplicate planned report step");ids.add(id);
    const record=records.get(id),status=disposition(record,evidence.activeStep===id),tail=record?readLogTail(directory,id):null;
    const command=text(JSON.stringify([step.command,...(Array.isArray(step.args)?step.args:[])]));
    steps.push({id,group:text(step.group??"Recorded verification"),status,command,cwd:text(step.cwd),exit:record?record.status:null,signal:record?.signal??null,durationMs:record?.durationMs??null,validationFailure:text(record?.validationFailure??""),tail});
  }
  const phase=text(evidence.phase),status=text(evidence.status),failure=text(evidence.failure??""),identity=text(JSON.stringify({host:evidence.host,node:evidence.node,sourceBefore:evidence.sourceBefore,sourceAfter:evidence.sourceAfter}));
  const lines=[`Agent Studio CI — ${phase}: ${status}`,`Started: ${text(evidence.startedAt)}; finished: ${text(evidence.finishedAt??"not recorded")}`,`Source identity: ${identity}`,failure?`Failure: ${failure}`:"", "Step names describe scope, not test pass counts. Read the retained log for actual counts/skips."];
  for(const step of steps){lines.push("",`${step.status} | ${step.group} | ${step.id} | exit=${step.exit??"not recorded"} signal=${text(step.signal??"none")} durationMs=${step.durationMs??"not recorded"}`,`command=${step.command}`,`cwd=${step.cwd}`);if(step.validationFailure)lines.push(`Validation failure: ${step.validationFailure}`);if(step.tail)lines.push(`log=${step.id}.log; final ${step.tail.bytesRead} bytes${step.tail.truncated?" (earlier output omitted)":""}`,step.tail.text);else lines.push("No completed command evidence; this step is not counted as passing.");}
  lines.push("","Unverified gates:",...(evidence.unverified??[]).slice(0,32).map(value=>`- ${text(value)}`));
  const groups=[...new Set(steps.map(step=>step.group))];
  const navigation=groups.map(group=>`<li>${html(group)}: ${steps.filter(step=>step.group===group).map(step=>`<a href="#${step.id}">${html(step.id)} (${step.status})</a>`).join(" · ")}</li>`).join("");
  const sections=steps.map(step=>`<section id="${step.id}"><h2>${html(step.group)} — ${html(step.id)} <span class="${step.status}">${step.status}</span></h2><p>Actual exit: ${html(step.exit??"not recorded")} · signal: ${html(step.signal??"none")} · duration ms: ${html(step.durationMs??"not recorded")}</p><pre>${html(step.command)}\ncwd=${html(step.cwd)}</pre>${step.validationFailure?`<p class="failed">Validation failure: ${html(step.validationFailure)}</p>`:""}${step.tail?`<p>${step.tail.available?`<a href="${step.id}.log">Private raw log</a>`:"Raw log unavailable or unsafe"}; final ${step.tail.bytesRead} bytes${step.tail.truncated?"; earlier output and first partial line omitted":""}. Rendered text is redacted; the raw evidence is unchanged.</p><details${step.status==="failed"||step.status==="aborted"?" open":""}><summary>Retained output tail</summary><pre>${html(step.tail.text)}</pre></details>`:"<p>No completed command evidence; this step is not counted as passing.</p>"}</section>`).join("\n");
  const page=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Agent Studio CI ${html(phase)} — ${html(status)}</title><style>body{font:16px system-ui;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#182230;background:#f5f7fa}section{background:white;padding:1rem;margin:1rem 0;border:1px solid #ccd3dc}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:.8rem;background:#eef1f5}.failed,.aborted{color:#a01824;font-weight:bold}.passed{color:#176b38}.not_run,.running{color:#705400}a{color:#174b9c}h2{font-size:1.1rem}</style></head><body><h1>${html(phase)}: <span class="${["passed","failed","aborted","running"].includes(status)?status:"failed"}">${html(status)}</span></h1><p>This persistent local report does not close or hide failures. It executes no scripts and launches no browser.</p><p>Started ${html(evidence.startedAt)} · finished ${html(evidence.finishedAt??"not recorded")}</p>${failure?`<pre class="failed">${html(failure)}</pre>`:""}<h2>Recorded source identity</h2><pre>${html(identity)}</pre><p>Scope names are not pass counts. Actual counts/skips remain in the retained output.</p><nav><ul>${navigation}</ul></nav>${sections}<h2>Unverified gates</h2><ul>${(evidence.unverified??[]).slice(0,32).map(value=>`<li>${html(value)}</li>`).join("")}</ul></body></html>\n`;
  writePrivate(join(directory,"summary.txt"),lines.filter(line=>line!==null).join("\n")+"\n");writePrivate(join(directory,"index.html"),page);
  return {steps:steps.map(({tail,...step})=>({...step,tailBytesRead:tail?.bytesRead??0})),status:evidence.status};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{if(process.argv.length!==3)throw Error("usage: node scripts/ci-report.mjs <evidence-directory>");const directory=resolve(process.argv[2]),record=JSON.parse(boundedFile(join(directory,"evidence.json"),1024*1024).text);writeCiReport(directory,record);process.stdout.write(`Persistent report: ${join(directory,"index.html")}\n`);}catch(error){process.stderr.write(`${error instanceof Error?text(error.message):"Report generation failed"}\n`);process.exitCode=1;}
}
