import * as vscode from 'vscode';
/** Already-redacted structured records, rendered in a read-only VS Code terminal. Never executes commands. */
export function terminalLogLine(line:string):string|null{
 let row:Record<string,unknown>;try{const parsed:unknown=JSON.parse(line);if(typeof parsed!=='object'||parsed===null)return null;row=parsed as Record<string,unknown>;}catch{row={type:'log',message:line};}
 const nested=typeof row['line']==='object'&&row['line']!==null?row['line'] as Record<string,unknown>:undefined;
 const raw=typeof row['line']==='string'?row['line']:undefined,
  // The reason and its severity always follow a failed workflow state on their own line.
  failed=row['kind']!=='workflow.changed'&&row['state']==='failed'||String(row['kind']??'').endsWith('failed');
 const level=String(row['level']??nested?.['level']??(failed?'error':'info'));const color=level==='error'?31:level==='warn'?33:level==='debug'?90:row['kind']==='model.stream_finished'?32:36;
 const category=String(row['kind']??row['type']??'')+' '+String(row['action']??'');
 const categoryColor=/model/.test(category)?35:/context/.test(category)?96:/command|verification/.test(category)?94:/patch|file/.test(category)?92:/approval|decision/.test(category)?95:36;
 const label=String(row['kind']??row['type']??'event').replace(/[._]/g,' ');
 const message=String(row['message']??nested?.['message']??raw??'');
 // Strip incoming terminal controls; only this renderer emits ANSI sequences.
 // eslint-disable-next-line no-control-regex
 const clean=(value:string)=>value.replace(/[\x00-\x1f\x7f-\x9f]/g,' ').slice(0,2048)+(value.length>2048?(String(row['type']).startsWith('command.std')?' … [full output in Output → Agent Studio Isolated Command]':' … [full record in Output → Agent Studio]'):'');
 const context=['sessionId','runId','taskId','planRevisionId','revisionId','seq','state','change','phase','action','tool','decision','exitCode','code','chars','providerId','modelId','attempt','reason','source'].filter(key=>row[key]!==undefined).map(key=>key+'='+String(row[key])).join(' ');
 return `\x1b[90m${clean(String(row['ts']??''))}\x1b[0m \x1b[${color}m${level.toUpperCase()}\x1b[0m \x1b[${categoryColor}m${clean(label)}\x1b[0m ${clean(message)}${context?' \x1b[90m· '+clean(context)+'\x1b[0m':''}\r\n`;
}
export class TerminalLog implements vscode.Disposable{
 private readonly output=new vscode.EventEmitter<string>();private terminal:vscode.Terminal|undefined;private ready=false;private readonly lines:string[]=[];
 appendLine(line:string):void{const formatted=terminalLogLine(line);if(!formatted)return;this.lines.push(formatted);if(this.lines.length>1000)this.lines.shift();if(this.ready)this.output.fire(formatted);}
 show():void{
  if(!this.terminal)this.terminal=vscode.window.createTerminal({name:'Agent Studio Logs',pty:{onDidWrite:this.output.event,open:()=>{this.ready=true;this.output.fire('\x1b[36mAgent Studio · live step log (read-only)\x1b[0m\r\nShowing retained recent entries; structured records are also available in Output → Agent Studio.\r\n'+this.lines.join(''));},close:()=>{this.ready=false;this.terminal=undefined;}}});
  this.terminal.show(true);
 }
 dispose():void{this.terminal?.dispose();this.output.dispose();}
}
