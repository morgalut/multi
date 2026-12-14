/** The model never receives this private gateway or receipt tokens. */
import { createHash } from "node:crypto";
import { AutonomyNativeMethods, PatchNativeMethods,canonicalJson, } from "@agent-studio/contracts";
import type { NativeSafetyConnection } from "./native-safety.js";
import { DomainError } from "../domain/errors.js";
const Methods={...PatchNativeMethods,...AutonomyNativeMethods};
type NativeMethod=keyof typeof Methods;
type NativeParams<M extends NativeMethod>=ReturnType<(typeof Methods)[M]["params"]["parse"]>;
type NativeResult<M extends NativeMethod>=ReturnType<(typeof Methods)[M]["result"]["parse"]>;
export class NativePatchGateway{
 constructor(private readonly native:Pick<NativeSafetyConnection,"request"|"close">){}
 async request<M extends NativeMethod>(method:M,params:NativeParams<M>):Promise<NativeResult<M>>{
  const spec=Methods[method];const p=spec.params.safeParse(params);if(!p.success)throw new DomainError("INVALID_MESSAGE","invalid native patch request");
  const result=spec.result.safeParse(await this.native.request(method,p.data));
  if(!result.success){this.native.close();throw new DomainError("UNKNOWN_OUTCOME","invalid native patch response; reconcile before retrying");}
  if(result.data!==null&&"revision" in result.data&&"patchDigest" in result.data&&createHash("sha256").update(canonicalJson(result.data.revision)).digest("hex")!==result.data.patchDigest){this.native.close();throw new DomainError("PROTOCOL_ERROR","immutable patch digest mismatch");}
  return result.data as NativeResult<M>;
 }
}
