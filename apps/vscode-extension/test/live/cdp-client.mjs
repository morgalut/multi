/** Bounded CDP transport for disposable live editor/browser tests. */
import {setTimeout,clearTimeout} from 'node:timers';
export async function connectCdp(url){
 const socket=new globalThis.WebSocket(url),pending=new Map(),listeners=new Set();let id=0;
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP connection deadline')),10000);socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP connection failed'));},{once:true});});
 socket.addEventListener('message',event=>{const row=JSON.parse(String(event.data));if(row.id){const item=pending.get(row.id);if(!item)return;pending.delete(row.id);clearTimeout(item.timer);if(row.error)item.reject(Error(row.error.message));else item.resolve(row.result);}else for(const fn of listeners)fn(row);});
 socket.addEventListener('close',()=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('CDP closed'));}pending.clear();});
 return {on(fn){listeners.add(fn);return()=>listeners.delete(fn);},send(method,params={},sessionId){return new Promise((resolve,reject)=>{const requestId=++id,timer=setTimeout(()=>{pending.delete(requestId);reject(Error('CDP request deadline: '+method));},15000);pending.set(requestId,{resolve,reject,timer});socket.send(JSON.stringify({id:requestId,method,params,...(sessionId?{sessionId}:{})}));});},close(){socket.close();}};
}
export async function evaluateCdp(cdp,sessionId,contextId,expression){
 const row=await cdp.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,...(contextId?{contextId}:{})},sessionId);
 if(row.exceptionDetails)throw Error(row.exceptionDetails.text+' '+(row.exceptionDetails.exception?.description??''));return row.result?.value;
}
