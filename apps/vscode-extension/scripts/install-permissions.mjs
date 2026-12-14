/** Installation-only consent; host capabilities and operation approvals remain separate. */
import { accessSync, constants, readFileSync } from "node:fs";
export function hostRequirements() {
  const executables=["/usr/bin/git","/usr/bin/bwrap","/usr/bin/busybox","/usr/bin/systemd-run"].map(path=>{try{accessSync(path,constants.X_OK);return {path,available:true};}catch{return {path,available:false};}});
  const namespaceChecks=["/proc/sys/kernel/unprivileged_userns_clone","/proc/sys/user/max_user_namespaces"].map(path=>{try{const text=readFileSync(path,"utf8").trim();return {path,enabled:/^\d+$/.test(text)?BigInt(text)>0n:null};}catch{return {path,enabled:null};}});
  return {executables,namespaceChecks,isolationVerified:false,setup:"Missing OS prerequisites require a separate administrator action. This installer changes no OS permissions; runtime isolation is verified before each command."};
}
export function installationPermission(candidate,packageSha256,requirements=hostRequirements()) {
  if(!/^[a-z0-9][a-z0-9.-]{1,127}$/i.test(candidate.extensionId)||!/^\d+\.\d+\.\d+$/.test(candidate.version)||!/^([a-f0-9]{64})$/.test(packageSha256))throw Error("Invalid installation permission scope.");
  return {schemaVersion:1,permission:"install_extension",extensionId:candidate.extensionId,version:candidate.version,packageSha256,allows:["Install this exact extension and its native helpers in the selected VS Code profile"],laterApprovals:["Workspace trust","Model credentials and allowed network hosts","Scoped commands and MCP actions","Exact source revision application"],requirements};
}
export async function requestInstallationPermission(plan,{approvedHash,interactive,ask}) {
  if(approvedHash!==undefined){if(approvedHash!==plan.packageSha256)throw Error("Approved package hash does not match the verified package; no installation performed.");return true;}
  if(!interactive)throw Error(`Explicit installation permission required. Review the printed permission request, then run in a terminal or pass --approve-install=${plan.packageSha256}.`);
  return await ask(`Install ${plan.extensionId} ${plan.version}? Type INSTALL ${plan.version} to grant this installation only: `)===`INSTALL ${plan.version}`;
}
