import {describe,it,expect,vi} from 'vitest';
import * as vscode from 'vscode';
import {WebviewToExtension} from '../../src/webview/messages.js';
import {handleWebviewMessage} from '../../src/webview/provider.js';
import type {AgentStudio} from '../../src/studio.js';
const id='00000000-0000-4000-8000-000000000001';
const anchor={requestId:id,sessionId:id,planRevisionId:id,planDigest:'a'.repeat(64),taskId:id,patchRevisionId:id};
describe('direct edit chat boundaries',()=>{
 it('accepts an explicit editing request but no paths, commands or injected edits',()=>{
  expect(WebviewToExtension.safeParse({type:'edit',text:'Print Hello World in hello.sh'}).success).toBe(true);
  for(const extra of [{path:'/private'},{argv:['anything']},{edits:[{path:'a',text:'overwrite'}]}])expect(WebviewToExtension.safeParse({type:'edit',text:'change',...extra}).success).toBe(false);
  expect(WebviewToExtension.safeParse({type:'edit',text:'x'.repeat(4097)}).success).toBe(false);
 });
 it('requires an exact task/plan anchor for project-changing controls',()=>{
  expect(WebviewToExtension.safeParse({type:'editAction',action:'apply',...anchor}).success).toBe(true);
  for(const value of [{type:'editAction',action:'apply'},{type:'editAction',action:'execute',...anchor},{type:'editAction',action:'apply',...anchor,path:'foreign'},{type:'editAction',action:'apply',...anchor,planRevisionId:null}])expect(WebviewToExtension.safeParse(value).success).toBe(false);
 });
 it('routes a validated request to the trusted editor command',async()=>{
  const execute=vi.spyOn(vscode.commands,'executeCommand').mockResolvedValue(undefined);
  try{await handleWebviewMessage({} as AgentStudio,{type:'edit',text:'Change greeting'});expect(execute).toHaveBeenCalledWith('agentStudio.editFiles','Change greeting');}finally{vi.restoreAllMocks();}
 });
 it('passes only a validated immutable anchor to an edit action',async()=>{
  const execute=vi.spyOn(vscode.commands,'executeCommand').mockResolvedValue(undefined);
  try{await handleWebviewMessage({} as AgentStudio,{type:'editAction',action:'apply',...anchor});expect(execute).toHaveBeenCalledWith('agentStudio.editAction',{action:'apply',...anchor});}finally{vi.restoreAllMocks();}
 });
});

it('permits explicit retained-task planning/retry without granting apply authority',()=>{
 const retained={...anchor,planRevisionId:null,planDigest:null,taskId:null,patchRevisionId:null};
 for(const action of ['plan','retry'])expect(WebviewToExtension.safeParse({type:'editAction',action,...retained}).success).toBe(true);
 expect(WebviewToExtension.safeParse({type:'editAction',action:'apply',...retained}).success).toBe(false);
});
