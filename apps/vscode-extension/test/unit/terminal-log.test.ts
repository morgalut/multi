import {expect,it} from 'vitest';
import {terminalLogLine} from '../../src/terminal-log.js';
it('uses severity colors and strips incoming terminal escapes from redacted records',()=>{
 const text=terminalLogLine(JSON.stringify({ts:'now',type:'log',level:'error',message:'failed\u001b[2J\nnext'}));
 expect(text).toContain('\u001b[31m');expect(text).not.toContain('\u001b[2J');expect(text).toContain('failed [2J next');
});
it('shows streaming progress and trace identities for every lifecycle step',()=>{
 expect(terminalLogLine(JSON.stringify({kind:'model.text_delta',chars:12}))).toContain('chars=12');expect(terminalLogLine(JSON.stringify({kind:'model.stream_finished',sessionId:'session',runId:'run'}))).toContain('sessionId=session runId=run');
});
