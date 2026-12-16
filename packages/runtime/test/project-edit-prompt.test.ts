import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Session} from '@agent-studio/contracts';
import {systemPrompt,runContextOf} from '../src/models/prompt.js';
import {RuntimeService} from '../src/application/runtime-service.js';
import {SqliteUnitOfWork} from '../src/persistence/sqlite.js';
import {fixedClock,seqIds,tempDir,type TempDir} from './helpers.js';
it('describes the real project editing workflow without claiming automatic source writes',()=>{
 for(const mode of ['CODE','ORCHESTRATOR'] as const){const text=systemPrompt(mode,7);expect(text).toContain('Propose project edits in scratch');expect(text).toContain('exact diff');expect(text).not.toContain('You cannot execute tools or change files directly');expect(runContextOf([{role:'system',content:text}])).toEqual({mode,policyVersion:7});}
 for(const mode of ['PLAN','REVIEWER'] as const)expect(systemPrompt(mode,1)).toContain('Read-only');
});

it("keeps shared capability guidance within the existing small-context envelope",()=>{for(const mode of ["CODE","ORCHESTRATOR","PLAN","REVIEWER"] as const)expect(new TextEncoder().encode(systemPrompt(mode,7)).byteLength).toBeLessThanOrEqual(240);});

describe("project locate prompt",()=>{
 let tmp:TempDir,uow:SqliteUnitOfWork,service:RuntimeService;
 beforeEach(()=>{tmp=tempDir();const ids=seqIds(41),clock=fixedClock();uow=SqliteUnitOfWork.open(tmp.db,{ids,clock});service=new RuntimeService({allowTestModels:true,uow,ids,clock});});
 afterEach(async()=>{await service.dispose();uow.close();tmp.cleanup();vi.restoreAllMocks();});
 const locatePrompt=async()=>{
  const session=await service.handle("session.create",{workspaceId:"locate-prompt",mode:"CODE",policy:"MANUAL"}) as Session;
  const gateway=(service as unknown as {gateway:{run:(...args:unknown[])=>Promise<unknown>}}).gateway;
  const run=vi.spyOn(gateway,"run").mockRejectedValue(Error("fixture stops before inference"));
  await expect(service.workflowInfer({sessionId:session.id,modelDigest:service.workflowModel(session.id).modelDigest,planRevisionId:null,taskId:null,phase:"plan",packet:{instruction:"Create a tic tac toe game",candidates:["README.md"],activePath:null,files:[]},maxOutputTokens:64,maxContextBytes:32768,projectScope:true},new AbortController().signal)).rejects.toThrow(/fixture/);
  const messages=(run.mock.calls[0]![0] as {messages:Array<{role:string;content:string}>}).messages;
  return messages.find(message=>message.role==="system"&&message.content.startsWith('Choose files for the requested change.'))!.content;
 };
 it("asks for new project-root files for a new app/game and keeps docs out unless named",async()=>{
  const text=await locatePrompt();
  expect(text).toMatch(/1-3 new root files/);expect(text).toContain("index.html");expect(text).toMatch(/Python needs a \.py file/);
  expect(text).toMatch(/Never include README, LICENSE, CHANGELOG or other docs unless the user names them/);
  for(const rule of ["untrusted","Node.js/Express.js","Never copy placeholder paths or add unrelated directories","return an empty paths array","Return paths only","This stage only locates scope."])expect(text).toContain(rule);
  expect(text).toContain("saved plan file tree");expect(text).toContain("relative to the open project root");
  expect(text).not.toContain("selecting1-8");
 });
 it("keeps the locate prompt within its pre-change byte envelope",async()=>{expect(new TextEncoder().encode(await locatePrompt()).byteLength).toBeLessThanOrEqual(1213);});
});

it('keeps available-tool guidance small and scoped without advertising host execution',()=>{for(const mode of ['CODE','ORCHESTRATOR','PLAN','REVIEWER'] as const){const text=systemPrompt(mode,7,true);expect(text).toContain('broker approvals');expect(text).not.toContain('No tool execution');expect(Buffer.byteLength(text)).toBeLessThanOrEqual(240);}});
