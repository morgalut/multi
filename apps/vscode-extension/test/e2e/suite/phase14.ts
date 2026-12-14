/** Real VS Code/runtime/native assertions with authored inference fixtures, not model-quality evidence. */
import * as assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {join} from 'node:path';
import * as vscode from 'vscode';
import type {AgentStudioTestApi} from '../../../src/extension.js';
import {getApi} from './common.js';
import {setTimeout as delay} from 'node:timers/promises';
export function registerPhase14():void{
 suite('Agent Studio E2E — unattended scoped agent repair',function(){
  this.timeout(120000);let api:AgentStudioTestApi;
  const target=join(process.env['AS_E2E_WORKSPACE']!,'src/hello.txt');
  const unchanged=()=>assert.equal(readFileSync(target,'utf8'),'original content\n');
  const command=async(name:string,answers:readonly string[]=[])=>{api.scriptModelUi(answers);await vscode.commands.executeCommand('agentStudio.agents.'+name);};
  suiteSetup(async()=>{api=await getApi();assert.equal(api.protocolVersion(),16);await vscode.commands.executeCommand('agentStudio.setMode.code');await vscode.commands.executeCommand('agentStudio.togglePolicy');assert.equal(api.session()?.policy,'AUTO');unchanged();});
  test('Create agent opens its editable global prompt, skill, tools and processes file',async()=>{
   await command('create',['native-writer','Writer']);const doc=vscode.window.activeTextEditor?.document;assert.ok(doc);assert.equal(JSON.parse(doc.getText()).id,'native-writer');assert.ok(doc.uri.fsPath.includes('globalStorage'));assert.ok(!doc.uri.fsPath.startsWith(process.env['AS_E2E_WORKSPACE']!));unchanged();
  });
  test('denied run grant starts no background work or model call',async()=>{
   const before=api.events().filter(e=>e.payload.kind==='workflow.model_result').length;
   await command('manage',['Run an agent in the background','native-writer','Append the fixture marker to src/hello.txt.','["src/hello.txt"]','["/bin/sh","/work/tests/check.sh"]','Show every changed file diff','2 edit/test attempts','Cancel']);
   assert.equal(api.agentsState().processing,false);assert.equal(api.events().filter(e=>e.payload.kind==='workflow.model_result').length,before);unchanged();
  });
  test('one exact grant runs a failing test, repairs, then verifies the new revision asynchronously',async()=>{
   await command('manage',['Run an agent in the background','native-writer','Append the fixture marker to src/hello.txt.','["src/hello.txt"]','["/bin/sh","/work/tests/check.sh"]','Show every changed file diff','2 edit/test attempts','Start background agent']);
   assert.equal(api.agentsState().processing,true,api.modelUiMessages().join('\n'));
   api.scriptModelUi(['Keep public interfaces stable.']);await vscode.commands.executeCommand('agentStudio.projectActions','taskContext');
   assert.ok(api.modelUiMessages().some(m=>m.includes('Context v1 queued')),api.modelUiMessages().join('\n'));
   const deadline=Date.now()+60000;while(api.agentsState().processing&&Date.now()<deadline)await delay(100);
   const state=api.agentsState();assert.equal(state.processing,false,state.stage??'');assert.equal(state.proof?.state,'verified',JSON.stringify(state.proof));
   assert.deepEqual(state.proof.attempts.map(a=>a.command?.exitCode),[1,0]);assert.equal(state.proof.attempts.length,2);assert.equal(state.proof.contextVersionUsed,1);assert.equal(state.proof.contextUpdates.length,1);assert.equal(state.proof.attempts[1]!.contextVersion,1);assert.ok(api.events().some(e=>e.payload.kind==='log'&&e.payload.message.includes('agentstudio.task-context.v1:')));assert.equal(state.proof.originalApplied,false);assert.match(state.proof.attempts[1]!.command!.stdout,/repair verified/);assert.ok(state.proof.revision?.tests.every(t=>t.state==='passed'));unchanged();
   assert.equal(api.modelUiPrompts().filter(p=>p.title==='Approve one patch verification command?').length,0,'native grant, not fabricated per-step human approval');
  });
  test('proof and final diff remain available; original Apply still needs exact consent',async()=>{
   await command('manage',['Open saved execution proof']);assert.match(vscode.window.activeTextEditor!.document.getText(),/"state": "verified"/);
   await command('manage',['Review final diff']);api.scriptModelUi([]);await vscode.commands.executeCommand('agentStudio.patch.apply');unchanged();
   api.scriptModelUi(['Approve and Apply']);await vscode.commands.executeCommand('agentStudio.patch.apply');assert.match(readFileSync(target,'utf8'),/Untrusted test\/validation feedback/);
  });
 });
}
