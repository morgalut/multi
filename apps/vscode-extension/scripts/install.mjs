/** Human-invoked developer installer. No downloads, forced reinstall, downgrade or automatic editor restart. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import { readZipEntries, verifyVsix, verifyInstalledProduct } from "./release-artifacts.mjs";

export { compareStableVersions, installedVersion, installOnlyNewer } from "./install-version.mjs";
import { installOnlyNewer } from "./install-version.mjs";
import { createVsCodeCli } from "./install-smoke.mjs";

function main() {
  if(process.platform!=="linux"||process.arch!=="x64")throw Error("This candidate supports installation on local Linux x64 only.");
  if(process.argv.length>3)throw Error("Usage: node scripts/install.mjs [reviewed.vsix]");
  const app=resolve(dirname(fileURLToPath(import.meta.url)),".."),pkg=JSON.parse(readFileSync(join(app,"package.json"),"utf8"));
  const extensionId=`${pkg.publisher}.${pkg.name}`,vsix=resolve(process.argv[2]??join(app,"agent-studio-vscode-linux-x64.vsix"));
  const code=createVsCodeCli(process.env.VSCODE_CLI??"code");
  let temporary,archive,entries,packageSha256;
  try {
    const result=installOnlyNewer({extensionId,version:pkg.version},{
      list:()=>code("--list-extensions","--show-versions"),
      validate:()=>{
        const verified=verifyVsix(vsix,app),bytes=readFileSync(vsix);
        packageSha256=createHash("sha256").update(bytes).digest("hex");
        if(packageSha256!==verified.vsixSha256)throw Error("Candidate changed during validation; no installation performed.");
        entries=readZipEntries(bytes);temporary=mkdtempSync(join(tmpdir(),"agent-studio-update-"));archive=join(temporary,"reviewed.vsix");
        writeFileSync(archive,bytes,{flag:"wx",mode:0o600});
      },
      install:()=>{code("--install-extension",archive);},
      verify:()=>{
        const installed=code("--locate-extension",extensionId).trim();
        if(!isAbsolute(installed)||/[\r\n]/.test(installed))throw Error("Cannot locate a unique installed extension directory.");
        verifyInstalledProduct(entries,installed);
      },
    });
    process.stdout.write(JSON.stringify({...result,extensionId,activationVerified:false,...(result.action==="installed"?{packageSha256,reloadRequired:true}:{})})+"\n");
    if(result.action==="installed")process.stdout.write("Reload the VS Code window once to activate the new build. The activity-bar icon is unchanged.\n");
  }finally{if(temporary)rmSync(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{main();}catch(error){process.stderr.write(`[install] ${error instanceof Error?error.message:"Installation failed"}\n`);process.exitCode=1;}
}
