/** Stable-version admission for the human-invoked installer; pure, no filesystem or process port. */
function stableParts(version) {
  if(typeof version!=="string"||version.length>64||!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))throw Error("Only stable numeric major.minor.patch versions are supported; no installation performed.");
  return version.split(".").map(BigInt);
}
export function compareStableVersions(a,b) {
  const left=stableParts(a),right=stableParts(b);
  for(let index=0;index<3;index++){if(left[index]>right[index])return 1;if(left[index]<right[index])return -1;}
  return 0;
}
export function installedVersion(output,extensionId) {
  if(typeof output!=="string"||output.length>131072)throw Error("Installed-extension listing exceeded its bound.");
  const versions=output.split(/\r?\n/).map(line=>line.trim()).filter(line=>line.toLowerCase().startsWith(extensionId.toLowerCase()+"@")).map(line=>line.slice(extensionId.length+1));
  if(versions.length>1)throw Error("Ambiguous installed extension versions; inspect the active profile.");
  if(!versions.length)return null;
  stableParts(versions[0]);return versions[0];
}
export async function installOnlyNewer(candidate,ports) {
  stableParts(candidate.version);
  const read=()=>installedVersion(ports.list(),candidate.extensionId);
  const skip=current=>current!==null&&compareStableVersions(current,candidate.version)>=0;
  const first=read();
  if(skip(first))return {action:"skipped",candidateVersion:candidate.version,installedVersion:first,reason:"same or newer version already installed"};
  ports.validate();
  if(typeof ports.authorize!=="function"||await ports.authorize()!==true)throw Error("Installation was not approved; no installation performed.");
  const current=read();
  if(skip(current))return {action:"skipped",candidateVersion:candidate.version,installedVersion:current,reason:"same or newer version installed during validation"};
  if(current!==first)throw Error("Installed version changed during validation; inspect the profile before retrying.");
  ports.install();
  if(read()!==candidate.version)throw Error("Installation outcome unconfirmed; inspect the installed version. No automatic retry.");
  ports.verify();
  return {action:"installed",candidateVersion:candidate.version,installedVersion:candidate.version,verified:true};
}
