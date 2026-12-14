/** Host-owned folder selection. Recheck liveness after the asynchronous picker; cancellation has no effect. */
export interface ProjectSelectionState{readonly sessionId:string|null;readonly workspaceId:string;readonly busy:boolean}
export async function changeProject<T>(state:()=>ProjectSelectionState,pick:()=>Promise<T|undefined>,open:(folder:T)=>Promise<unknown>):Promise<void>{
 const before=state();if(before.busy)throw Error('Finish or cancel active work before changing projects.');
 const folder=await pick();if(folder===undefined)return;
 const after=state();if(after.busy||after.sessionId!==before.sessionId||after.workspaceId!==before.workspaceId)throw Error('The project or active work changed while choosing a folder. Choose the project again.');
 await open(folder);
}
