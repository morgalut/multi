import {it,expect} from 'vitest';
import {projectRecovery} from '../../src/project-recovery.js';
it('explains missing Git separately from dirty files and binary/isolation failures',()=>{
 expect(projectRecovery('workspace must be a clean local Git repository')).toMatchObject({git:true,title:'Local Git setup is needed'});
 expect(projectRecovery('working tree bytes differ from the committed base')).toMatchObject({git:true,title:'Review the local Git baseline'});
 expect(projectRecovery('binary tracked content is unsupported')).toMatchObject({git:false});expect(projectRecovery('strict sandbox profile is unavailable')).toMatchObject({git:false});
});
it('offers retained-task planning without treating unknown failures as setup authority',()=>{expect(projectRecovery('random provider failure')).toBeUndefined();expect(projectRecovery('working tree bytes differ')?.detail).toContain('continue planning');});
