import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it,vi} from 'vitest';
vi.mock('vscode',()=>({}));
import {AgentTemplates} from '../../src/agents/templates.js';
import {validateSecret} from '../../src/credentials.js';
import {projectRecovery} from '../../src/project-recovery.js';
import {Redactor} from '../../src/redaction.js';
import {terminalLogLine} from '../../src/terminal-log.js';
import {needsNewFiles} from '../../src/workflow/editor.js';

it('keeps working agents usable when one definition is broken',async()=>{
 const root=await mkdtemp(join(tmpdir(),'as-agents-'));
 try{
  await writeFile(join(root,'broken.json'),'{"id":"broken",}');const templates=new AgentTemplates(root);
  expect(await templates.list()).toEqual([]);expect(templates.invalid).toMatchObject([{name:'broken.json',reason:'it is not valid JSON'}]);
 }finally{await rm(root,{recursive:true,force:true});}
});
it('refuses a key the runtime would reject before replacing the saved one',()=>{
 expect(validateSecret('abc def')).toContain('space');expect(validateSecret('abc​def')).toBeDefined();expect(validateSecret('sk-fixture_123')).toBeUndefined();
});
it('reports a sandbox failure as isolation, not Git',()=>{
 expect(projectRecovery('review requires a trusted clean local snapshot and verified isolation. user namespaces are unavailable')?.git).toBe(false);
 expect(projectRecovery('review requires a trusted clean local snapshot. working tree bytes differ')?.git).toBe(true);
});
it('redacts quoted and separate-argument secrets without breaking the record',()=>{
 const redactor=new Redactor(),record=redactor.redactValue({message:'{"password":"hunter2hunter2"}',argv:['x','--password=hunter2hunter2'],password:'hunter2hunter2',ok:'plain'});
 expect(JSON.stringify(record)).not.toContain('hunter2');expect(record).toMatchObject({ok:'plain'});
});
it('keeps yellow for warnings and never drops an unreadable line',()=>{
 expect(terminalLogLine(JSON.stringify({type:'workflow.decision',level:'info',message:'approved'}))).not.toMatch(/\[(?:33|93)m/);
 expect(terminalLogLine('not json')).toContain('not json');
});
it('looks for new files only when feedback asks for them',()=>{
 for(const text of ['Split this','move it to a separate file','extract the helper','use two modules','all file need by in oop'])expect(needsNewFiles(text)).toBe(true);
 expect(needsNewFiles('Rename the variable')).toBe(false);
});
