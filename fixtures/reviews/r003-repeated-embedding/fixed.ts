import type { EmbeddingProvider, EmbeddingRequest } from "./vulnerable.js";
const cancelled = () => new Error("cancelled fixture consumer");
/** Synthetic cache only; no production embedding integration is installed by this fixture. */
export class ScopedEmbeddingCache {
  private readonly cache = new Map<string, readonly number[]>();
  private readonly pending = new Map<string, Promise<readonly number[]>>();
  constructor(private readonly provider: EmbeddingProvider, readonly capacity = 4) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 64) throw Error("invalid capacity");
  }
  private key(r: EmbeddingRequest): string {
    return JSON.stringify([r.workspaceId,r.authScope,r.provider,r.modelVersion,r.dimensions,r.taskType,r.preprocessingVersion,r.normalize,r.text]);
  }
  size(): number { return this.cache.size; }
  async vector(request: EmbeddingRequest, signal: AbortSignal): Promise<number[]> {
    if (signal.aborted) throw cancelled();
    request={...request};
    const key=this.key(request), cached=this.cache.get(key);
    if (cached) { this.cache.delete(key); this.cache.set(key,cached); return [...cached]; }
    let operation=this.pending.get(key);
    if (!operation) {
      if (this.pending.size >= this.capacity) throw Error("fixture concurrency limit");
      // A follower's cancellation must never cancel a producer shared by another consumer.
      operation=this.provider.embed(request,new AbortController().signal).then(vector=>{
        if (vector.length!==request.dimensions || vector.some(v=>!Number.isFinite(v))) throw Error("invalid vector");
        const frozen=Object.freeze([...vector]);this.cache.set(key,frozen);
        while(this.cache.size>this.capacity)this.cache.delete(this.cache.keys().next().value!);
        return frozen;
      }).finally(()=>this.pending.delete(key));
      this.pending.set(key,operation);
    }
    const shared=operation;
    return new Promise<number[]>((resolve,reject)=>{
      const abort=()=>{cleanup();reject(cancelled());};
      const cleanup=()=>signal.removeEventListener("abort",abort);
      signal.addEventListener("abort",abort,{once:true});
      if(signal.aborted){abort();return;}
      shared.then(value=>{cleanup();if(!signal.aborted)resolve([...value]);},error=>{cleanup();reject(error);});
    });
  }
}
