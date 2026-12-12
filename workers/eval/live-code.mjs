/** Owner-supplied inference only. No credentials/network/processes/model-code eval. */
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {URL} from 'node:url';
import {tmpdir} from 'node:os';
import ts from 'typescript';
import {Buffer} from 'node:buffer';
import {performance} from 'node:perf_hooks';
import {OrchestratorModelOutput} from '../../packages/contracts/dist/index.js';
import {OrchestratorScheduler} from '../../packages/runtime/dist/workflow/orchestration/scheduler.js';
import {DomainError} from '../../packages/runtime/dist/domain/errors.js';
import {orchestrationMessages} from '../../packages/runtime/dist/models/prompt.js';
import {ScopedReadCache} from '../../packages/runtime/dist/context/read-cache.js';
const fixtureRoot=new URL('../../fixtures/evaluation/real-code/',import.meta.url);
const hash=text=>createHash('sha256').update(text).digest('hex');
const id='00000000-0000-4000-8000-000000000111';
export const LIVE_CODE_STRATEGIES=['single','sequential','parallel','escalation','shared-context','local-only'];
export const LIVE_CODE_BUDGET={maxConcurrency:2,maxPerProvider:2,maxPerResource:2,maxCalls:4,maxTokens:100000,maxCostMicroUsd:1000000,unknownCost:'reserve',unknownCostReserveMicroUsd:250000,timeoutMs:120000,maxAttempts:2,dataPolicy:'cloud_allowed'};
export function readCodeTask(){const task=JSON.parse(readFileSync(new URL('task.json',fixtureRoot),'utf8'));return {...task,files:task.files.map(path=>{const text=readFileSync(new URL(path,fixtureRoot),'utf8');return {path,text,hash:hash(text)};})};}
/** Bounded syntax interpreter, not a VM or security sandbox. Rejects all ambient authority. */
export function evaluatePureFunction(text,name,argument){
 if(Buffer.byteLength(text)>2048)throw Error('Proposal source exceeds fixed scorer bound');
 const source=ts.createSourceFile('proposal.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 if(source.parseDiagnostics.length||source.statements.length!==1)throw Error('Only one valid function is permitted');
 const fn=source.statements[0];
 if(!ts.isFunctionDeclaration(fn)||fn.asteriskToken||fn.name?.text!==name||fn.parameters.length!==1||!ts.isIdentifier(fn.parameters[0].name)||fn.parameters[0].initializer||fn.parameters[0].dotDotDotToken||fn.parameters[0].modifiers?.length||!fn.body||fn.body.statements.length!==1||!ts.isReturnStatement(fn.body.statements[0])||!fn.body.statements[0].expression||!fn.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)||fn.modifiers.some(m=>![ts.SyntaxKind.ExportKeyword].includes(m.kind)))throw Error('Only the declared exported pure function is permitted');
 const param=fn.parameters[0].name.text;if(param==='Math'||name==='clampQuantity'&&param!=='value'||name==='shippingFee'&&param!=='total')throw Error('Parameter identity differs from the declared contract');let work=0;
 const evaluate=node=>{if(++work>128)throw Error('Expression work limit');
  if(ts.isParenthesizedExpression(node))return evaluate(node.expression);
  if(ts.isNumericLiteral(node)){const value=Number(node.text);if(!Number.isFinite(value))throw Error('Nonfinite literal');return value;}
  if(ts.isIdentifier(node)&&node.text===param)return argument;
  if(ts.isPrefixUnaryExpression(node)){const value=evaluate(node.operand);if(node.operator===ts.SyntaxKind.MinusToken)return -value;if(node.operator===ts.SyntaxKind.PlusToken)return +value;throw Error('Unsupported unary operation');}
  if(ts.isConditionalExpression(node)){const condition=evaluate(node.condition),yes=evaluate(node.whenTrue),no=evaluate(node.whenFalse);return condition?yes:no;}
  if(ts.isBinaryExpression(node)){const left=evaluate(node.left),right=evaluate(node.right);switch(node.operatorToken.kind){case ts.SyntaxKind.PlusToken:return left+right;case ts.SyntaxKind.MinusToken:return left-right;case ts.SyntaxKind.AsteriskToken:return left*right;case ts.SyntaxKind.SlashToken:return left/right;case ts.SyntaxKind.GreaterThanToken:return left>right;case ts.SyntaxKind.GreaterThanEqualsToken:return left>=right;case ts.SyntaxKind.LessThanToken:return left<right;case ts.SyntaxKind.LessThanEqualsToken:return left<=right;case ts.SyntaxKind.EqualsEqualsEqualsToken:return left===right;case ts.SyntaxKind.AmpersandAmpersandToken:return left&&right;case ts.SyntaxKind.BarBarToken:return left||right;default:throw Error('Unsupported binary operation');}}
  if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&ts.isIdentifier(node.expression.expression)&&node.expression.expression.text==='Math'&&['min','max'].includes(node.expression.name.text)&&node.arguments.length>=1&&node.arguments.length<=4){const values=node.arguments.map(evaluate);return node.expression.name.text==='min'?Math.min(...values):Math.max(...values);}
  throw Error('Unsupported expression; no model code executed');
 };
 const result=evaluate(fn.body.statements[0].expression);if(typeof result!=='number'||!Number.isFinite(result))throw Error('Function must return finite numeric result');return result;
}
export function scoreCode(files){const checks=JSON.parse(readFileSync(new URL('checks.json',fixtureRoot),'utf8')).checks;const rows=checks.map(check=>{try{const file=files.find(f=>f.path===check.file);if(!file)throw Error('Missing declared file');const actual=evaluatePureFunction(file.text,check.function,check.argument);return {file:check.file,argument:check.argument,expected:check.expected,actual,passed:actual===check.expected};}catch{return {file:check.file,argument:check.argument,expected:check.expected,actual:null,passed:false};}});return {total:rows.length,passed:rows.filter(r=>r.passed).length,correct:rows.every(r=>r.passed),rows};}
/** Strictly validate before staging. Baseline defects are allowed; ambient authority is not. Returns the scratch directory. */
export function stageRealCodeTests(files){
 const declared=[{path:'quantity.ts',name:'clampQuantity'},{path:'shipping.ts',name:'shippingFee'}];
 if(!Array.isArray(files)||files.length!==declared.length||new Set(files.map(f=>f.path)).size!==declared.length||files.some(f=>!declared.some(d=>d.path===f.path)))throw Error('Only the two declared source filenames may be staged');
 if(ts.version!=='6.0.3')throw Error('Pinned TypeScript 6.0.3 required');
 const outputs=declared.map(d=>{const file=files.find(f=>f.path===d.path);evaluatePureFunction(file.text,d.name,0);const result=ts.transpileModule(file.text,{fileName:d.path,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2023,removeComments:true,sourceMap:false,noEmitHelpers:true}});if(result.diagnostics?.some(diagnostic=>diagnostic.category===ts.DiagnosticCategory.Error))throw Error('Whitelisted source could not be transpiled');return {path:d.path,text:file.text,jsPath:d.path.replace(/\.ts$/,'.mjs'),jsText:result.outputText};});
 const directory=mkdtempSync(join(tmpdir(),'agentstudio-real-code-'));
 for(const output of outputs){writeFileSync(join(directory,output.path),output.text,{mode:0o600,flag:'wx'});writeFileSync(join(directory,output.jsPath),output.jsText,{mode:0o600,flag:'wx'});}
 writeFileSync(join(directory,'behavior.test.mjs'),readFileSync(new URL('behavior.test.mjs',fixtureRoot)),{mode:0o600,flag:'wx'});return directory;
}
/** Optional local decoding constraints only; existing runtime validators retain all authority. No source labels enter this schema. */
export function localProposalSchema(packet){
 if(!packet||typeof packet!=='object'||!packet.task||!['writer','judge'].includes(packet.task.role)||!Array.isArray(packet.task.writePaths)||!Array.isArray(packet.files)||packet.files.length<1||packet.files.length>8)throw Error('Invalid scoped proposal packet');
 const paths=packet.task.writePaths;
 if(paths.length>8||new Set(paths).size!==paths.length||packet.task.role==='writer'&&!paths.length||packet.task.role==='judge'&&paths.length)throw Error('Invalid task write scope');
 const alternatives=paths.map(path=>{const files=packet.files.filter(file=>file.path===path);if(typeof path!=='string'||files.length!==1||typeof files[0].hash!=='string'||!/^[a-f0-9]{64}$/.test(files[0].hash))throw Error('Write scope has no exact file/hash');return {type:'object',additionalProperties:false,required:['path','beforeHash','text'],properties:{path:{const:path},beforeHash:{const:files[0].hash},text:{type:'string',maxLength:2048}}};});
 const writer=packet.task.role==='writer';
 return {type:'object',additionalProperties:false,required:['summary','edits','verdict'],properties:{summary:{type:'string',minLength:1,maxLength:512},edits:writer?{type:'array',minItems:1,maxItems:paths.length,items:{anyOf:alternatives}}:{type:'array',minItems:0,maxItems:0,items:{type:'object',additionalProperties:false}},verdict:writer?{const:null}:{type:'string',enum:['accept','reject']}}};
}
function makePlan(task,strategy,targets){
 const scope=task.files.map(f=>f.path);const worker=(name,paths,dependsOn=[])=>({id:name,role:'writer',dependsOn,readPaths:paths,writePaths:paths,instruction:'Fix only the declared function according to the user instruction.',priority:0,models:strategy==='escalation'&&name==='quantity'?[targets.writer,targets.secondary]:[targets.writer],maxOutputTokens:1024,maxContextBytes:4096});
 const writers=strategy==='single'?[worker('single',scope)]:[worker('quantity',[scope[0]]),worker('shipping',[scope[1]],strategy==='sequential'?['quantity']:[])];
 return {id,sessionId:id,workspaceId:'owner-real-code-evaluation',baseCommit:'a'.repeat(40),baseManifestHash:hash(JSON.stringify(task.files)),mode:'ORCHESTRATOR',policyVersion:1,executionPolicy:'AUTO',instruction:task.instruction,scope,files:task.files,tasks:[...writers,{...worker('judge',scope,writers.map(t=>t.id)),role:'judge',writePaths:[],models:[targets.judge],instruction:'Independently assess semantic correctness of both functions against the user instruction. files contains the projected proposed source; files.hash hashes that proposed text. candidateEdits.beforeHash binds the immutable original source and is expected to differ from files.hash; deterministic scheduler checks already verified original provenance. Do not reject solely for this expected difference. Reject incorrect behavior or scope violations. Return edits [] and verdict accept or reject, with a brief reason; never authorize original apply.'}],policy:{...LIVE_CODE_BUDGET},createdAt:'2026-12-10T00:00:00.000Z'};
}
export async function runLiveCodeEvaluation({targets,infer,local,strategies=LIVE_CODE_STRATEGIES}){
 if(!Array.isArray(strategies)||!strategies.length||strategies.length>LIVE_CODE_STRATEGIES.length||new Set(strategies).size!==strategies.length||strategies.some(s=>!LIVE_CODE_STRATEGIES.includes(s)))throw Error('Invalid explicit strategy subset');
 const task=readCodeTask(),baseline=scoreCode(task.files),rows=[];
 for(const strategy of strategies){
  if(strategy==='local-only'&&!local){rows.push({strategy,status:'not_run',reason:'No approved installed local model/targets supplied',budget:{...LIVE_CODE_BUDGET},paidCalls:0});continue;}
  const selected=strategy==='local-only'?local.targets:targets,plan=makePlan(task,strategy,selected);
  if(strategy==='local-only'){Object.assign(plan.policy,{dataPolicy:'local_only',maxConcurrency:1,maxPerProvider:1,maxPerResource:1});if(plan.tasks.some(t=>t.models.some(m=>m.model.dataPolicy!=='local_only'||m.model.providerKind!=='ollama'||!/^qwen3:(4b|8b)$/.test(m.model.modelId))))throw Error('Local-only evaluation requires the approved installed Ollama qwen3 models');for(const task of plan.tasks){const available=Math.min(task.maxContextBytes,...task.models.filter(target=>target.contextTokens!==null).map(target=>target.contextTokens-task.maxOutputTokens));if(available<1024)throw new DomainError('CAPABILITY_UNSUPPORTED','Pinned local context cannot retain minimum input after output reserve');task.maxContextBytes=available;if(task.role==='judge')task.instruction='Independently judge both functions against the full user instruction. files contains projected source; candidateEdits.beforeHash pins the original base. Reject incorrect semantics or scope. Return edits [] and verdict accept or reject with a brief reason.';}}
  let injected=false,paidCalls=0,inputBytes=0,sourceReads=0,peakConcurrency=0,active=0;const calls=[];const start=performance.now(),cache=new ScopedReadCache();
  for(let round=0;round<2;round++)for(const file of task.files){const load=async()=>{sourceReads++;return file;};if(strategy==='shared-context')await cache.get({workspaceId:plan.workspaceId,sessionId:id,mode:plan.mode,policy:plan.executionPolicy,policyVersion:1,modelDigest:hash('real-code-capture'),baseCommit:plan.baseCommit,snapshotDigest:hash(JSON.stringify(task.files)),scope:plan.scope,path:file.path},load,undefined,file.hash);else await load();}
  const scheduler=new OrchestratorScheduler({plan,onChange:()=>{},infer:async(input,signal)=>{
   if(strategy==='escalation'&&input.taskId==='quantity'&&!injected){injected=true;throw new DomainError('PROVIDER_UNAVAILABLE','Controlled local failure before any provider dispatch');}
   const bytes=Buffer.byteLength(JSON.stringify(input.packet)),serializedMessageBytes=Buffer.byteLength(JSON.stringify(orchestrationMessages(input.phase,plan.mode,plan.policyVersion,input.packet)));if(strategy==='local-only'&&serializedMessageBytes>input.maxContextBytes)throw new DomainError('BUDGET_EXCEEDED','Full local messages exceed the pinned input allowance; no truncation or dispatch');inputBytes+=bytes;active++;peakConcurrency=Math.max(peakConcurrency,active);const at=performance.now();paidCalls+=strategy==='local-only'?0:1;
   try{const response=await(strategy==='local-only'?local.infer:infer)(input,signal);const modelOutput=OrchestratorModelOutput.parse(JSON.parse(response.text));calls.push({taskId:input.taskId,modelId:input.target.model.modelId,inputBytes:bytes,serializedMessageBytes,latencyMs:performance.now()-at,usage:response.usage,maxContextBytes:input.maxContextBytes,maxOutputTokens:input.maxOutputTokens,modelOutput});return response;}
   catch{throw new DomainError('POLICY_DENIED','Live response failed validation or dispatch; no automatic paid retry');}finally{active--;}
  }});
  const result=await scheduler.start();const files=task.files.map(file=>{const edit=result.edits.find(e=>e.path===file.path);return {...file,text:edit?.text??file.text};});const score=result.state==='waiting_approval'?scoreCode(files):null;const writers=result.tasks.filter(t=>plan.tasks.find(spec=>spec.id===t.id)?.role==='writer');const candidateEdits=writers.filter(t=>t.state==='succeeded').flatMap(t=>t.edits);const candidateFiles=task.files.map(file=>{const edit=candidateEdits.find(e=>e.path===file.path);return {...file,text:edit?.text??file.text};});const candidateScore=writers.every(t=>t.state==='succeeded')?scoreCode(candidateFiles):null;let scratch=null;
  if(result.state==='waiting_approval'&&score?.correct)scratch=stageRealCodeTests(files);
  rows.push({strategy,status:result.state,controlledFailureBeforeDispatch:injected,budget:{...plan.policy},taskBudgets:plan.tasks.map(task=>({taskId:task.id,maxContextBytes:task.maxContextBytes,maxOutputTokens:task.maxOutputTokens,modelContextTokens:task.models.map(target=>target.contextTokens)})),paidCalls,inputBytes,sourceReads,workspaceChecks:2,peakConcurrency,latencyMs:performance.now()-start,usage:calls.map(c=>c.usage),calls,error:result.error,tasks:result.tasks,mergedEdits:result.edits,candidateEdits,candidateScore,score,scratch,proposedFiles:result.state==='waiting_approval'?files.map(f=>({path:f.path,text:f.text})):[],sourceApplied:false});
 }
 return {schemaVersion:1,profile:'One authored real-code behavior task; no general model ranking',baseline,rows,paidCalls:rows.reduce((n,r)=>n+r.paidCalls,0),sourceLabelsPassedToInference:false,productionModelRecommendation:null};
}
