import {expect,it,vi} from 'vitest';
import {BoundedWait} from '../src/domain/bounded-wait.js';
it('removes each completed wait listener rather than accumulating reactions or abort handlers',async()=>{
 const controller=new AbortController(),add=vi.spyOn(controller.signal,'addEventListener'),remove=vi.spyOn(controller.signal,'removeEventListener'),wait=new BoundedWait(controller.signal,100,2000);
 for(let n=0;n<1000;n++)expect(await wait.run(()=>n)).toBe(n);wait.dispose();expect(add).toHaveBeenCalledTimes(1001);expect(remove).toHaveBeenCalledTimes(1001);
});
it('bounds work before another callback and consumes an unresponsive wait and its late rejection',async()=>{
 vi.useFakeTimers();try{const controller=new AbortController(),wait=new BoundedWait(controller.signal,10,1);let reject!:(error:Error)=>void,calls=0;const pending=wait.run(()=>{calls++;return new Promise((_,fail)=>{reject=fail;});});const failed=expect(pending).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});controller.abort();await vi.advanceTimersByTimeAsync(10);await failed;reject(Error('late failure'));await vi.advanceTimersByTimeAsync(0);await expect(wait.run(()=>{calls++;})).rejects.toMatchObject({code:'BUDGET_EXCEEDED'});expect(calls).toBe(1);wait.dispose();}finally{vi.useRealTimers();}
});
it('refuses a late reply after the absolute grace boundary even before a delayed timer callback',async()=>{
 vi.useFakeTimers();try{const controller=new AbortController(),wait=new BoundedWait(controller.signal,10,1);let release!:(value:number)=>void;const pending=wait.run(()=>new Promise<number>(resolve=>{release=resolve;}));const rejected=expect(pending).rejects.toMatchObject({code:'UNKNOWN_OUTCOME'});controller.abort();vi.setSystemTime(Date.now()+11);release(7);await rejected;wait.dispose();}finally{vi.useRealTimers();}
});
