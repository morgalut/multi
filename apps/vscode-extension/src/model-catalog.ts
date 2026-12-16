/** Bounded, revision-pinned cached inventory. No model inference, network probe, credentials or mutation retries. */
import { MODEL_CATALOG_PROTOCOL_VERSION, type ModelInfo, type ModelConnection, type ModelRef } from "@agent-studio/contracts";
import { RpcRequestError, type ClientResult, type RuntimeRequester } from "./rpc-client.js";
export async function listModelConnections(rpc:RuntimeRequester):Promise<ModelConnection[]> {
  if((rpc.version??0)<MODEL_CATALOG_PROTOCOL_VERSION)return rpc.request("models.connections.list",{});
  let after:string|null=null,revision:string|null=null;const rows:ModelConnection[]=[],seen=new Set<string>(),deadline=Date.now()+15000;
  for(let page=0;page<16;page++){
    const result:ClientResult<"models.connectionsPage">=await rpc.request("models.connectionsPage",{after,revision});
    if(Date.now()>deadline)throw new Error("Connection catalog time budget exceeded; refresh explicitly.");
    if(revision!==null&&revision!==result.revision)throw new Error("Connection catalog changed; refresh explicitly.");revision=result.revision;
    for(const row of result.items){if(seen.has(row.id))throw new Error("Connection catalog repeated an item.");seen.add(row.id);rows.push(row);}
    if(result.next===null)return rows;
    if(result.items.length===0||result.next===after)throw new Error("Connection catalog cursor did not advance.");after=result.next;
  }
  throw new Error("Connection catalog page budget exceeded.");
}
export async function listModelCatalog(rpc:RuntimeRequester,connectionId:string|null=null):Promise<ModelInfo[]> {
  if((rpc.version??0)<MODEL_CATALOG_PROTOCOL_VERSION){const rows=await rpc.request("models.list",{});return connectionId?rows.filter(r=>r.connectionId===connectionId):rows;}
  let after:ModelRef|null=null,revision:string|null=null;const rows:ModelInfo[]=[],seen=new Set<string>(),deadline=Date.now()+15000;
  for(let page=0;page<128;page++){
    const result:ClientResult<"models.catalogPage">=await rpc.request("models.catalogPage",{connectionId,after,revision});
    if(Date.now()>deadline)throw new Error("Model catalog time budget exceeded; refresh explicitly.");
    if(revision!==null&&revision!==result.revision)throw new Error("Model catalog changed; refresh explicitly.");revision=result.revision;
    for(const row of result.items){const key=row.connectionId+"\n"+row.modelId;if(seen.has(key)||connectionId!==null&&row.connectionId!==connectionId)throw new Error("Model catalog repeated an item or changed connection scope.");seen.add(key);rows.push(row);}
    if(rows.length>2000)throw new RpcRequestError("remote","BUDGET_EXCEEDED","Model catalog exceeds 2000 entries; select one provider connection.","models.catalogPage");
    if(result.next===null)return rows;
    if(result.items.length===0||JSON.stringify(result.next)===JSON.stringify(after))throw new Error("Model catalog cursor did not advance.");after=result.next;
  }
  throw new Error("Model catalog page budget exceeded; select one provider connection.");
}
export async function probeModelCatalog(rpc:RuntimeRequester,connectionId:string):Promise<ModelInfo[]> {
  const initial=await rpc.request("models.probe",{connectionId},45000);
  return (rpc.version??0)>=MODEL_CATALOG_PROTOCOL_VERSION?listModelCatalog(rpc,connectionId):initial;
}
