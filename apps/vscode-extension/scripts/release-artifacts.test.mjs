import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { deflateRawSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { makeAttribution } from "./attribution.mjs";
import { readZipEntries, normalizeZip, verifyReleaseEntries, crc32, RELEASE_FILES } from "./release-artifacts.mjs";
import * as releaseArtifacts from "./release-artifacts.mjs";

function fixtureZip(entries) {
  const local = [], central = []; let offset = 0;
  for (const [name, text, mode = 0o100644] of entries) {
    const data = Buffer.from(text), filename = Buffer.from(name), compressed = deflateRawSync(data), crc = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8); header.writeUInt32LE(crc, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    const index = Buffer.alloc(46); index.writeUInt32LE(0x02014b50); index.writeUInt16LE(0x031e, 4); index.writeUInt16LE(20, 6); index.writeUInt16LE(8, 10); index.writeUInt32LE(crc, 16); index.writeUInt32LE(compressed.length, 20); index.writeUInt32LE(data.length, 24); index.writeUInt16LE(filename.length, 28); index.writeUInt32LE((mode << 16) >>> 0, 38); index.writeUInt32LE(offset, 42);
    local.push(header, filename, compressed); central.push(index, filename); offset += header.length + filename.length + compressed.length;
  }
  const end = Buffer.alloc(22), directory = Buffer.concat(central); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function fixtureRelease() {
  const core = Buffer.alloc(64), shim = Buffer.alloc(64); for (const data of [core, shim]) { data.set([0x7f,69,76,70,2,1]); data.writeUInt16LE(62,18); }
  const pkg = { name: "fixture", publisher: "fixture", version: "0.1.0", license: "Apache-2.0", icon: "media/icon.png", main: "./dist/extension.js", engines: { vscode: "^1.146.0" } };
  const data = new Map(RELEASE_FILES.map(name => [name, Buffer.from("fixture") ]));
  data.set("extension/package.json", Buffer.from(JSON.stringify(pkg)));
  data.set("extension.vsixmanifest", Buffer.from('<Identity Id="fixture" Version="0.1.0" Publisher="fixture" TargetPlatform="linux-x64"/>'));
  data.set("[Content_Types].xml", Buffer.from("<Types/>"));
  data.set("extension/native/agentstudio-core", core); data.set("extension/native/agentstudio-exec-shim", shim);
  data.set("extension/native/manifest.json", Buffer.from(JSON.stringify({ target: "x86_64-unknown-linux-gnu", coreDigest: hash(core), shimDigest: hash(shim) })));
  data.set("extension/licenses/THIRD_PARTY_MANIFEST.json", Buffer.from(JSON.stringify({ schemaVersion: 1, coverage: "bundle inputs and conservative resolved Linux Cargo graph", dependencies: [{ ecosystem: "npm", name: "fixture", version: "1", license: "MIT", texts: ["LICENSE"], textSha256: hash(Buffer.from("fixture")) }] })));
  data.set("extension/licenses/THIRD_PARTY_LICENSES.txt", Buffer.from("Agent Studio bundled dependency attribution\nGenerated from pinned installed inputs; not legal approval.\n\n===== npm:fixture@1 (MIT) =====\nfixture"));
  return { pkg, entries: [...data].map(([name, bytes]) => ({ name, bytes, mode: name.includes("agentstudio-") ? 0o100700 : 0o100644 })) };
}

test("shared installed product verification rejects changed bytes, symlinks and writable native binaries",()=>{
  const root=mkdtempSync(join(tmpdir(),"agentstudio-installed-test-")),fixture=fixtureRelease();
  try{
    for(const entry of fixture.entries){if(!entry.name.startsWith("extension/"))continue;const file=join(root,entry.name.slice(10));mkdirSync(dirname(file),{recursive:true});writeFileSync(file,entry.bytes,{mode:entry.mode&0o777});}
    assert.equal(releaseArtifacts.verifyInstalledProduct(fixture.entries,root).files,15);
    const icon=join(root,"media/icon.png");writeFileSync(icon,"old icon");assert.throws(()=>releaseArtifacts.verifyInstalledProduct(fixture.entries,root),/bytes differ/);writeFileSync(icon,fixture.entries.find(e=>e.name==="extension/media/icon.png").bytes);
    const webview=join(root,"dist/webview.js");writeFileSync(webview,"changed");assert.throws(()=>releaseArtifacts.verifyInstalledProduct(fixture.entries,root),/bytes differ/);
    writeFileSync(webview,fixture.entries.find(e=>e.name==="extension/dist/webview.js").bytes);
    chmodSync(join(root,"native/agentstudio-core"),0o777);assert.throws(()=>releaseArtifacts.verifyInstalledProduct(fixture.entries,root),/permissions/);chmodSync(join(root,"native/agentstudio-core"),0o700);
    rmSync(webview);symlinkSync(join(root,"dist/extension.js"),webview);assert.throws(()=>releaseArtifacts.verifyInstalledProduct(fixture.entries,root),/regular file/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test("CRC and bounded ZIP decoding reject corruption, duplicate/traversal/symlink entries", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const valid = fixtureZip([["extension/a.txt", "hello"]]); assert.equal(readZipEntries(valid)[0].bytes.toString(), "hello");
  for (const entries of [[["../escape", "x"]], [["extension/.env", "SECRET"]], [["extension/a", "1"], ["extension/a", "2"]], [["extension/link", "target", 0o120777]]]) assert.throws(() => readZipEntries(fixtureZip(entries)));
  const corrupt = Buffer.from(valid); corrupt[40] ^= 0xff; assert.throws(() => readZipEntries(corrupt));
  assert.throws(() => readZipEntries(valid.subarray(0,valid.length-1)));
});

test("normalization fixes entry order, metadata and timestamps without changing content", () => {
  const a = fixtureZip([["extension/z", "Z"], ["extension/a", "A"]]), b = fixtureZip([["extension/a", "A"], ["extension/z", "Z"]]);
  assert.deepEqual(normalizeZip(a, 1704067200), normalizeZip(b, 1704067200));
  assert.deepEqual(readZipEntries(normalizeZip(a,1704067200)).map(e => [e.name,e.bytes.toString()]), [["extension/a","A"],["extension/z","Z"]]);
});

test("release allowlist, native target/hashes, identity and all license evidence fail closed", () => {
  const f = fixtureRelease(); assert.equal(verifyReleaseEntries(f.entries,f.pkg).files.length,RELEASE_FILES.length);
  assert.throws(() => verifyReleaseEntries([...f.entries,{name:"extension/secrets.db",bytes:Buffer.from("private"),mode:0o100600}],f.pkg));
  for (const name of ["extension/dist/worker.js", "extension/licenses/THIRD_PARTY_LICENSES.txt", "extension/native/agentstudio-core"]) assert.throws(() => verifyReleaseEntries(f.entries.filter(e=>e.name!==name),f.pkg));
  assert.throws(() => verifyReleaseEntries(f.entries.map(e=>e.name.endsWith("agentstudio-core")?{...e,bytes:Buffer.from("tamper")}:e),f.pkg));
  assert.throws(() => verifyReleaseEntries(f.entries,{...f.pkg,version:"9.9.9"}));
  for (const xml of ['<Identity Id="fixture" Version="0.1.0" Publisher="fixture" TargetPlatform="win32-x64"/><Other TargetPlatform="linux-x64"/>', '<!--<Identity Id="fixture" Version="0.1.0" Publisher="fixture" TargetPlatform="linux-x64"/>-->', '<Identity Id="fixture" Version="0.1.0" Publisher="fixture" TargetPlatform="linux-x64" TargetPlatform="win32-x64"/>']) assert.throws(()=>verifyReleaseEntries(f.entries.map(e=>e.name==="extension.vsixmanifest"?{...e,bytes:Buffer.from(xml)}:e),f.pkg));
  assert.throws(() => verifyReleaseEntries(f.entries.map(e=>e.name.endsWith("THIRD_PARTY_LICENSES.txt")?{...e,bytes:Buffer.from("tampered license notice")}:e),f.pkg));
  assert.throws(() => verifyReleaseEntries(f.entries.map(e=>e.name.endsWith("worker.js")?{...e,bytes:Buffer.from('const leaked="sk-proj-'+"A".repeat(40)+'"')}:e),f.pkg));
});

test("Cargo legacy slash preserves declared metadata, OR semantics and both license texts", () => {
  const root = mkdtempSync(join(tmpdir(), "agent-studio-attribution-"));
  try {
    const npm = join(root, "node_modules/typescript"), cargo = join(root, "legacy");
    mkdirSync(npm, {recursive:true}); mkdirSync(cargo);
    writeFileSync(join(npm,"package.json"),JSON.stringify({name:"typescript",version:"6.0.3",license:"Apache-2.0"}));
    writeFileSync(join(npm,"LICENSE"),"TypeScript license fixture\n");
    writeFileSync(join(cargo,"LICENSE-MIT"),"Complete MIT fixture\n");
    writeFileSync(join(cargo,"LICENSE-APACHE"),"Complete Apache fixture\n");
    const metadata = license => ({workspace_members:["workspace"],packages:[{id:"workspace"},{id:"legacy",name:"legacy",version:"1.0.0",license,manifest_path:join(cargo,"Cargo.toml")}],resolve:{nodes:[{id:"workspace",dependencies:["legacy"]},{id:"legacy",dependencies:[]}]}});
    const bundles = [{inputs:{"node_modules/typescript/lib/typescript.js":{}}}];
    const attribution = makeAttribution(bundles,root,metadata("MIT/Apache-2.0"));
    const dependency = attribution.manifest.dependencies.find(pkg=>pkg.ecosystem==="cargo");
    assert.equal(dependency.declaredLicense,"MIT/Apache-2.0");
    assert.equal(dependency.license,"MIT OR Apache-2.0");
    assert.deepEqual(dependency.texts,["LICENSE-APACHE","LICENSE-MIT"]);
    assert.match(attribution.text,/Complete MIT fixture\n/);
    assert.match(attribution.text,/Complete Apache fixture\n/);
    for (const license of ["Unknown-1.0", "MIT/Unknown-1.0", "MIT//Apache-2.0", "MIT/Apache-2.0 AND ISC"]) assert.throws(()=>makeAttribution(bundles,root,metadata(license)),/unreviewed dependency license/);
    writeFileSync(join(npm,"package.json"),JSON.stringify({name:"typescript",version:"6.0.3",license:"MIT/Apache-2.0"}));
    assert.throws(()=>makeAttribution(bundles,root,metadata("MIT OR Apache-2.0")),/unreviewed dependency license/);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test("installed package preserves every original field and limits installer metadata", () => {
  const original = {name:"fixture",version:"0.1.0",engines:{vscode:"^1.146.0"},activationEvents:["onStartupFinished"],contributes:{commands:[{command:"fixture.run",title:"Run"}]}};
  const verify = installed => releaseArtifacts.verifyInstalledPackage(Buffer.from(JSON.stringify(original)),Buffer.from(JSON.stringify(installed)));
  verify({...original});
  const metadata = {installedTimestamp:1796868345825,targetPlatform:"undefined",size:18220596};
  verify({...original,__metadata:metadata});
  verify({...original,__metadata:{...metadata,targetPlatform:"linux-x64"}});
  // Formatting and object-key order may change, but arrays and original values may not.
  verify({contributes:original.contributes,activationEvents:original.activationEvents,engines:original.engines,version:original.version,name:original.name,__metadata:metadata});
  for (const invalid of [null,[],{...metadata,unknown:true},{...metadata,size:-1},{...metadata,size:"18220596"},{...metadata,installedTimestamp:0},{...metadata,targetPlatform:"win32-x64"},{size:18220596}]) assert.throws(()=>verify({...original,__metadata:invalid}));
  assert.throws(()=>verify({...original,main:"./changed.js"}));
  assert.throws(()=>verify({...original,engines:{vscode:"*"}}));
  assert.throws(()=>verify({...original,contributes:{commands:[]}}));
  assert.throws(()=>verify({...original,activationEvents:["changed"]}));
  const removed = {...original}; delete removed.version; assert.throws(()=>verify(removed));
  assert.throws(()=>verify({...original,__metadata:{arbitrary:"override"}}));
  assert.throws(()=>verify({...original,__metadata:{...metadata,main:"./evil.js"}}));
});
