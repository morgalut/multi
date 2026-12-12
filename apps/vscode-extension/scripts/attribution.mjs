/** Deterministic attribution from actual JS bundle inputs and the resolved Linux Cargo graph.
 * SPDX/text checks are engineering coverage checks, not legal approval of distribution.
 */
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const permitted = new Set(["MIT", "ISC", "Apache-2.0", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "Unlicense", "CC0-1.0", "Zlib", "BSL-1.0", "Unicode-3.0", "LLVM-exception"]);
function licenseExpression(value, ecosystem) {
  if (typeof value !== "string" || !value.length || value.length > 256) throw new Error("dependency license metadata is missing");
  // Cargo's legacy slash separator means OR (Rust Style Guide, metadata conventions).
  // Only simple Cargo identifier lists qualify; preserve the declaration separately.
  const normalized = ecosystem === "cargo" && /^[A-Za-z0-9.+-]+(?:\s*\/\s*[A-Za-z0-9.+-]+)+$/.test(value)
    ? value.split(/\s*\/\s*/).join(" OR ") : value;
  const tokens = normalized.match(/[A-Za-z0-9.+-]+|[()]/g) ?? [];
  if (!tokens.length || tokens.join("") !== normalized.replace(/\s/g, "") || tokens.some(token => !permitted.has(token) && !["AND", "OR", "WITH", "(", ")"].includes(token))) throw new Error(`unreviewed dependency license expression: ${value}`);
  return normalized;
}
function textsAt(root, explicit) {
  const names = readdirSync(root).filter(name => /^(licen[sc]e|notice)([._-].*)?$/i.test(name) || /^thirdpartynotice.*$/i.test(name));
  if (explicit) {
    const full = resolve(root, explicit);
    if (dirname(full) !== resolve(root)) throw new Error("license_file must be in its package root for this release profile");
    names.push(explicit);
  }
  const files = [...new Set(names)].sort(); let bytes = 0;
  const texts = [];
  for (const name of files) {
    const path = join(root, name), stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    if (stat.size > 2 * 1024 * 1024 || (bytes += stat.size) > 4 * 1024 * 1024) throw new Error("dependency license text exceeds attribution bound");
    texts.push({ name, text: readFileSync(path, "utf8") });
  }
  if (!texts.length) throw new Error("dependency has no root license/notice text; review required before packaging");
  return texts;
}
function npmPackage(path) {
  let directory = dirname(path);
  while (directory !== dirname(directory)) {
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      const value = JSON.parse(readFileSync(manifest, "utf8"));
      if (typeof value.name === "string" && typeof value.version === "string") return { root: directory, name: value.name, version: value.version, license: value.license };
    }
    directory = dirname(directory);
  }
  throw new Error("bundle input has no package identity");
}
export function makeAttribution(metafiles, appRoot, cargoMetadata) {
  const packages = new Map();
  for (const metadata of metafiles) for (const input of Object.keys(metadata.inputs)) {
    const path = resolve(appRoot, input);
    if (!path.split(/[\\/]/).includes("node_modules")) continue;
    const pkg = npmPackage(path); packages.set(`npm:${pkg.name}@${pkg.version}`, { ...pkg, ecosystem: "npm" });
  }
  if (cargoMetadata) {
    const byId = new Map(cargoMetadata.packages.map(pkg => [pkg.id, pkg]));
    const nodes = new Map(cargoMetadata.resolve.nodes.map(node => [node.id, node]));
    const visited = new Set(), pending = [...cargoMetadata.workspace_members];
    while (pending.length) {
      const id = pending.pop(); if (visited.has(id)) continue; visited.add(id);
      const pkg = byId.get(id), node = nodes.get(id);
      if (!pkg || !node) throw new Error("incomplete Cargo attribution graph");
      pending.push(...node.dependencies);
      if (cargoMetadata.workspace_members.includes(id)) continue;
      packages.set(`cargo:${pkg.name}@${pkg.version}`, { ecosystem: "cargo", name: pkg.name, version: pkg.version, license: pkg.license, root: dirname(pkg.manifest_path), explicit: pkg.license_file });
    }
  }
  const dependencies = [], blocks = []; let total = 0;
  for (const [id, pkg] of [...packages].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const license = licenseExpression(pkg.license, pkg.ecosystem), texts = textsAt(pkg.root, pkg.explicit);
    const body = texts.map(file => `--- ${file.name} ---\n${file.text.replace(/\r\n/g, "\n").trimEnd()}\n`).join("\n");
    total += Buffer.byteLength(body); if (total > 8 * 1024 * 1024) throw new Error("aggregate attribution exceeds8MiB");
    dependencies.push({ ecosystem: pkg.ecosystem, name: pkg.name, version: pkg.version, license, declaredLicense: pkg.license, texts: texts.map(file => file.name), textSha256: sha(body) });
    blocks.push(`===== ${id} (${license}) =====\n${body}`);
  }
  if (!dependencies.some(pkg => pkg.ecosystem === "npm" && pkg.name === "typescript")) throw new Error("bundled TypeScript parser attribution was not found");
  return { manifest: { schemaVersion: 1, coverage: cargoMetadata ? "bundle inputs and conservative resolved Linux Cargo graph" : "bundle inputs only; native graph pending --native build", dependencies }, text: "Agent Studio bundled dependency attribution\nGenerated from pinned installed inputs; not legal approval.\n\n" + blocks.join("\n") };
}
