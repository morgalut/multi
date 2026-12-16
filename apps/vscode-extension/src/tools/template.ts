/** Editable custom-server source, not a tool registry, permission grant or process launcher. */
export function customToolTemplate(name:string,port:number):Record<string,string>{
 if(!/^[a-z][a-z0-9-]{0,23}$/.test(name)||!Number.isInteger(port)||port<1024||port>65535)throw Error('Use a lowercase tool name and a port from1024 to65535.');
 const source=`import {createServer} from 'node:http';
import {McpServer,WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/server';
import {z} from 'zod';
const port=${port};
const listener=createServer(async(req,res)=>{
 try{
  if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)||req.url!=='/mcp'){res.writeHead(403).end();return;}
  if(req.headers.origin&&!['http://127.0.0.1:'+port,'http://localhost:'+port].includes(req.headers.origin)){res.writeHead(403).end();return;}
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>32768){res.writeHead(413).end();return;}chunks.push(chunk);}
  const server=new McpServer({name:${JSON.stringify(name)},version:'0.1.0'});
  // Replace this explicitly read-only example with your own implementation. Tool hints never grant authority.
  server.registerTool('echo',{description:'Return the supplied text',inputSchema:z.object({text:z.string().max(4096)}),annotations:{readOnlyHint:true}},async({text})=>({content:[{type:'text',text}]}));
  const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined});await server.connect(transport);
  const body=Buffer.concat(chunks),request=new Request('http://127.0.0.1:'+port+'/mcp',{method:req.method,headers:req.headers,...(body.length?{body}:{}),duplex:'half'});
  const response=await transport.handleRequest(request);res.writeHead(response.status,Object.fromEntries(response.headers));
  if(response.body)for await(const chunk of response.body)res.write(chunk);res.end();await server.close();
 }catch{if(!res.headersSent)res.writeHead(500);res.end();}
});listener.listen(port,'127.0.0.1',()=>console.log('MCP server: http://127.0.0.1:'+port+'/mcp'));
process.on('SIGTERM',()=>listener.close(()=>process.exit(0)));
`;
 return {'server.mjs':source,'package.json':JSON.stringify({name:'agentstudio-tool-'+name,private:true,type:'module',scripts:{start:'node server.mjs'},dependencies:{'@modelcontextprotocol/server':'2.4.0',zod:'4.6.7'}},null,2)+'\n','README.md':`# ${name}\n\nEdit server.mjs to implement your tools and their input schemas. The sample only echoes text.\n\nRun npm install once in this folder (review and retain its generated lockfile), then npm start in your own terminal. This starts only a loopback HTTP server. Agent Studio never installs or starts it automatically.\n\nIn Tools, enable and connect the generated disabled MCP entry. Use Configure for endpoint/auth changes; secrets belong in MCP credentials, not this source or chat. Tool classification and each mutation approval remain separate. Stop the terminal process when finished.\n\nA tool connecting to company Git must enforce its repository/branch scope and report the resulting commit. Use the GitHub MCP preset for GitHub instead of copying a CLI token.\n`};
}
