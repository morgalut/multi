/** Transparent loopback-only trace for owned disposable fixtures; captures no credentials or thinking text. */
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
export async function startOllamaTrace(file){
 const rows=[];let posts=0;
 const server=createServer(async(req,res)=>{
  const controller=new globalThis.AbortController();res.on('close',()=>{if(!res.writableFinished)controller.abort();});
  try{
   if(!((req.method==='GET'&&req.url==='/api/tags')||(req.method==='POST'&&req.url==='/api/chat')))throw Error('Trace route refused');
   let body='';for await(const chunk of req){body+=chunk.toString();if(body.length>128*1024)throw Error('Trace request cap');}
   if(req.method==='POST'&&++posts>4)throw Error('Trace model call cap');
   const row={method:req.method,path:req.url,upstream:'http://127.0.0.1:11434',requestDigest:createHash('sha256').update(body).digest('hex'),request:body?JSON.parse(body):null,format:body?JSON.parse(body).format??null:null,think:body?JSON.parse(body).think??null:null,options:body?JSON.parse(body).options??null:null,status:null,text:'',finishReason:null};rows.push(row);
   const upstream=await globalThis.fetch(row.upstream+req.url,{method:req.method,headers:{'content-type':'application/json'},...(body?{body}:{}),signal:controller.signal});row.status=upstream.status;res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'application/json'});
   let bytes=0,buffer='';const decoder=new globalThis.TextDecoder();
   for await(const chunk of upstream.body){bytes+=chunk.length;if(bytes>1024*1024)throw Error('Trace response cap');buffer+=decoder.decode(chunk,{stream:true});let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{const data=JSON.parse(line);row.text+=data.message?.content??'';if(data.done)row.finishReason=data.done_reason??null;}catch{/* tags/body boundary */}}if(!res.write(chunk))await once(res,'drain');}
   res.end();
  }catch{if(!res.headersSent)res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"Bounded local trace failed"}');}
  finally{writeFileSync(file,JSON.stringify({realUpstream:true,cloudCalls:0,posts,rows},null,2)+'\n');}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {url:`http://127.0.0.1:${server.address().port}`,async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));writeFileSync(file,JSON.stringify({realUpstream:true,cloudCalls:0,posts,rows},null,2)+'\n');}};
}
