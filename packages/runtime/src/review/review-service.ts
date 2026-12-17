/** Review workflow over existing session/event/DB owners and the native patch gateway. */
import { createHash } from "node:crypto";
import { canonicalJson,AutonomyPatchRuntimeMethods,PatchRuntimeMethods,type PatchView,type PatchActionRequest,type ReviewComment,type Session,type EventPayload } from "@agent-studio/contracts";
import type { RuntimeService } from "../application/runtime-service.js";
import type { SafetyService } from "../workflow/safety-service.js";
import type { IdGenerator,UnitOfWork,TxContext } from "../ports/index.js";
import { NativePatchGateway } from "../adapters/native-patch.js";
import { DomainError } from "../domain/errors.js";
import { anchorComment,remapComment } from "./comments.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
const Methods={...PatchRuntimeMethods,...AutonomyPatchRuntimeMethods};
type PatchMethod=keyof typeof Methods;
type Lease=Awaited<ReturnType<SafetyService["acquirePatch"]>>;
export interface ReviewServiceDeps{readonly service:RuntimeService;readonly safety:Pick<SafetyService,"acquirePatch">;readonly uow:UnitOfWork;readonly ids:IdGenerator}
export class ReviewService{
 private current:{pin:Session;lease:Lease;gateway:NativePatchGateway;uncaptured:boolean;autonomy:{id:string;expiresAt:number}|null;testSettled:boolean}|undefined;
 private busy=false;private disposed=false;
 private readonly testApprovals=new Map<string,{revisionId:string;requestDigest:string;token:string;expiresAt:number}>();
 private readonly approvals=new Map<string,{request:PatchActionRequest;digest:string;token:string|undefined;decided:boolean}>();
 constructor(private readonly deps:ReviewServiceDeps){}
 private session(id:string,writer=false):Session{
  const s=this.deps.service.getSession(id);if(s.status==="closed")throw new DomainError("POLICY_DENIED","closed sessions cannot review patches");
  if(writer&&!["CODE","ORCHESTRATOR"].includes(s.mode))throw new DomainError("POLICY_DENIED","patch edits/apply require CODE or ORCHESTRATOR mode");return s;
 }
 private matches(a:Session,b:Session):boolean{return a.id===b.id&&a.workspaceId===b.workspaceId&&a.mode===b.mode&&a.policy===b.policy&&a.policyVersion===b.policyVersion;}
 private invalidate():void{this.approvals.clear();this.testApprovals.clear();}
 private assertPin(pin:Session):void{
  const now=this.deps.service.getSession(pin.id);
  if(this.disposed||!this.matches(pin,now)||now.status==="closed"){
   this.current?.lease.release();this.current=undefined;this.invalidate();
   throw new DomainError("CONFLICT","session changed during patch operation; review the current state before continuing");
  }
 }
 private liveAgentGrant():boolean{
  const current=this.current;if(!current?.autonomy||Date.now()>=current.autonomy.expiresAt)return false;
  const now=this.deps.service.getSession(current.pin.id);return this.matches(current.pin,now)&&now.status!=="closed";
 }
 private async gateway(session:Session):Promise<NativePatchGateway>{
  if(this.disposed)throw new DomainError("CANCELLED","review service stopped");
  if(this.current&&!this.matches(this.current.pin,session)){if(this.liveAgentGrant())throw new DomainError("CONFLICT","An active agent owns this native lease; finish or cancel it before another scope.");if(this.current.uncaptured&&this.current.pin.id!==session.id)throw new DomainError("CONFLICT","Another conversation is preparing file changes. Wait for them, or cancel them there.");this.current.lease.release();this.current=undefined;this.invalidate();}
  if(!this.current){const lease=await this.deps.safety.acquirePatch(session.id);try{this.assertPin(session);}catch(error){lease.release();throw error;}
   const guarded={request:async(method:string,params:unknown)=>{this.assertPin(session);const result=await lease.native.request(method,params);
    try{this.assertPin(session);}catch(error){if(!["patch.workspace","patch.base.content","patch.status","patch.revisions","patch.revision.get","patch.content","patch.test.poll"].includes(method))throw new DomainError("UNKNOWN_OUTCOME","session changed after native patch dispatch; reconcile before continuing");throw error;}return result;},close:()=>lease.native.close()};
   this.current={pin:session,lease,gateway:new NativePatchGateway(guarded),uncaptured:false,autonomy:null,testSettled:false};
  }
  return this.current.gateway;
 }
 private event(view:PatchView,change:Extract<EventPayload,{kind:"patch.review_changed"}>["change"],commentId:string|null=null):EventPayload{return{kind:"patch.review_changed",revisionId:view.revision.id,patchDigest:view.patchDigest,change,commentId};}
 private save(sessionId:string,view:PatchView,change:Extract<EventPayload,{kind:"patch.review_changed"}>["change"],fn?:(tx:TxContext)=>void,commentId:string|null=null):PatchView{
  return this.deps.service.reviewTransaction(sessionId,this.event(view,change,commentId),tx=>{tx.review.save(view);fn?.(tx);return view;});
 }
 private async get(gateway:NativePatchGateway,session:Session,id:string):Promise<PatchView>{
  const native=await gateway.request("patch.revision.get",{revisionId:id});if(native.revision.workspaceId!==session.workspaceId||native.revision.sessionId!==session.id)throw new DomainError("POLICY_DENIED","patch belongs to another session or workspace");
  const stored=this.deps.uow.read(tx=>tx.review.get(id));
  const view:PatchView=native.state==="review_pending"&&stored?{...native,state:stored.state}:native;
  if(!stored){
   // Native capture is durable before SQLite metadata. A failed remap/commit must not
   // make an orphan successor approvable without its predecessor's user feedback.
   const previous=this.deps.uow.read(tx=>tx.review.list(session.id)).filter(v=>v.revision.patchId===view.revision.patchId&&v.revision.revision<view.revision.revision).sort((a,b)=>b.revision.revision-a.revision.revision)[0];
   const recovered:ReviewComment[]=previous?this.deps.uow.read(tx=>tx.review.comments(previous.revision.id)).map(c=>({...c,id:this.deps.ids.uuid(),revisionId:view.revision.id,supersedes:c.id,status:"outdated",blocking:true,resolution:null})):[];
   this.save(session.id,view,"reconciled",tx=>{if(previous&&!["applied","rolled_back"].includes(previous.state))tx.review.save({...previous,state:"superseded"});for(const c of recovered)tx.review.saveComment(c);});
  }else if(canonicalJson(stored)!==canonicalJson(view))this.save(session.id,view,"reconciled");return view;
 }
 private reviewDigest(view:PatchView):string{return hash({view,comments:this.deps.uow.read(tx=>tx.review.comments(view.revision.id))});}
 private gate(view:PatchView):void{
  if(view.state!=="review_pending")throw new DomainError("CONFLICT","patch is not ready for approval");
  // The patch group is registered durably before orchestration materializes scratch.
  // Even an orphan native capture cannot bypass its independent reviewer gate.
  const orchestration=this.deps.uow.read(tx=>tx.orchestration.runs(view.revision.sessionId)).find(run=>run.patchId===view.revision.patchId);
  if(orchestration){
   const checked=this.deps.uow.read(tx=>{
    const record=orchestration.reviewerReviewId?tx.reviewer.review(orchestration.reviewerReviewId):undefined;
    return !!record&&record.state==="completed"&&record.sessionId===view.revision.sessionId&&record.workspaceId===view.revision.workspaceId&&record.scope.kind==="patch"&&record.scope.patchRevisionId===view.revision.id&&record.baseCommit===view.revision.baseCommit&&record.baseManifestHash===view.revision.baseManifestHash&&view.revision.files.every(file=>record.scope.paths.includes(file.path))&&tx.reviewer.findings(record.id).length===0;
   });
   if(!checked)throw new DomainError("APPROVAL_REQUIRED","orchestration patch requires completed exact-revision standalone review with no findings; switch to REVIEWER and run the orchestration reviewer gate");
  }
  if(view.tests.some(t=>t.state!=="passed"))throw new DomainError("APPROVAL_REQUIRED","required revision-bound verification has not passed");
  const comments=this.deps.uow.read(tx=>tx.review.comments(view.revision.id));
  if(comments.some(c=>(c.blocking&&c.status!=="resolved")||c.status==="outdated"))throw new DomainError("APPROVAL_REQUIRED","resolve blocking/outdated comments before patch approval");
 }
 /** Existing lease state only; never discard an uncaptured user/workflow proposal implicitly. */
 assertScratchCaptured():void{
  if(this.liveAgentGrant())throw new DomainError("CONFLICT","Finish or cancel the active agent before materializing another workflow.");
  if(this.current?.uncaptured)throw new DomainError("CONFLICT","capture or explicitly release the existing scratch proposal before orchestration");
 }
 /** Trusted application callback holds the existing lease lock across a complete materialization. */
 async withExclusive<T>(operation:(request:(method:string,params:unknown)=>Promise<unknown>)=>Promise<T>):Promise<T>{
  if(this.disposed)throw new DomainError("CANCELLED","patch review stopped");
  if(this.busy)throw new DomainError("CONFLICT","another patch operation is in progress");
  this.assertScratchCaptured();this.busy=true;let active=true;
  try{return await operation(async(method,raw)=>{
   if(!active||this.disposed)throw new DomainError("CONFLICT","exclusive patch request port expired");
   if(!Object.hasOwn(Methods,method))throw new DomainError("INVALID_MESSAGE","invalid patch method");
   const key=method as PatchMethod,parsed=Methods[key].params.safeParse(raw);
   if(!parsed.success)throw new DomainError("INVALID_MESSAGE","invalid patch parameters");
   const output=await this.execute(key,parsed.data),checked=Methods[key].result.safeParse(output);
   if(!checked.success)throw new DomainError("PROTOCOL_ERROR","patch response exceeds its contract");return checked.data;
  });}finally{active=false;this.busy=false;}
 }
 async handle(method:string,raw:unknown):Promise<unknown>{
  if(this.disposed)throw new DomainError("CANCELLED","patch review stopped");
  if(!Object.hasOwn(Methods,method))throw new DomainError("INVALID_MESSAGE","unknown patch method");
  const key=method as PatchMethod;const parsed=Methods[key].params.safeParse(raw);if(!parsed.success)throw new DomainError("INVALID_MESSAGE","invalid patch parameters");
  // Serialize review changes and native transitions. Reads cannot replace the lease during an apply.
  if(this.busy)throw new DomainError("CONFLICT","another patch operation is in progress");this.busy=true;
  try{const output=await this.execute(key,parsed.data);const checked=Methods[key].result.safeParse(output);if(!checked.success)throw new DomainError("PROTOCOL_ERROR","patch response exceeds its contract");return checked.data;}finally{this.busy=false;}
 }
 private async execute(method:PatchMethod,raw:unknown):Promise<unknown>{
  const p=Methods[method].params.parse(raw);const writer=["patch.edit","patch.capture","patch.assess","patch.decide","patch.execute","patch.test.assess","patch.test.decide","patch.test.start","patch.test.attach"].includes(method)||method.startsWith("patch.autonomy.");
  const session=this.session(p.sessionId,writer);
  if(method==="patch.close"){if(this.liveAgentGrant())throw new DomainError("CONFLICT","Finish or revoke the active agent before closing its native lease.");this.current?.lease.release();this.current=undefined;this.invalidate();return{closed:true};}
  let gateway=await this.gateway(session);
  switch(method){
   case "patch.autonomy.challenge":return gateway.request(method,{});
   case "patch.autonomy.decide": {
    const input=AutonomyPatchRuntimeMethods[method].params.parse(raw);
    if(input.grant.sessionId!==session.id||input.grant.workspaceId!==session.workspaceId||input.grant.mode!==session.mode||input.grant.policyVersion!==session.policyVersion||session.policy!=="AUTO")throw new DomainError("POLICY_DENIED","Autonomy requires this active AUTO writer session.");
    this.deps.service.assertNoKnownCredentials(input.grant);
    if(this.liveAgentGrant())throw new DomainError("CONFLICT","An agent grant already owns this native lease.");
    const result=await gateway.request(method,{grant:input.grant,shownDigest:input.shownDigest,decision:input.decision});
    if(result.accepted&&this.current)this.current.autonomy={id:input.grant.id,expiresAt:input.grant.expiresAt};
    this.deps.service.recordEvent(session.id,{kind:"log",level:"info",message:`Autonomous grant ${input.grant.id}: decision ${input.decision}, accepted ${result.accepted}, digest ${input.shownDigest}; fixed scope, model, command, ${input.grant.maxAttempts} attempts and expiry.`});return result;
   }
   case "patch.autonomy.check": {
    const input=AutonomyPatchRuntimeMethods[method].params.parse(raw);return gateway.request(method,{grantId:input.grantId});
   }
   case "patch.autonomy.reserve": {
    const {sessionId:_,...input}=AutonomyPatchRuntimeMethods[method].params.parse(raw);void _;
    return gateway.request(method,input);
   }
   case "patch.autonomy.revoke": {
    const input=AutonomyPatchRuntimeMethods[method].params.parse(raw);
    const result=await gateway.request(method,{grantId:input.grantId});
    if(this.current?.autonomy?.id===input.grantId)this.current.autonomy=null;
    this.testApprovals.clear();this.deps.service.recordEvent(session.id,{kind:"log",level:"info",message:`Autonomous grant ${input.grantId} revoked; no further dispatch authorized.`});return result;
   }
   case "patch.autonomy.authorize": {
    const input=AutonomyPatchRuntimeMethods[method].params.parse(raw);await this.get(gateway,session,input.revisionId);
    if(this.testApprovals.size>=128)throw new DomainError("BUDGET_EXCEEDED","pending command approval limit reached");
    const result=await gateway.request(method,{grantId:input.grantId,revisionId:input.revisionId,request:input.request});
    this.testApprovals.set(input.request.id,{revisionId:input.revisionId,requestDigest:result.receipt.requestDigest,token:result.receipt.token,expiresAt:result.receipt.expiresAt});
    this.deps.service.recordEvent(session.id,{kind:"log",level:"info",message:`Autonomous grant ${input.grantId} authorized test ${input.request.id} for revision ${input.revisionId}; receipt is single-use.`});return {accepted:true as const};
   }

   case"patch.workspace":return gateway.request("patch.workspace",{});
   case"patch.base.content":return gateway.request("patch.base.content",{path:Methods[method].params.parse(raw).path});
   case"patch.test.assess":{
    const input=Methods[method].params.parse(raw);
    if(this.liveAgentGrant()&&this.current?.autonomy?.id!==input.request.taskId)throw new DomainError("CONFLICT","The running agent owns verification; finish or cancel it before a manual test.");
    if(!this.liveAgentGrant()&&this.current?.testSettled){this.current.lease.release();this.current=undefined;this.invalidate();gateway=await this.gateway(session);}
    const view=await this.get(gateway,session,input.revisionId);
    if(input.request.agentId!==`patch-test:${view.patchDigest}`)throw new DomainError("INVALID_MESSAGE","test command revision binding mismatch");
    const assessed=await gateway.request("patch.test.assess",{revisionId:input.revisionId,request:input.request});
    this.deps.service.recordEvent(session.id,{kind:"log",level:"info",message:`Verification candidate prepared for immutable revision ${view.revision.id} in private scratch. Command execution still requires exact approval; original source is unchanged.`});
    return assessed;
   }
   case"patch.test.decide":{
    const input=Methods[method].params.parse(raw);await this.get(gateway,session,input.revisionId);
    for(const[id,approval]of this.testApprovals)if(approval.expiresAt<=Date.now())this.testApprovals.delete(id);
    if(this.testApprovals.size>=128&&!this.testApprovals.has(input.request.id))throw new DomainError("BUDGET_EXCEEDED","pending test approval limit reached");
    const result=await gateway.request("patch.test.decide",{revisionId:input.revisionId,request:input.request,shownDigest:input.shownDigest,decision:input.decision});
    this.testApprovals.delete(input.request.id);
    if(result.receipt)this.testApprovals.set(input.request.id,{revisionId:input.revisionId,requestDigest:input.shownDigest,token:result.receipt.token,expiresAt:result.receipt.expiresAt});
    return{accepted:result.receipt!==null};
   }
   case"patch.test.start":{
    const input=Methods[method].params.parse(raw);const approval=this.testApprovals.get(input.request.id);
    if(!approval||approval.expiresAt<=Date.now()||approval.revisionId!==input.revisionId||approval.requestDigest!==hash(input.request))throw new DomainError("APPROVAL_REQUIRED","approve the exact test command first");
    this.testApprovals.delete(input.request.id);if(this.current)this.current.testSettled=false;return gateway.request("patch.test.start",{revisionId:input.revisionId,request:input.request,token:approval.token});
   }
   case"patch.test.poll":return gateway.request("patch.test.poll",{});
   case"patch.test.cancel":return gateway.request("patch.test.cancel",{});
   case"patch.test.attach":{
    const input=Methods[method].params.parse(raw);await this.get(gateway,session,input.revisionId);
    await gateway.request("patch.test.attach",{revisionId:input.revisionId,actionId:input.actionId});if(this.current)this.current.testSettled=true;this.approvals.clear();
    const result=await gateway.request("patch.revision.get",{revisionId:input.revisionId});return this.save(session.id,result,"reconciled");
   }
   case"patch.prepare":case"patch.status":return gateway.request("patch.status",{});
   case"patch.list":{
    const summaries=await gateway.request("patch.revisions",{});const values=[];
    for(const summary of summaries.filter(v=>v.sessionId===session.id)){const stored=this.deps.uow.read(tx=>tx.review.get(summary.id));values.push({...summary,state:summary.state==="review_pending"&&stored?stored.state:summary.state});}return values;
   }
   case"patch.get":return this.get(gateway,session,Methods[method].params.parse(raw).revisionId);
   case"patch.content":{const input=Methods[method].params.parse(raw);await this.get(gateway,session,input.revisionId);return gateway.request("patch.content",{revisionId:input.revisionId,path:input.path,side:input.side});}
   case"patch.edit":{const input=Methods[method].params.parse(raw);this.invalidate();if(this.current)this.current.uncaptured=true;return gateway.request("patch.scratch.edit",{path:input.path,text:input.text});}
   case"patch.capture":{
    const input=Methods[method].params.parse(raw);this.invalidate();
    const old=this.deps.uow.read(tx=>tx.review.list(session.id)).filter(v=>v.revision.patchId===input.patchId).sort((a,b)=>b.revision.revision-a.revision.revision)[0];
    const view=await gateway.request("patch.capture",{id:this.deps.ids.uuid(),patchId:input.patchId,scope:input.scope,requiredTests:input.requiredTests});
    try{const mapped:ReviewComment[]=[];
    if(old){for(const comment of this.deps.uow.read(tx=>tx.review.comments(old.revision.id))){
      const file=view.revision.files.find(f=>f.path===comment.path);
      if(!file){mapped.push({...comment,id:this.deps.ids.uuid(),revisionId:view.revision.id,supersedes:comment.id,status:"outdated",blocking:true,resolution:null});continue;}
      const content=await gateway.request("patch.content",{revisionId:view.revision.id,path:comment.path,side:comment.side});
      mapped.push(remapComment(comment,this.deps.ids.uuid(),view.revision.id,content.text));
    }}
    const saved=this.save(session.id,view,"captured",tx=>{if(old&&!["applied","rolled_back"].includes(old.state))tx.review.save({...old,state:"superseded"});for(const comment of mapped)tx.review.saveComment(comment);});if(this.current)this.current.uncaptured=false;return saved;}
    catch{throw new DomainError("UNKNOWN_OUTCOME","native revision captured but review persistence failed; reconcile the patch list before another capture");}
   }
   case"patch.review.setState":{
    const input=Methods[method].params.parse(raw);const view=await this.get(gateway,session,input.revisionId);
    if(view.patchDigest!==input.expectedDigest||!["review_pending","changes_requested"].includes(view.state))throw new DomainError("STALE_BASE","review revision or state changed");
    this.approvals.clear();return this.save(session.id,{...view,state:input.state},"state");
   }
   case"patch.comments.list":{
    const input=Methods[method].params.parse(raw);await this.get(gateway,session,input.revisionId);
    const all=this.deps.uow.read(tx=>tx.review.comments(input.revisionId)).filter(c=>input.afterId===null||c.id>input.afterId);
    const comments:ReviewComment[]=[];let bytes=2;
    for(const c of all.slice(0,input.limit)){const size=Buffer.byteLength(JSON.stringify(c))+1;if(bytes+size>56*1024)break;bytes+=size;comments.push(c);}
    if(all.length>0&&comments.length===0)throw new DomainError("BUDGET_EXCEEDED","comment cannot fit the review response budget");
    return{comments,nextCursor:all.length>comments.length?comments.at(-1)?.id??null:null};
   }
   case"patch.comments.add":{
    const input=Methods[method].params.parse(raw);const view=await this.get(gateway,session,input.revisionId);
    if(!["review_pending","changes_requested"].includes(view.state))throw new DomainError("CONFLICT","comment on the current review revision");
    const content=await gateway.request("patch.content",{revisionId:input.revisionId,path:input.path,side:input.side});
    const comment=anchorComment({id:this.deps.ids.uuid(),revisionId:view.revision.id,patchId:view.revision.patchId,path:input.path,side:input.side,startLine:input.startLine,endLine:input.endLine,body:input.body,blocking:input.blocking},content.text);
    this.approvals.clear();this.save(session.id,view,"comment_added",tx=>tx.review.saveComment(comment),comment.id);return comment;
   }
   case"patch.comments.resolve":{
    const input=Methods[method].params.parse(raw);const comment=this.deps.uow.read(tx=>tx.review.comment(input.commentId));
    if(!comment||comment.revisionId!==input.expectedRevisionId)throw new DomainError("STALE_BASE","comment revision changed");
    const view=await this.get(gateway,session,comment.revisionId);
    if(!["review_pending","changes_requested"].includes(view.state))throw new DomainError("CONFLICT","resolve feedback on the current revision");
    const resolved={...comment,status:"resolved" as const,resolution:input.resolution};this.approvals.clear();this.save(session.id,view,"comment_resolved",tx=>tx.review.saveComment(resolved),comment.id);return resolved;
   }
   case"patch.assess":{
    const input=Methods[method].params.parse(raw);let view=await this.get(gateway,session,input.revisionId);
    for (const [id,approval] of this.approvals) if (approval.request.expiresAt <= Date.now()) this.approvals.delete(id);
    if (this.approvals.size >= 128) throw new DomainError("BUDGET_EXCEEDED", "pending patch approval limit reached");
    if(input.kind==="apply")this.gate(view);
    let status=await gateway.request("patch.status",{});
    if(input.kind==="rollback"&&status.state==="idle")status=await gateway.request("patch.rollback.prepare",{revisionId:view.revision.id,transactionId:this.deps.ids.uuid()});
    if(input.kind!=="apply"&&(status.state!=="recovery_required"||status.revisionId!==view.revision.id))throw new DomainError("CONFLICT","no matching patch recovery transaction");
    if(input.kind!=="apply") view=await this.get(gateway,session,input.revisionId);
    const request:PatchActionRequest={id:this.deps.ids.uuid(),sessionId:session.id,workspaceId:session.workspaceId,taskId:this.deps.ids.uuid(),agentId:"patch-review-ui",modelId:"human",mode:session.mode,policyVersion:session.policyVersion,
     revisionId:view.revision.id,patchDigest:view.patchDigest,baseManifestHash:view.revision.baseManifestHash,reviewDigest:this.reviewDigest(view),editorDigest:input.editorDigest,kind:input.kind,transactionId:status.transactionId,observedStateDigest:status.observedStateDigest,expiresAt:Date.now()+120000};
    const result=await gateway.request("patch.assess",{request});if(result.requestDigest!==hash(request))throw new DomainError("PROTOCOL_ERROR","native patch request digest mismatch");
    this.approvals.set(request.id,{request,digest:result.requestDigest,token:undefined,decided:false});
    const comments=this.deps.uow.read(tx=>tx.review.comments(view.revision.id));
    return{request,requestDigest:result.requestDigest,view,commentCount:comments.length,openBlockingCount:comments.filter(c=>c.status!=="resolved"&&(c.blocking||c.status==="outdated")).length};
   }
   case"patch.decide":{
    const input=Methods[method].params.parse(raw);const pending=this.approvals.get(input.request.id);
    if(!pending||pending.decided||pending.digest!==input.shownDigest||hash(input.request)!==pending.digest)throw new DomainError("STALE_BASE","patch approval request changed");
    const view=await this.get(gateway,session,input.request.revisionId);if(this.reviewDigest(view)!==pending.request.reviewDigest)throw new DomainError("STALE_BASE","review comments or state changed");
    const result=await gateway.request("patch.decide",{request:pending.request,shownDigest:pending.digest,decision:input.decision});pending.decided=true;pending.token=result.receipt?.token;
    if(input.decision==="deny"){this.approvals.delete(input.request.id);await this.get(gateway,session,input.request.revisionId);}
    return{accepted:result.receipt!==null};
   }
   case"patch.execute":{
    const input=Methods[method].params.parse(raw);const pending=this.approvals.get(input.request.id);
    if(!pending?.decided||!pending.token||hash(input.request)!==pending.digest||input.editorDigest!==pending.request.editorDigest)throw new DomainError("APPROVAL_REQUIRED","review exact patch and current editor state before applying");
    const view=await this.get(gateway,session,input.request.revisionId);if(input.request.kind==="apply")this.gate(view);
    if(this.reviewDigest(view)!==pending.request.reviewDigest)throw new DomainError("STALE_BASE","review changed after approval");
    this.approvals.delete(input.request.id);
    try{await gateway.request("patch.execute",{request:pending.request,token:pending.token});}
    catch(error){this.approvals.clear();throw error;}
    const result=await gateway.request("patch.revision.get",{revisionId:view.revision.id});return this.save(session.id,result,"applied");
   }
   default:throw new DomainError("INVALID_MESSAGE","unsupported patch operation");
  }
 }
 close():void{this.disposed=true;this.approvals.clear();this.testApprovals.clear();this.current?.lease.release();this.current=undefined;}
}
