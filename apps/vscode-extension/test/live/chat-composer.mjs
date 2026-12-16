import {connectCdp,evaluateCdp} from './cdp-client.mjs';
import {wait} from './normal-editor.mjs';
export async function webviewContext(port,predicate){
 let version;await wait(async()=>{try{version=await(await globalThis.fetch(`http://127.0.0.1:${port}/json/version`)).json();return !!version.webSocketDebuggerUrl;}catch{return false;}},'editor CDP',20000);
 const cdp=await connectCdp(version.webSocketDebuggerUrl),contexts=[];cdp.on(row=>{if(row.method==='Runtime.executionContextCreated')contexts.push({sessionId:row.sessionId,contextId:row.params.context.id});});
 const attached=new Set();
 const attach=async()=>{const targets=(await cdp.send('Target.getTargets')).targetInfos;if(targets.length>128)throw Error('Browser target budget exceeded');for(const target of targets.filter(t=>['page','iframe','webview'].includes(t.type)&&!attached.has(t.targetId))){attached.add(target.targetId);try{const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});await cdp.send('Runtime.enable',{},sessionId);}catch{/* unrelated target */}}};
 await attach();
 let found;await wait(async()=>{await attach();for(const context of contexts){try{if(await evaluateCdp(cdp,context.sessionId,context.contextId,predicate)){found=context;return true;}}catch{/* stale context */}}return false;},'actual Agent Studio composer',15000);
 return {cdp,...found,evaluate:expression=>evaluateCdp(cdp,found.sessionId,found.contextId,expression)};
}

export const composer=port=>webviewContext(port,"!!(document.querySelector('.edit-mode-button')&&document.querySelector('textarea'))");
