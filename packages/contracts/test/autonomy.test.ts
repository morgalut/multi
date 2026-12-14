import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {AutonomyGrant,AgentTemplate,AgentArgv,canonicalJson} from '../src/index.js';
const fixture=JSON.parse(readFileSync(new URL('../../../fixtures/security/autonomy-grant-v16.json',import.meta.url),'utf8'));
describe('scoped autonomous grant v16',()=>{
 it('matches the native canonical digest without changing old wire maps',()=>{const grant=AutonomyGrant.parse(fixture.grant);expect(createHash('sha256').update(canonicalJson(grant)).digest('hex')).toBe(fixture.digest);});
 it('rejects unlimited attempts, unknown fields, duplicate/escaping scopes and shell command strings',()=>{
  for(const changed of [{maxAttempts:0},{maxAttempts:4},{allowAll:true},{scope:['../escape']},{scope:['.git/config']},{scope:['a','a']},{argv:['/bin/sh','-c','echo bad']}])expect(AutonomyGrant.safeParse({...fixture.grant,...changed}).success).toBe(false);
  expect(AgentArgv.safeParse(['/bin/sh','/work/tests/check.sh']).success).toBe(true);
 });
 it('treats templates as a finite versioned data contract',()=>{expect(AgentTemplate.safeParse({version:1,id:'writer',name:'Writer',role:'writer',prompt:'Task',skill:'Skill',tools:['project_context','propose_edits','verify'],processes:[{name:'Test',argv:['/bin/sh','/work/test.sh']}]}).success).toBe(true);});
});
