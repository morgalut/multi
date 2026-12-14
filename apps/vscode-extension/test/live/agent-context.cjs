/* global require, exports, process, setTimeout */
/* eslint-disable @typescript-eslint/no-require-imports -- VS Code test runner loads CommonJS modules. */
/** Explicit local-only VS Code experiment. Requires a running keyless Ollama qwen3:4b. */
const vscode=require('vscode'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
exports.run=async()=>{
 const report={test:'running task context with real local inference and native test',model:'qwen3:4b',cloudCalls:0,checks:[],startedAt:new Date().toISOString()};
 const check=(name,value)=>{assert.ok(value,name);report.checks.push(name);};
 try{
  const api=await vscode.extensions.getExtension('agent-studio-dev.agent-studio-vscode').activate();await api.whenStarted();check('protocol v16 ready',api.protocolVersion()===16&&api.runtimeStatus().status==='ready');
  api.scriptModelUi(['Connect local Ollama (no API key)','Live task context',process.env.AS_CONTEXT_ENDPOINT??'http://127.0.0.1:11434','Allow']);await vscode.commands.executeCommand('agentStudio.modelSettings');
  api.scriptModelUi(['Browse local models','Live task context','Use qwen3:4b']);await vscode.commands.executeCommand('agentStudio.modelSettings');check('real local model without fallback or API key',api.binding()?.providerKind==='ollama'&&api.binding()?.modelId==='qwen3:4b'&&!api.binding()?.fallback);
  await vscode.commands.executeCommand('agentStudio.setMode.code');await vscode.commands.executeCommand('agentStudio.togglePolicy');
  api.scriptModelUi(['context-writer','Writer']);await vscode.commands.executeCommand('agentStudio.agents.create');
  const template=vscode.window.activeTextEditor.document,config=JSON.parse(template.getText());config.prompt='Implement the exact requested shell program. Follow the latest numbered user context in plan.steps. Return a complete bounded JSON edit. /no_think';
  const edit=new vscode.WorkspaceEdit();edit.replace(template.uri,new vscode.Range(template.positionAt(0),template.positionAt(template.getText().length)),JSON.stringify(config,null,2)+'\n');assert.ok(await vscode.workspace.applyEdit(edit));assert.ok(await template.save());
  api.scriptModelUi(['Run an agent in the background','context-writer','Create main.sh containing exactly two lines: #!/bin/sh then printf \'First\\n\'. No other text. /no_think','["main.sh"]','["/bin/sh","/work/tests/check.sh"]','Show every changed file diff','3 edit/test attempts','Start background agent']);await vscode.commands.executeCommand('agentStudio.agents.manage');
  check('agent starts asynchronously',api.agentsState().processing);
  api.scriptModelUi(['Updated requirement: main.sh must instead print exactly Context integrated followed by a newline. Use exactly two lines: #!/bin/sh then printf \'Context integrated\\n\'. Follow this latest requirement. /no_think']);await vscode.commands.executeCommand('agentStudio.projectActions','taskContext');
  check('context accepted during execution',api.modelUiMessages().some(m=>m.includes('Context v1 queued')));
  const deadline=Date.now()+160000;while(api.agentsState().processing&&Date.now()<deadline)await delay(100);
  const state=api.agentsState();report.proof=state.proof;report.messages=api.modelUiMessages();
  check('finite task completed',!state.processing);check('actual native command verified context-aware candidate',state.proof?.state==='verified');check('completed model request included context v1',state.proof.contextVersionUsed===1&&state.proof.contextUpdates.length===1);
  check('native stdout records successful assertion',state.proof.attempts.at(-1).command.exitCode===0&&state.proof.attempts.at(-1).command.stdout==='context verified\n');check('original source remains untouched',!fs.existsSync(path.join(process.env.AS_CONTEXT_WORKSPACE,'main.sh')));
  const models=api.events().filter(e=>e.payload.kind==='workflow.model_result');check('only real local coding inference recorded',models.length>0&&models.every(e=>e.payload.model.providerKind==='ollama'&&e.payload.phase==='code'));report.status='passed';
 }catch(error){report.status='failed';report.error=error.message;throw error;}
 finally{report.finishedAt=new Date().toISOString();fs.writeFileSync(process.env.AS_CONTEXT_EVIDENCE,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});}
};
