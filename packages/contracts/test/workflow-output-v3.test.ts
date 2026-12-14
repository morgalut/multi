import {expect,it} from 'vitest';
import {WorkflowCodeOutputV3,WorkflowCodeOutputV2} from '../src/index.js';
it('versions content-only proposals and never accepts model-authored hashes or unknown versions',()=>{
 expect(WorkflowCodeOutputV3.parse({version:3,edits:[{path:'pong.py',text:'print("hello")\n'}],done:true}).edits).toHaveLength(1);
 expect(WorkflowCodeOutputV3.safeParse({version:3,edits:[{path:'pong.py',text:'x',beforeHash:'0'.repeat(64)}],done:true}).success).toBe(false);
 expect(WorkflowCodeOutputV3.safeParse({version:4,edits:[],done:true}).success).toBe(false);
 expect(WorkflowCodeOutputV2.safeParse({edits:[{path:'pong.py',text:'x'}],done:true}).success).toBe(false);
});
