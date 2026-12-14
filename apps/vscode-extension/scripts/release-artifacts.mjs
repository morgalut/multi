/** Node-only bounded VSIX inspection and canonical ZIP metadata. No network or process launch. */
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import process from "node:process";
import { TextDecoder, isDeepStrictEqual } from "node:util";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
const MAX_ARCHIVE = 32 * 1024 * 1024, MAX_ENTRY = 16 * 1024 * 1024, MAX_EXPANDED = 32 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const bad = reason => { throw new Error(`release verification failed: ${reason}`); };
const product = ["LICENSE.txt", "package.json", "dist/extension.js", "dist/webview.js", "dist/worker.js", "licenses/typescript-LICENSE.txt", "licenses/typescript-ThirdPartyNoticeText.txt", "licenses/THIRD_PARTY_LICENSES.txt", "licenses/THIRD_PARTY_MANIFEST.json", "native/agentstudio-core", "native/agentstudio-exec-shim", "native/manifest.json", "media/agent-studio.svg", "media/icon.png", "media/icon.svg"];
export const RELEASE_FILES = Object.freeze(["[Content_Types].xml", "extension.vsixmanifest", ...product.map(path => `extension/${path}`)].sort());
const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function safeName(name) {
  if (!name || name.length > 240 || name.startsWith("/") || name.includes("\\") || [...name].some(char => char.codePointAt(0) < 32 || char.codePointAt(0) === 127) || name.split("/").some(part => !part || part === "." || part === "..")) bad("unsafe archive path");
  if (name.split("/").some(part => /^(?:\.env(?:\..*)?|\.git|\.aws|\.codex|\.claude|node_modules|sessions|scratch|credentials?)$/i.test(part)) || /\.(?:db(?:-wal|-shm)?|pem|key|p12|pfx|log|vsix)$/i.test(name)) bad("private/development archive entry");
}
export function readZipEntries(raw) {
  const bytes = Buffer.from(raw);
  if (bytes.length < 22 || bytes.length > MAX_ARCHIVE) bad("archive size");
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  if (end < 0 || bytes.readUInt16LE(end + 20) || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6)) bad("missing/multidisk ZIP end");
  const count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), offset = bytes.readUInt32LE(end + 16);
  if (!count || count > 64 || count !== bytes.readUInt16LE(end + 8) || offset + size !== end) bad("ZIP directory bounds");
  const result = [], names = new Set(), spans = []; let pos = offset, expanded = 0;
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  for (let index = 0; index < count; index++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) bad("ZIP directory entry");
    const flags = bytes.readUInt16LE(pos + 8), method = bytes.readUInt16LE(pos + 10), crc = bytes.readUInt32LE(pos + 16), compressed = bytes.readUInt32LE(pos + 20), length = bytes.readUInt32LE(pos + 24), nameLength = bytes.readUInt16LE(pos + 28), extraLength = bytes.readUInt16LE(pos + 30), commentLength = bytes.readUInt16LE(pos + 32), mode = bytes.readUInt32LE(pos + 38) >>> 16, local = bytes.readUInt32LE(pos + 42), next = pos + 46 + nameLength + extraLength + commentLength;
    if (next > end || extraLength || commentLength || flags & ~0x0808 || ![0,8].includes(method) || length > MAX_ENTRY || compressed > MAX_ARCHIVE || (expanded += length) > MAX_EXPANDED || mode & 0o170000 && (mode & 0o170000) !== 0o100000) bad("unsupported/bounded ZIP entry");
    const name = utf8.decode(bytes.subarray(pos + 46, pos + 46 + nameLength)); safeName(name);
    if (names.has(name)) bad("duplicate archive entry"); names.add(name);
    if (local + 30 > offset || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) bad("ZIP local header");
    const localNameLength = bytes.readUInt16LE(local + 26), localExtraLength = bytes.readUInt16LE(local + 28), body = local + 30 + localNameLength + localExtraLength, bodyEnd = body + compressed;
    if (localExtraLength || bodyEnd > offset || utf8.decode(bytes.subarray(local + 30, local + 30 + localNameLength)) !== name || localNameLength !== nameLength) bad("ZIP local path/bounds");
    if (!(flags & 8) && (bytes.readUInt32LE(local + 14) !== crc || bytes.readUInt32LE(local + 18) !== compressed || bytes.readUInt32LE(local + 22) !== length)) bad("ZIP local size/CRC disagreement");
    let data;
    try { data = method === 0 ? Buffer.from(bytes.subarray(body, bodyEnd)) : inflateRawSync(bytes.subarray(body, bodyEnd), { maxOutputLength: MAX_ENTRY }); } catch { bad("invalid or unbounded compressed data"); }
    if (data.length !== length || crc32(data) !== crc) bad("ZIP content length/CRC");
    let spanEnd = bodyEnd;
    if (flags & 8) {
      const signed = spanEnd + 4 <= offset && bytes.readUInt32LE(spanEnd) === 0x08074b50;
      const descriptor = spanEnd + (signed ? 4 : 0);
      if (descriptor + 12 > offset || bytes.readUInt32LE(descriptor) !== crc || bytes.readUInt32LE(descriptor+4) !== compressed || bytes.readUInt32LE(descriptor+8) !== length) bad("invalid ZIP data descriptor");
      spanEnd = descriptor + 12;
    }
    spans.push([local, spanEnd]); result.push({ name, bytes: data, mode }); pos = next;
  }
  spans.sort((a,b) => a[0]-b[0]);
  if (pos !== end || spans[0][0] !== 0 || spans.at(-1)[1] !== offset || spans.some((span,index) => index && span[0] !== spans[index-1][1])) bad("overlapping/unaccounted ZIP entries");
  return result;
}
function dosTime(epoch) {
  if (!Number.isSafeInteger(epoch) || epoch < 315532800 || epoch > 4354819199) bad("SOURCE_DATE_EPOCH must be1980–2107 UTC seconds");
  const date = new Date(epoch * 1000);
  return { date: ((date.getUTCFullYear()-1980)<<9) | ((date.getUTCMonth()+1)<<5) | date.getUTCDate(), time: (date.getUTCHours()<<11) | (date.getUTCMinutes()<<5) | (date.getUTCSeconds()>>1) };
}
export function normalizeZip(bytes, epoch = 315532800) {
  const entries = readZipEntries(bytes).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0), stamp = dosTime(epoch), chunks = [], directory = []; let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name), data = deflateRawSync(entry.bytes, { level: 9 }), crc = crc32(entry.bytes), mode = /\/native\/agentstudio-(?:core|exec-shim)$/.test(entry.name) ? 0o100700 : entry.name.endsWith("/native/manifest.json") ? 0o100600 : 0o100644;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20,4); header.writeUInt16LE(0x0800,6); header.writeUInt16LE(8,8); header.writeUInt16LE(stamp.time,10); header.writeUInt16LE(stamp.date,12); header.writeUInt32LE(crc,14); header.writeUInt32LE(data.length,18); header.writeUInt32LE(entry.bytes.length,22); header.writeUInt16LE(name.length,26);
    const index = Buffer.alloc(46); index.writeUInt32LE(0x02014b50); index.writeUInt16LE(0x031e,4); index.writeUInt16LE(20,6); index.writeUInt16LE(0x0800,8); index.writeUInt16LE(8,10); index.writeUInt16LE(stamp.time,12); index.writeUInt16LE(stamp.date,14); index.writeUInt32LE(crc,16); index.writeUInt32LE(data.length,20); index.writeUInt32LE(entry.bytes.length,24); index.writeUInt16LE(name.length,28); index.writeUInt32LE((mode<<16)>>>0,38); index.writeUInt32LE(offset,42);
    chunks.push(header,name,data); directory.push(index,name); offset += header.length + name.length + data.length;
  }
  const index = Buffer.concat(directory), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10); end.writeUInt32LE(index.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...chunks,index,end]);
}
function parseJson(entry) { try { return JSON.parse(entry.bytes.toString("utf8")); } catch { return bad("invalid packaged JSON"); } }
export function verifyInstalledProduct(entries,installed) {
  const root=lstatSync(installed);
  if(!root.isDirectory()||root.isSymbolicLink())bad("installed extension root must be a regular directory");
  let files=0;const seen=new Set();
  for(const entry of entries){
    if(!entry.name.startsWith("extension/"))continue;
    if(!RELEASE_FILES.includes(entry.name))bad("unexpected installed product path");
    if(seen.has(entry.name))bad("duplicate installed product entry");seen.add(entry.name);
    const relative=entry.name.slice(10),path=join(installed,relative),stat=lstatSync(path);
    if(!stat.isFile()||stat.isSymbolicLink())bad("installed product must be a regular file");
    if(relative==="package.json"?stat.size>Math.min(MAX_ENTRY,entry.bytes.length*2+65536):stat.size!==entry.bytes.length)bad(`installed bytes differ: ${relative}`);
    const bytes=readFileSync(path);
    if(relative==="package.json")verifyInstalledPackage(entry.bytes,bytes);
    else if(!bytes.equals(entry.bytes))bad(`installed bytes differ: ${relative}`);
    if(/^native\/agentstudio-(?:core|exec-shim)$/.test(relative)&&((stat.mode&0o022)!==0||(stat.mode&0o100)===0))bad("installed native binary permissions");
    files++;
  }
  if(files!==product.length)bad("incomplete installed product");
  return {files};
}
export function verifyInstalledPackage(packagedBytes, installedBytes) {
  const original = parseJson({ bytes: packagedBytes }), installed = parseJson({ bytes: installedBytes });
  if (!original || !installed || Array.isArray(original) || Array.isArray(installed) || typeof original !== "object" || typeof installed !== "object" || Object.hasOwn(original,"__metadata")) bad("unexpected package manifest shape/embedded installer metadata");
  const { __metadata: metadata, ...product } = installed;
  if (!isDeepStrictEqual(original, product)) bad("installed package fields differ from archive");
  if (Object.hasOwn(installed,"__metadata")) {
    // Observed fresh local VSIX install on VS Code 1.147.0. Other schemas require review.
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || !isDeepStrictEqual(Object.keys(metadata).sort(),["installedTimestamp","size","targetPlatform"]) || !Number.isSafeInteger(metadata.installedTimestamp) || metadata.installedTimestamp <= 0 || !Number.isSafeInteger(metadata.size) || metadata.size <= 0 || metadata.size > MAX_EXPANDED || !["undefined","linux-x64"].includes(metadata.targetPlatform)) bad("unknown/invalid installer metadata");
  }
}
export function verifyReleaseEntries(entries, expectedPackage) {
  const byName = new Map();
  for (const entry of entries) { safeName(entry.name); if (byName.has(entry.name)) bad("duplicate release file"); byName.set(entry.name,entry); }
  if (entries.length !== RELEASE_FILES.length || RELEASE_FILES.some(name => !byName.has(name))) bad("release file allowlist differs");
  const pkg = parseJson(byName.get("extension/package.json")), native = parseJson(byName.get("extension/native/manifest.json")), attribution = parseJson(byName.get("extension/licenses/THIRD_PARTY_MANIFEST.json"));
  if (["name","publisher","version","license","main","icon"].some(key => pkg[key] !== expectedPackage[key]) || pkg.main !== "./dist/extension.js" || pkg.license !== "Apache-2.0" || pkg.engines?.vscode !== expectedPackage.engines?.vscode) bad("extension identity/engine/license differs from source");
  const metadata = byName.get("extension.vsixmanifest").bytes.toString("utf8");
  if (/<!--|<!DOCTYPE|<!\[CDATA\[/i.test(metadata)) bad("unsupported VSIX metadata markup");
  const identities = [...metadata.matchAll(/<Identity\b([^<>]*?)\s*\/>/g)];
  if (identities.length !== 1) bad("VSIX identity element missing/ambiguous");
  const attributes = [...identities[0][1].matchAll(/([A-Za-z]+)="([^"<>]*)"/g)], fields = new Map(attributes.map(match=>[match[1],match[2]]));
  if (fields.size !== attributes.length) bad("duplicate VSIX identity attribute");
  for (const [field,value] of [["Id",pkg.name],["Version",pkg.version],["Publisher",pkg.publisher],["TargetPlatform","linux-x64"]]) if (fields.get(field) !== value) bad("VSIX platform/identity metadata mismatch");
  if (native.target !== "x86_64-unknown-linux-gnu" || !/^[a-f0-9]{64}$/.test(native.coreDigest) || !/^[a-f0-9]{64}$/.test(native.shimDigest)) bad("native manifest identity/target");
  for (const [name,key] of [["agentstudio-core","coreDigest"],["agentstudio-exec-shim","shimDigest"]]) {
    const entry = byName.get(`extension/native/${name}`), data = entry.bytes;
    if (sha(data) !== native[key] || data.length < 64 || !data.subarray(0,6).equals(Buffer.from([0x7f,69,76,70,2,1])) || data.readUInt16LE(18) !== 62 || (entry.mode & 0o022) || !(entry.mode & 0o100)) bad("native binary digest/ELF/mode mismatch");
  }
  if (attribution.schemaVersion !== 1 || attribution.coverage !== "bundle inputs and conservative resolved Linux Cargo graph" || !Array.isArray(attribution.dependencies) || !attribution.dependencies.length || attribution.dependencies.some(dep => !dep.name || !dep.version || !dep.license || !Array.isArray(dep.texts) || !dep.texts.length || !/^[a-f0-9]{64}$/.test(dep.textSha256))) bad("complete JS/native attribution evidence missing");
  let licenseBody = byName.get("extension/licenses/THIRD_PARTY_LICENSES.txt").bytes.toString("utf8");
  const introduction = "Agent Studio bundled dependency attribution\nGenerated from pinned installed inputs; not legal approval.\n\n";
  if (!licenseBody.startsWith(introduction)) bad("attribution text header");
  licenseBody = licenseBody.slice(introduction.length);
  const headers = attribution.dependencies.map(dep => {
    if (!["npm", "cargo"].includes(dep.ecosystem) || !/^[A-Za-z0-9@/_+.-]{1,200}$/.test(dep.name) || !/^[A-Za-z0-9.+_-]{1,128}$/.test(dep.version) || !/^[A-Za-z0-9 .+()_-]{1,256}$/.test(dep.license)) bad("attribution identity");
    return `===== ${dep.ecosystem}:${dep.name}@${dep.version} (${dep.license}) =====\n`;
  });
  for (let index = 0; index < headers.length; index++) {
    if (!licenseBody.startsWith(headers[index])) bad("attribution text identity/order");
    licenseBody = licenseBody.slice(headers[index].length);
    const next = index + 1 < headers.length ? licenseBody.indexOf(`\n${headers[index+1]}`) : licenseBody.length;
    if (next < 0 || sha(licenseBody.slice(0,next)) !== attribution.dependencies[index].textSha256) bad("attribution text digest");
    licenseBody = index + 1 < headers.length ? licenseBody.slice(next + 1) : "";
  }
  const token = /(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})/;
  for (const entry of entries) {
    if (!entry.bytes.length) bad("empty release file");
    if (/\.(?:js|json|txt|xml|vsixmanifest|svg)$/.test(entry.name)) {
      const text = entry.bytes.toString("utf8");
      if (token.test(text) || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{32,}?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)) bad("credential-like material in packaged text");
    }
  }
  return { schemaVersion: 1, target: "linux-x64", extensionId: `${pkg.publisher}.${pkg.name}`, version: pkg.version, native, files: entries.map(entry => ({ path: entry.name, bytes: entry.bytes.length, sha256: sha(entry.bytes) })).sort((a,b) => a.path < b.path ? -1 : 1) };
}
export function verifyVsix(vsix, appRoot) {
  const stat = lstatSync(vsix);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 22 || stat.size > MAX_ARCHIVE) bad("VSIX must be a bounded regular file");
  const entries = readZipEntries(readFileSync(vsix)), pkg = JSON.parse(readFileSync(join(appRoot,"package.json"),"utf8")), manifest = verifyReleaseEntries(entries,pkg);
  for (const entry of entries) if (entry.name.startsWith("extension/")) {
    const relative = entry.name.slice(10), path = join(appRoot,relative === "LICENSE.txt" ? "LICENSE" : relative);
    if (!existsSync(path) || !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || !readFileSync(path).equals(entry.bytes)) bad("packaged bytes differ from current build source");
  }
  return { ...manifest, vsixSha256: sha(readFileSync(vsix)) };
}
export function writeReleaseEvidence(vsix, appRoot, epoch) {
  const manifest = { ...verifyVsix(vsix,appRoot), sourceDateEpoch: epoch, compressionToolchain: { node: process.versions.node, zlib: process.versions.zlib } };
  for (const path of [`${vsix}.manifest.json`,`${vsix}.sha256`]) if (existsSync(path) && lstatSync(path).isSymbolicLink()) bad("refusing symlink release evidence");
  writeFileSync(`${vsix}.manifest.json`,JSON.stringify(manifest,null,2)+"\n",{ mode:0o600 }); writeFileSync(`${vsix}.sha256`,`${manifest.vsixSha256}  ${vsix.split(/[\\/]/).at(-1)}\n`,{ mode:0o600 });
  return manifest;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)),".."), vsix = resolve(process.argv[2] ?? join(appRoot,"agent-studio-vscode-linux-x64.vsix"));
  try { const result = verifyVsix(vsix,appRoot); process.stdout.write(JSON.stringify({ target:result.target,files:result.files.length,vsixSha256:result.vsixSha256 })+"\n"); }
  catch(error) { process.stderr.write(`${error instanceof Error ? error.message : "release verification failed"}\n`); process.exitCode=1; }
}
