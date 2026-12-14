/** Unit-only VS Code port. Never a desktop/activation test or production dependency. */
export class EventEmitter<T> {
  private listeners = new Set<(value: T) => void>();
  readonly event = (listener: (value: T) => void) => { this.listeners.add(listener); return {dispose:()=>this.listeners.delete(listener)}; };
  fire(value: T): void { for(const listener of this.listeners) listener(value); }
  dispose(): void { this.listeners.clear(); }
}
export const workspace = {
  isTrusted:true,
  workspaceFolders:[],
  onDidGrantWorkspaceTrust:()=>({dispose:()=>{}}),
  textDocuments: [],
  registerTextDocumentContentProvider: () => ({dispose:()=>{}}),
};
export const QuickPickItemKind={Separator:-1};
export const ProgressLocation={Notification:15};
export const window={showWarningMessage:async(message:string,...actions:unknown[]):Promise<string|undefined>=>{void message;void actions;return undefined;},showQuickPick:async(_items:readonly unknown[],_options:unknown):Promise<unknown>=>{void _items;void _options;return undefined;},withProgress:async<T>(_options:unknown,run:(progress:unknown,token:{isCancellationRequested:boolean})=>Promise<T>)=>run({}, {isCancellationRequested:false}),showErrorMessage:async(message:string,...actions:string[]):Promise<string|undefined>=>{void message;void actions;return undefined;}};
export const env={remoteName:undefined};
export const commands={executeCommand:async(command:string)=>{void command;return undefined;}};
export const Uri={joinPath:(base:{scheme:string;fsPath:string},...parts:string[])=>({scheme:base.scheme,fsPath:[base.fsPath,...parts].join("/")})};

export const ExtensionMode={Production:1,Development:2,Test:3};
