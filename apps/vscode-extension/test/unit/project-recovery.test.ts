import {it,expect} from 'vitest';
import {projectRecovery} from '../../src/project-recovery.js';
it('explains missing Git separately from dirty files and binary/isolation failures',()=>{
 expect(projectRecovery('workspace must be a clean local Git repository')).toMatchObject({git:true,title:'Local Git setup is needed'});
 expect(projectRecovery('working tree bytes differ from the committed base')).toMatchObject({git:true,title:'Review the local Git baseline'});
 expect(projectRecovery('binary tracked content is unsupported')).toMatchObject({git:false});expect(projectRecovery('strict sandbox profile is unavailable')).toMatchObject({git:false});
});
it('offers retained-task planning without treating unknown failures as setup authority',()=>{expect(projectRecovery('random provider failure')).toBeUndefined();expect(projectRecovery('working tree bytes differ')?.detail).toContain('continue planning');});

it('explains untracked content and staged changes without requiring remote sign-in',()=>{
 const untracked=projectRecovery('STALE_BASE: untracked workspace content is not ignored by committed rules');
 expect(untracked).toMatchObject({git:true,title:'Review untracked project files'});
 expect(untracked?.detail).toContain('committed .gitignore');
 expect(untracked?.detail).toContain('Do not commit credentials');
 const staged=projectRecovery('STALE_BASE: Git index differs from the committed base');
 expect(staged).toMatchObject({git:true,title:'Review staged project changes'});
 expect(staged?.detail).toContain('Staged Changes');
 for(const recovery of [untracked,staged]){expect(recovery?.detail).toContain('No GitHub login');expect(recovery?.detail).toContain('request remains');}
});

it('distinguishes executable binary and private material from unchanged images',()=>{expect(projectRecovery('POLICY_DENIED: executable binary content is unsupported')).toMatchObject({git:false,title:'Executable binary assets are unsupported'});expect(projectRecovery('POLICY_DENIED: private key content is excluded by snapshot policy')).toMatchObject({git:false,title:'Project snapshot excludes private content'});});
