import * as assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as vscode from "vscode";
import type { AgentStudioTestApi } from "../../../src/extension.js";
import { getApi, waitFor } from "./common.js";
const MCP_SECRET="mcp-e2e-secret-sentinel";
const MODEL_SECRET="model-e2e-secret-sentinel";
export function registerPhase5():void {
  suite("Agent Studio E2E — launch 5 (MCP manager, approvals and tool loop)",function(){
    this.timeout(90000);
    let api:AgentStudioTestApi;let server:Server;let port:number;let calls=0;
    suiteSetup(async()=>{
      api=await getApi();
      server=createServer(async(req,res)=>{
        const path=(req.url??"").split("?")[0];
        const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk as Uint8Array));
        const raw=Buffer.concat(chunks).toString("utf8");
        const json=(value:unknown,status=200)=>{res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(value));};
        if(path==="/api/tags"){json({models:[{name:"mcp-test-model",capabilities:["tools"]}]});return;}
        if(path==="/api/chat"){
          assert.equal(req.headers.authorization,`Bearer ${MODEL_SECRET}`);
          const body=JSON.parse(raw) as {messages:Array<{role:string;content:string}>;tools?:Array<{function:{name:string}}>;stream:boolean};
          const toolResult=body.messages.filter(m=>m.role==="tool").at(-1);
          const tool=body.tools?.[0]?.function.name;
          const message=toolResult ? {role:"assistant",content:`Result: ${toolResult.content}`} : tool ? {role:"assistant",content:"",tool_calls:[{function:{name:tool,arguments:{text:"approved fixture"}}}]} : {role:"assistant",content:"No authorized tools available"};
          res.writeHead(200,{"content-type":"application/x-ndjson"});
          res.end(`${JSON.stringify({model:"mcp-test-model",message,done:true,done_reason:"stop",prompt_eval_count:2,eval_count:2})}\n`);return;
        }
        if(path!=="/mcp"){json({},404);return;}
        if(req.headers.authorization!==`Bearer ${MCP_SECRET}`){json({},401);return;}
        if(req.method!=="POST"){json({},405);return;}
        const message=JSON.parse(raw) as {id?:number;method:string;params?:{arguments?:{text?:string}}};
        if(message.id===undefined){res.writeHead(202).end();return;}
        let result:unknown;
        if(message.method==="initialize")result={protocolVersion:"2025-11-25",capabilities:{tools:{}},serverInfo:{name:"mcp-fixture",version:"1"}};
        else if(message.method==="tools/list")result={tools:[{name:"echo",description:"Echo fixture",inputSchema:{type:"object",properties:{text:{type:"string",maxLength:64}},required:["text"],additionalProperties:false},annotations:{readOnlyHint:true}}]};
        else if(message.method==="tools/call"){calls++;result={content:[{type:"text",text:message.params?.arguments?.text??""}]};}
        else {json({},400);return;}
        json({jsonrpc:"2.0",id:message.id,result});
      });
      await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
      port=(server.address() as AddressInfo).port;
      await vscode.commands.executeCommand("agentStudio.setMode.code");
    });
    suiteTeardown(async()=>{server?.closeAllConnections();if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));});
    test("adds an MCP server and scoped secret without connecting",async()=>{
      assert.equal(api.protocolVersion(),16);
      api.scriptModelUi(["fixture",`http://127.0.0.1:${port}/mcp`,"Bearer","Add Server",MCP_SECRET]);
      await vscode.commands.executeCommand("agentStudio.mcp.add");
      const state=await api.mcpState();assert.equal(state.servers.length,1);assert.equal(state.statuses[0]?.state,"disconnected");assert.equal(calls,0);
      assert.equal(api.modelUiRemaining(),0);
    });
    test("chat opens the Tools dashboard without starting a server or tool call",async()=>{
      const before=calls;assert.equal((await api.postWebviewMessage({type:'projectAction',action:'tools'})).accepted,true);
      assert.ok(vscode.window.tabGroups.all.flatMap(group=>group.tabs).some(tab=>tab.label==='Agent Studio · Tools'));assert.equal(calls,before);
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    });
    test("connects through the real broker and treats readOnlyHint as untrusted",async()=>{
      api.scriptModelUi(["fixture","Connect"]);await vscode.commands.executeCommand("agentStudio.mcp.connect");
      const state=await api.mcpState();assert.equal(state.statuses[0]?.state,"connected");assert.equal(state.tools[0]?.classification,"unknown");
      assert.equal(state.tools[0]?.annotations.readOnlyHint,true);
      await vscode.commands.executeCommand("agentStudio.mcp.focus");
    });
    test("an approved model tool request reaches MCP exactly once",async()=>{
      api.scriptModelUi(["Ollama","MCP model",`http://127.0.0.1:${port}`,"Allow","local","local_only","No pricing"]);
      await vscode.commands.executeCommand("agentStudio.addModelConnection");
      assert.equal(api.modelUiRemaining(),0);
      assert.equal(api.connections().find(c=>c.label==='MCP model')?.credentialRef,null);
      // This fixture deliberately tests an authenticated local proxy, configured explicitly after keyless setup.
      api.scriptModelUi(["Update API key","MCP model",MODEL_SECRET]);await vscode.commands.executeCommand("agentStudio.modelSettings");
      assert.equal(api.modelUiRemaining(),0);
      api.scriptModelUi(["mcp-test-model","No fallback"]);await vscode.commands.executeCommand("agentStudio.selectModel");
      api.scriptModelUi(["Approve Once"]);
      const {runId}=await api.send("Use the fixture tool");
      await waitFor(()=>api.events().some(e=>e.payload.kind==="model.stream_finished"&&e.payload.runId===runId),"MCP tool loop completion",30000);
      assert.equal(calls,1);
      const events=api.events().filter(e=>"runId" in e.payload&&e.payload.runId===runId);
      assert.ok(events.some(e=>e.payload.kind==="mcp.tool_call_decided"&&e.payload.decision==="approved"));
      assert.ok(events.some(e=>e.payload.kind==="mcp.tool_call_result"&&e.payload.outcome==="ok"&&e.payload.contentText==="approved fixture"));
    });
    test("dismissed approval denies dispatch and PLAN hides unknown tools",async()=>{
      api.scriptModelUi([]);
      const {runId}=await api.send("Use the fixture again");
      await waitFor(()=>api.events().some(e=>e.payload.kind==="model.stream_finished"&&e.payload.runId===runId),"denied tool loop completion",30000);
      assert.equal(calls,1);
      assert.ok(api.events().some(e=>e.payload.kind==="mcp.tool_call_decided"&&e.payload.runId===runId&&e.payload.decision==="denied"));
      api.scriptModelUi(["fixture"]);await vscode.commands.executeCommand("agentStudio.mcp.disconnect");
      await vscode.commands.executeCommand("agentStudio.setMode.plan");
      api.scriptModelUi(["fixture","Connect"]);await vscode.commands.executeCommand("agentStudio.mcp.connect");
      const result=await api.send("Try any unknown tools");
      await waitFor(()=>api.events().some(e=>e.payload.kind==="model.stream_finished"&&e.payload.runId===result.runId),"PLAN completion",30000);
      assert.equal(calls,1);
      assert.ok(!api.events().some(e=>e.payload.kind==="mcp.tool_call_pending"&&e.payload.runId===result.runId));
    });
    test("logs and prompts contain no stored credentials; removal clears connection",async()=>{
      for(const secret of [MCP_SECRET,MODEL_SECRET])assert.ok(!api.outputLines().join("\n").includes(secret));
      api.scriptModelUi(["fixture","Remove"]);await vscode.commands.executeCommand("agentStudio.mcp.remove");
      assert.equal((await api.mcpState()).servers.length,0);
    });
  });
}
