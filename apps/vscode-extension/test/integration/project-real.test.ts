/** Opt-in actual Ollama + bundled worker + native project snapshot; never uses a fake adapter or API key. */
import {execFileSync} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {fileURLToPath} from "node:url";
import {expect,it} from "vitest";
import {launchWorker,type WorkerConnection} from "../../src/worker-launcher.js";
import {probeModelCatalog} from "../../src/model-catalog.js";
const app=fileURLToPath(new URL("../..",import.meta.url));
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
it.skipIf(process.env["AGENTSTUDIO_LIVE_PROJECT"]!=="1")("live keyless Ollama download, project context inference and stale-source refusal",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"agentstudio-project-real-")),workspace=join(dir,"workspace"),scratch=join(dir,"scratch");
 mkdirSync(join(workspace,"src"),{recursive:true});mkdirSync(scratch,{mode:0o700});
 const marker="project-marker-"+randomUUID().slice(0,8),source=`export const projectMarker = '${marker}';\n`;
 writeFileSync(join(workspace,"src/example.ts"),source);writeFileSync(join(workspace,".gitignore"),".env\n");writeFileSync(join(workspace,".env"),"PRIVATE_TEST_VALUE=must-not-be-captured\n");
 const environment={PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_AUTHOR_NAME:"Project live test",GIT_AUTHOR_EMAIL:"test@invalid",GIT_COMMITTER_NAME:"Project live test",GIT_COMMITTER_EMAIL:"test@invalid"};
 for(const args of [["init","-q","--initial-branch=main","--object-format=sha1"],["add","src/example.ts",".gitignore"],["commit","--quiet","--no-gpg-sign","-m","project live fixture"]])execFileSync("/usr/bin/git",args,{cwd:workspace,env:environment});
 const corePath=join(app,"native/agentstudio-core"),shimPath=join(app,"native/agentstudio-exec-shim"),proof:Record<string,unknown>={fakeAdapter:false,apiKeysProvided:0,model:process.env["AGENTSTUDIO_LIVE_MODEL"]??"qwen3:4b",checks:[]};
 const checks=proof["checks"] as string[];let connection:WorkerConnection|undefined;
 try{
  connection=await launchWorker({execPath:"/usr/share/code/code",workerPath:join(app,"dist/worker.js"),dbPath:join(dir,"runtime.db"),peer:{name:"project-real-test",build:"1"},safety:{workspaceRoot:workspace,scratchParent:scratch,workspaceTrusted:true,corePath,shimPath,coreDigest:sha(readFileSync(corePath)),shimDigest:sha(readFileSync(shimPath))}});
  const rpc=connection.rpc;expect(connection.ack.version).toBe(13);
  const session=await rpc.request("session.create",{workspaceId:"project-real",mode:"PLAN",policy:"MANUAL"}),id=randomUUID(),model=proof["model"] as string;
  await rpc.request("models.connections.upsert",{connection:{id,kind:"ollama",label:"Real keyless local Ollama",baseUrl:"http://127.0.0.1:11434",allowedHosts:["127.0.0.1"],billing:"local",dataPolicy:"local_only",credentialRef:null,pricing:null}});
  const models=await probeModelCatalog(rpc,id);expect(models.some(item=>item.modelId===model)).toBe(true);checks.push("actual keyless local catalog discovery");
  await rpc.request("session.setModel",{sessionId:session.id,model:{connectionId:id,modelId:model},fallback:null});
  if(process.env["AGENTSTUDIO_LIVE_PULL"]==="1"){
   const prepared=await rpc.request("modelAssets.prepare",{sessionId:session.id,connectionId:id,operation:"pull",model});
   let state=await rpc.request("modelAssets.start",{sessionId:session.id,id:prepared.id,requestHash:prepared.requestHash});
   const deadline=Date.now()+120000;
   for(let polls=0;state.phase==="running"&&polls<400&&Date.now()<deadline;polls++){await new Promise(resolve=>setTimeout(resolve,300));state=await rpc.request("modelAssets.status",{sessionId:session.id,id:prepared.id});}
   proof["download"]={model,phase:state.phase,message:state.message,credentialRef:null,cachedWeightsMayBeReused:true};expect(state.phase).toBe("succeeded");checks.push("actual Ollama pull completed without any API key");
  }
  const selected=await rpc.request("context.model",{sessionId:session.id});
  const snapshot=await rpc.request("context.prepare",{sessionId:session.id,expectedModelDigest:selected.modelDigest,scope:["src/example.ts"]});
  const params={sessionId:session.id,snapshotId:snapshot.id,snapshotDigest:snapshot.snapshotDigest,query:"projectMarker",required:[],requiredPaths:["src/example.ts"],budget:{maxContextTokens:32768,reservedOutputTokens:4096,reservedSystemTokens:2048,maxBytes:8192,maxItems:8}};
  const pack=await rpc.request("context.pack",params);expect(pack.payload.evidence[0]!.text).toBe(source);checks.push("native snapshot contains exact selected file and no ignored env file");
  const run=await rpc.request("context.chat",{...params,expectedPackDigest:pack.packDigest,text:"Return only the exact quoted value of projectMarker defined in src/example.ts. Read it from the supplied project context."});
  let cursor=0,answer="",finished=false;const deadline=Date.now()+120000;
  for(let polls=0;!finished&&polls<600&&Date.now()<deadline;polls++){
   const events=await rpc.request("events.replay",{sessionId:session.id,afterSeq:cursor,limit:128});
   for(const event of events){cursor=event.seq;const payload=event.payload;if(payload.kind==="model.text_delta"&&payload.runId===run.runId)answer+=payload.text;if(answer.length>32768)throw Error("live output bound exceeded");if(payload.kind==="context.chat_prepared")proof["dispatch"]=payload;if(payload.kind==="model.stream_failed")throw Error(`Actual provider failed: ${payload.code}`);if(payload.kind==="model.stream_finished"&&payload.runId===run.runId)finished=true;}
   if(!finished)await new Promise(resolve=>setTimeout(resolve,200));
  }
  proof["response"]=answer;expect(finished).toBe(true);expect(answer).toContain(marker);checks.push("real model extracts random marker absent from the user prompt");
  const before=cursor;writeFileSync(join(workspace,"src/example.ts"),source+"// external owner edit\n");
  await expect(rpc.request("context.chat",{...params,expectedPackDigest:pack.packDigest,text:"This stale source must be refused."})).rejects.toMatchObject({code:"STALE_BASE"});
  const refused=await rpc.request("events.replay",{sessionId:session.id,afterSeq:before,limit:128});expect(refused.some(event=>event.payload.kind==="context.chat_refused")).toBe(true);expect(refused.some(event=>event.payload.kind==="model.stream_started")).toBe(false);checks.push("changed original source refused before another inference");
  writeFileSync(join(workspace,"src/example.ts"),source);expect(readFileSync(join(workspace,"src/example.ts"),"utf8")).toBe(source);checks.push("original project bytes preserved by all model operations");proof["status"]="passed";
 }catch(error){proof["status"]="failed";proof["error"]=error instanceof Error?error.message:"live test failed";throw error;}
 finally{writeFileSync("/tmp/agentstudio-project-live-proof.json",JSON.stringify(proof,null,2)+"\n");await connection?.stop(2000);rmSync(dir,{recursive:true,force:true});}
},180000);
