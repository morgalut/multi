import {expect,it} from 'vitest';
import {ProjectEditRuntimeMethods,PROJECT_EDIT_PROTOCOL_VERSION,DirectEditRuntimeMethods} from '../src/index.js';
const input={sessionId:'00000000-0000-4000-8000-000000000001',expectedModelDigest:'a'.repeat(64),instruction:'Fix the greeting',candidates:['src/main.ts'],activePath:null};
it('adds bounded project discovery without changing v14 or accepting source/commands',()=>{
 expect(PROJECT_EDIT_PROTOCOL_VERSION).toBe(15);expect(Object.hasOwn(DirectEditRuntimeMethods,'workflow.edit.locate')).toBe(false);
 const m=ProjectEditRuntimeMethods['workflow.edit.locate'];expect(m.params.parse(input)).toEqual(input);
 for(const bad of [{...input,argv:['anything']},{...input,candidates:['../private']},{...input,candidates:Array(257).fill('a.ts')},{...input,activePath:'foreign.ts'}])expect(m.params.safeParse(bad).success).toBe(false);
 for(const paths of [[],['../a.ts'],Array(9).fill('a.ts'),['a.ts','a.ts']])expect(m.result.safeParse({paths}).success).toBe(false);
 expect(m.result.safeParse({paths:['hello.sh']}).success).toBe(true);
});
