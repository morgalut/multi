import {it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import {customToolTemplate} from '../../src/tools/template.js';
import {ToolsAction} from '../../src/tools/dashboard.js';
import {GitBranch,reviewedPublishPrompt} from '../../src/tools/publish.js';
it('builds editable loopback MCP source with pinned dependencies and no process execution',()=>{
 const files=customToolTemplate('company-git',8787);expect(Object.keys(files).sort()).toEqual(['README.md','package.json','server.mjs']);expect(JSON.parse(files['package.json']!).dependencies['@modelcontextprotocol/server']).toBe('2.4.0');expect(files['server.mjs']).toContain("listener.listen(port,'127.0.0.1'");expect(files['server.mjs']).toContain('req.headers.origin');expect(files['server.mjs']).toContain('size>32768');expect(()=>customToolTemplate('../escape',8787)).toThrow();
});
it('allows only fixed dashboard actions, never arbitrary CLI or native RPC names',()=>{expect(ToolsAction.safeParse('github').success).toBe(true);expect(ToolsAction.safeParse('exec').success).toBe(false);expect(ToolsAction.safeParse('mcp.toolcall.decide').success).toBe(false);});
it('pins reviewed source hashes and exact repository/branch in the bounded publish request',()=>{
 const content='hello\n',input={repository:'owner/project',branch:'agent/task-1',serverName:'github',revisionId:'revision',files:[{path:'hello.txt',content,sha256:createHash('sha256').update(content).digest('hex')}]};
 expect(reviewedPublishPrompt(input)).toContain('agent/task-1');expect(reviewedPublishPrompt(input)).toContain('hello.txt');expect(()=>reviewedPublishPrompt({...input,files:[{...input.files[0]!,content:'unreviewed'}]})).toThrow(/hash/);const large='x'.repeat(9000);expect(()=>reviewedPublishPrompt({...input,files:[{path:'a.txt',content:large,sha256:createHash('sha256').update(large).digest('hex')}]})).toThrow(/too large/);expect(()=>reviewedPublishPrompt({...input,repository:'../elsewhere'})).toThrow();
 for(const branch of ['../main','-f','a.lock','a//b','a b'])expect(GitBranch.safeParse(branch).success).toBe(false);
});
