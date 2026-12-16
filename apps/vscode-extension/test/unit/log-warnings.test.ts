import {expect,it,vi} from 'vitest';
vi.mock('vscode',()=>({}));
import {commandInputError} from '../../src/safety-command.js';
import {offerOrchestrator} from '../../src/orchestration/controls.js';
import {filePicks} from '../../src/project-files.js';

it('reports a bad command in the input box and accepts both supported forms',()=>{
 expect(commandInputError('["/bin/busybox"')).toContain('JSON argv');expect(commandInputError('')).toBeTruthy();
 expect(commandInputError('["/bin/busybox","ls"]')).toBeUndefined();expect(commandInputError('/bin/busybox sh "/work/hello.sh"')).toBeUndefined();
});
it('offers Orchestrator mode; declining changes nothing and inspection never prompts',async()=>{
 const session={mode:'CODE',status:'active'},switchMode=vi.fn(async()=>undefined),no={confirm:vi.fn(async()=>false)},yes={confirm:vi.fn(async()=>true)};
 expect(await offerOrchestrator('create',session,no,switchMode)).toBe(false);expect(switchMode).not.toHaveBeenCalled();
 expect(await offerOrchestrator('create',session,yes,switchMode)).toBe(true);expect(switchMode).toHaveBeenCalledOnce();
 expect(await offerOrchestrator('inspect',session,no,switchMode)).toBe(true);
 // A saved run is pinned to its approval's policy version, so switching back cannot revive it.
 await expect(offerOrchestrator('start',session,yes,switchMode)).rejects.toThrow('Create a new');expect(no.confirm).toHaveBeenCalledOnce();
});
it('keeps ticked files together with the Browse or New step',()=>{
 const file={choice:'file' as const},browse={choice:'browse' as const},create={choice:'new' as const};
 expect(filePicks([file,browse])).toEqual({files:[file],extra:'browse'});expect(filePicks([file,create])).toEqual({files:[file],extra:'new'});expect(filePicks([file])).toEqual({files:[file],extra:null});
});
