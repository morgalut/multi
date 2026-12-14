/** Actual native source apply in a disposable Git fixture, never the development repository. */
import { createHash,randomUUID } from "node:crypto";
import { chmodSync,copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe,expect,it } from "vitest";
import { ActionRequestV2,canonicalActionRequestV2,PatchRuntimeMethods,type NativeSafetyConfig,type Session } from "@agent-studio/contracts";
import { RuntimeService } from "../../src/application/runtime-service.js";
import { FakeModel } from "../../src/adapters/fake-model.js";
import { randomIds,systemClock } from "../../src/adapters/system.js";
import { SqliteUnitOfWork } from "../../src/persistence/sqlite.js";
import { SafetyService } from "../../src/workflow/safety-service.js";
import { ReviewService } from "../../src/review/review-service.js";
const root=fileURLToPath(new URL("../../../../",import.meta.url));
const hash=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
describe.skipIf(process.env["AGENTSTUDIO_NATIVE_PATCH"]!=="1")("native review-before-apply",()=>{
 it("retains comments across revision, applies only after approval and rolls back after broker restart",async()=>{
  const tmp=mkdtempSync(join(tmpdir(),"agentstudio-native-patch-"));const workspace=join(tmp,"workspace"),privateDir=join(tmp,"private"),tools=join(tmp,"tools");
  for(const dir of [workspace,privateDir,tools])mkdirSync(dir,{mode:0o700});const source="before\nselected\nafter\n";writeFileSync(join(workspace,"a.txt"),source);
  for(const args of [["init","-q"],["add","a.txt"],["-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","base"]])execFileSync("/usr/bin/git",["-C",workspace,...args],{env:{},stdio:"ignore"});
  const copy=(name:string)=>{const dest=join(tools,name);copyFileSync(join(root,"target/debug",name),dest);chmodSync(dest,0o700);return dest;};const corePath=copy("agentstudio-core"),shimPath=copy("agentstudio-exec-shim");
  const config:NativeSafetyConfig={workspaceRoot:workspace,scratchParent:privateDir,corePath,shimPath,coreDigest:hash(readFileSync(corePath)),shimDigest:hash(readFileSync(shimPath)),workspaceTrusted:true};
  const uow=SqliteUnitOfWork.open(join(tmp,"runtime.sqlite"),{ids:randomIds,clock:systemClock});const service=new RuntimeService({allowTestModels:true,uow,ids:randomIds,clock:systemClock,model:new FakeModel()});const safety=new SafetyService(service,config);
  let review=new ReviewService({service,safety,uow,ids:randomIds});
  try{
   const session=await service.handle("session.create",{workspaceId:"patch-fixture",mode:"CODE",policy:"MANUAL"}) as Session;const sessionId=session.id;const patchId=randomUUID();
   await review.handle("patch.prepare",{sessionId});await review.handle("patch.edit",{sessionId,path:"a.txt",text:"before\nselected\nfirst revision\n"});
   const first=PatchRuntimeMethods["patch.capture"].result.parse(await review.handle("patch.capture",{sessionId,patchId,scope:["a.txt"],requiredTests:[]}));
   expect(readFileSync(join(workspace,"a.txt"),"utf8")).toBe(source);
   const firstComment=PatchRuntimeMethods["patch.comments.add"].result.parse(await review.handle("patch.comments.add",{sessionId,revisionId:first.revision.id,path:"a.txt",side:"new",startLine:1,endLine:1,body:"Resolve this feedback",blocking:true}));
   await expect(review.handle("patch.assess",{sessionId,revisionId:first.revision.id,editorDigest:hash("clean"),kind:"apply"})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   await review.handle("patch.review.setState",{sessionId,revisionId:first.revision.id,expectedDigest:first.patchDigest,state:"changes_requested"});
   const revised="inserted\nbefore\nselected\nfirst revision\n";await review.handle("patch.edit",{sessionId,path:"a.txt",text:revised});
   const testActionId=randomUUID();
   const second=PatchRuntimeMethods["patch.capture"].result.parse(await review.handle("patch.capture",{sessionId,patchId,scope:["a.txt"],requiredTests:[testActionId]}));
   const comments=PatchRuntimeMethods["patch.comments.list"].result.parse(await review.handle("patch.comments.list",{sessionId,revisionId:second.revision.id,afterId:null,limit:16}));
   expect(comments.comments).toMatchObject([{supersedes:firstComment.id,startLine:2,status:"open"}]);
   expect((await review.handle("patch.comments.list",{sessionId,revisionId:first.revision.id,afterId:null,limit:16}) as {comments:unknown[]}).comments).toHaveLength(1);
   await review.handle("patch.comments.resolve",{sessionId,commentId:comments.comments[0]!.id,expectedRevisionId:second.revision.id,resolution:"Reviewed after line movement"});
   await expect(review.handle("patch.assess",{sessionId,revisionId:second.revision.id,editorDigest:hash("clean"),kind:"apply"})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   const workspaceInfo=PatchRuntimeMethods["patch.workspace"].result.parse(await review.handle("patch.workspace",{sessionId}));if(!workspaceInfo)throw new Error("workspace missing");
   const command=ActionRequestV2.parse({id:testActionId,sessionId,taskId:randomUUID(),agentId:`patch-test:${second.patchDigest}`,modelId:"human",mode:"CODE",policyVersion:0,workspaceId:session.workspaceId,snapshotDigest:workspaceInfo.snapshotDigest,argv:["/bin/sleep","1"],cwd:".",network:"denied",timeoutMs:5000,maxOutputBytes:1024,expiresAt:Date.now()+60000});
   const commandDigest=hash(canonicalActionRequestV2(command));
   expect(await review.handle("patch.test.assess",{sessionId,revisionId:second.revision.id,request:command})).toMatchObject({requestDigest:commandDigest});
   await expect(review.handle("patch.test.start",{sessionId,revisionId:second.revision.id,request:command})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   expect(await review.handle("patch.test.decide",{sessionId,revisionId:second.revision.id,request:command,shownDigest:commandDigest,decision:"approve"})).toEqual({accepted:true});
   await review.handle("patch.test.start",{sessionId,revisionId:second.revision.id,request:command});
   // A stale ordinary process scope for the same session must neither observe nor cancel the patch-owned verification.
   await expect(safety.handle("safety.poll",{sessionId})).rejects.toMatchObject({code:"CONFLICT"});
   await expect(safety.handle("safety.cancel",{sessionId})).rejects.toMatchObject({code:"CONFLICT"});
   expect(PatchRuntimeMethods["patch.test.poll"].result.parse(await review.handle("patch.test.poll",{sessionId}))).toMatchObject({state:"running"});
   const deadline=Date.now()+10000;while(true){const state=PatchRuntimeMethods["patch.test.poll"].result.parse(await review.handle("patch.test.poll",{sessionId}));if(state.state!=="running"){expect(state).toMatchObject({exitCode:0,cancelled:false});break;}if(Date.now()>deadline)throw new Error("test timeout");await new Promise(resolve=>setTimeout(resolve,10));}
   await expect(review.handle("patch.test.attach",{sessionId,revisionId:second.revision.id,actionId:randomUUID()})).rejects.toMatchObject({code:"CONFLICT"});
   expect(await review.handle("patch.test.attach",{sessionId,revisionId:second.revision.id,actionId:testActionId})).toMatchObject({tests:[{state:"passed",actionId:testActionId}]});
   const assessed=PatchRuntimeMethods["patch.assess"].result.parse(await review.handle("patch.assess",{sessionId,revisionId:second.revision.id,editorDigest:hash("clean"),kind:"apply"}));
   await expect(review.handle("patch.execute",{sessionId,request:assessed.request,editorDigest:hash("clean")})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   expect(await review.handle("patch.decide",{sessionId,request:assessed.request,shownDigest:assessed.requestDigest,decision:"approve"})).toEqual({accepted:true});
   await expect(review.handle("patch.execute",{sessionId,request:assessed.request,editorDigest:hash("dirty")})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   expect(await review.handle("patch.execute",{sessionId,request:assessed.request,editorDigest:hash("clean")})).toMatchObject({state:"applied"});
   expect(readFileSync(join(workspace,"a.txt"),"utf8")).toBe(revised);
   await expect(review.handle("patch.execute",{sessionId,request:assessed.request,editorDigest:hash("clean")})).rejects.toMatchObject({code:"APPROVAL_REQUIRED"});
   review.close();await expect(safety.handle("safety.poll",{sessionId})).rejects.toMatchObject({code:"NOT_FOUND"});
   review=new ReviewService({service,safety,uow,ids:randomIds});
   const rollback=PatchRuntimeMethods["patch.assess"].result.parse(await review.handle("patch.assess",{sessionId,revisionId:second.revision.id,editorDigest:hash("clean"),kind:"rollback"}));
   expect(await review.handle("patch.decide",{sessionId,request:rollback.request,shownDigest:rollback.requestDigest,decision:"approve"})).toEqual({accepted:true});
   expect(await review.handle("patch.execute",{sessionId,request:rollback.request,editorDigest:hash("clean")})).toMatchObject({state:"rolled_back"});
   expect(readFileSync(join(workspace,"a.txt"),"utf8")).toBe(source);
   expect(uow.read(tx=>tx.review.comments(second.revision.id))).toMatchObject([{status:"resolved"}]);
  }finally{review.close();safety.dispose();await service.dispose();uow.close();rmSync(tmp,{recursive:true,force:true});}
 },30000);
});
