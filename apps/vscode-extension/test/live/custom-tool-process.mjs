/** Test-only launcher of reviewed generated source, in a disposable directory; no product launch bypass. */
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
export async function startCustomTool(source,{root,tmp}){
 const req=createRequire(path.join(root,'package.json'));
 const file=path.join(tmp,'custom-tool-bundled.cjs');
 await req('esbuild').build({stdin:{contents:source,resolveDir:root,sourcefile:'generated-server.mjs'},outfile:file,bundle:true,platform:'node',format:'cjs',nodePaths:[path.resolve(root,'../../packages/runtime/node_modules'),path.join(root,'node_modules')]});
 const log=fs.openSync(path.join(tmp,'custom-tool-process.log'),'w'),child=spawn('/usr/bin/node',[file],{env:{PATH:'/usr/bin:/bin'},stdio:['ignore',log,log]});fs.closeSync(log);
 return {pid:child.pid,async close(){if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),delay(3000)]);}if(child.exitCode===null)child.kill('SIGKILL');}};
}
