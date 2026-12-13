/** Local async work bounds only. Cannot preempt synchronous code or confirm remote cancellation. */
import {DomainError} from './errors.js';
export class UnsettledResponseError extends DomainError {
 constructor(){super('UNKNOWN_OUTCOME','Local wait ended without a settled reply; remote outcome and usage are unverified.');}
}
/** Each wait owns removable listeners/timers; no reactions accumulate on a shared pending promise. */
export class BoundedWait {
 private deadline:number|null=null;private used=0;private disposed=false;
 private readonly observeAbort=()=>{this.deadline??=Date.now()+this.graceMs;};
 constructor(private readonly signal:AbortSignal,private readonly graceMs:number,private readonly maxOperations:number){
  if(!Number.isSafeInteger(graceMs)||graceMs<1||graceMs>1000||!Number.isSafeInteger(maxOperations)||maxOperations<1||maxOperations>65536)throw new DomainError('INVALID_MESSAGE','Invalid local async work bounds.');
  signal.addEventListener('abort',this.observeAbort,{once:true});if(signal.aborted)this.observeAbort();
 }
 run<T>(operation:()=>T|PromiseLike<T>):Promise<T>{
  if(this.disposed)return Promise.reject(new DomainError('INVALID_TRANSITION','Bounded wait is already disposed.'));
  if(++this.used>this.maxOperations)return Promise.reject(new DomainError('BUDGET_EXCEEDED','Provider async event/work limit exceeded; no retry or fallback.'));
  return new Promise<T>((resolve,reject)=>{
   let settled=false,timer:ReturnType<typeof setTimeout>|undefined;
   const finish=(ok:boolean,value:unknown)=>{if(settled)return;if(this.deadline!==null&&Date.now()>=this.deadline){ok=false;value=new UnsettledResponseError();}settled=true;clearTimeout(timer);this.signal.removeEventListener('abort',abort);if(ok)resolve(value as T);else reject(value);};
   const abort=()=>{this.observeAbort();const remaining=this.deadline!-Date.now();if(remaining<=0)finish(false,new UnsettledResponseError());else timer??=setTimeout(()=>finish(false,new UnsettledResponseError()),remaining);};
   this.signal.addEventListener('abort',abort,{once:true});if(this.signal.aborted)abort();if(settled)return;
   try{Promise.resolve(operation()).then(value=>finish(true,value),error=>finish(false,error));}catch(error){finish(false,error);}
  });
 }
 dispose():void{this.disposed=true;this.signal.removeEventListener('abort',this.observeAbort);}
}
