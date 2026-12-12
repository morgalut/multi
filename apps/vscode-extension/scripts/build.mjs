// Bundles the extension, the runtime worker and the webview client with esbuild (pinned 0.28.2).
// Usage: node scripts/build.mjs [--e2e] [--native] [--release]
// --release includes native builds, generated attribution, canonical VSIX and integrity evidence.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { argv, env, exit, platform, arch, stderr, stdout } from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { makeAttribution } from "./attribution.mjs";
import { normalizeZip, verifyVsix, writeReleaseEvidence } from "./release-artifacts.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "../..");
const e2e = argv.includes("--e2e");
const release = argv.includes("--release");
const native = argv.includes("--native") || release;
if (argv.slice(2).some(flag => !["--e2e", "--native", "--release"].includes(flag))) throw new Error("unknown build option");
if (native && (platform !== "linux" || arch !== "x64")) {
  stderr.write("Native strict execution is packaged only for verified Linux x64 hosts.\n");
  exit(1);
}
const epoch = Number(env.SOURCE_DATE_EPOCH ?? 315532800);
if (!Number.isSafeInteger(epoch) || epoch < 315532800 || epoch > 4354819199) throw new Error("invalid SOURCE_DATE_EPOCH");

/** Resolve the frozen contracts from source so the bundle does not depend on a prior contracts build. */
const alias = { "@agent-studio/contracts": resolve(repo, "packages/contracts/src/index.ts") };
const common = { bundle: true, metafile: true, logLevel: "warning", legalComments: "none", alias, absWorkingDir: root };

const targets = [
  {
    ...common,
    entryPoints: [resolve(root, "src/extension.ts")],
    outfile: resolve(root, "dist/extension.js"),
    format: "cjs",
    platform: "node",
    target: "node24",
    external: ["vscode"],
  },
  {
    ...common,
    entryPoints: [resolve(repo, "packages/runtime/src/worker/main.ts")],
    outfile: resolve(root, "dist/worker.js"),
    format: "cjs",
    platform: "node",
    target: "node24",
    external: ["node:sqlite"],
  },
  {
    ...common,
    entryPoints: [resolve(root, "src/webview/client/main.ts")],
    outfile: resolve(root, "dist/webview.js"),
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
  },
];

if (e2e) {
  targets.push(
    {
      ...common,
      entryPoints: [resolve(root, "test/e2e/run.ts")],
      outfile: resolve(root, "out/e2e/run.js"),
      format: "cjs",
      platform: "node",
      target: "node22",
      external: ["@vscode/test-electron"],
    },
    {
      ...common,
      entryPoints: [resolve(root, "test/e2e/suite/index.ts")],
      outfile: resolve(root, "out/e2e/suite/index.js"),
      format: "cjs",
      platform: "node",
      target: "node24",
      external: ["vscode", "mocha"],
    },
  );
}

rmSync(resolve(root, "dist"), { recursive: true, force: true });
if (e2e) rmSync(resolve(root, "out"), { recursive: true, force: true });
const metafiles = [];
try {
  // Serialize the large TypeScript worker bundle with the other targets to bound peak memory.
  for (const target of targets) {
    const result = await build(target);
    if (metafiles.length < 3) metafiles.push(result.metafile);
  }
} catch {
  exit(1);
}

let cargoMetadata;
if (native) {
  const crate = resolve(repo, "crates/native-core");
  execFileSync("cargo", ["build", "--locked", "--release", "--offline", "--manifest-path", join(crate, "Cargo.toml"), "--bin", "agentstudio-core", "--bin", "agentstudio-exec-shim"], { cwd: repo, stdio: "inherit" });
  execFileSync("cargo", ["rustc", "--locked", "--release", "--offline", "--manifest-path", join(crate, "Cargo.toml"), "--bin", "agentstudio-exec-shim", "--", "-C", "target-feature=+crt-static"], { cwd: repo, stdio: "inherit" });
  const out = resolve(root, "native");
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const entries = [
    [resolve(repo, "target/release/agentstudio-core"), resolve(out, "agentstudio-core")],
    [resolve(repo, "target/release/agentstudio-exec-shim"), resolve(out, "agentstudio-exec-shim")],
  ];
  const digests = {};
  for (const [source, destination] of entries) {
    if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) throw new Error(`refusing to replace symlink: ${destination}`);
    copyFileSync(source, destination);
    chmodSync(destination, 0o700);
    digests[destination.endsWith("agentstudio-core") ? "coreDigest" : "shimDigest"] = createHash("sha256").update(readFileSync(destination)).digest("hex");
  }
  const manifest = resolve(out, "manifest.json");
  if (existsSync(manifest) && lstatSync(manifest).isSymbolicLink()) throw new Error(`refusing to replace symlink: ${manifest}`);
  writeFileSync(manifest, `${JSON.stringify({ target: "x86_64-unknown-linux-gnu", ...digests })}\n`, { mode: 0o600 });
  cargoMetadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--offline", "--format-version", "1", "--filter-platform", "x86_64-unknown-linux-gnu", "--manifest-path", join(crate, "Cargo.toml")], { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
}

const attribution = makeAttribution(metafiles, root, cargoMetadata);
for (const [name, contents] of [["THIRD_PARTY_LICENSES.txt", attribution.text], ["THIRD_PARTY_MANIFEST.json", JSON.stringify(attribution.manifest, null, 2) + "\n"]]) {
  const destination = join(root, "licenses", name);
  if (existsSync(destination) && lstatSync(destination).isSymbolicLink()) throw new Error("refusing attribution symlink");
  writeFileSync(destination, contents, { mode: 0o644 });
}
if (release) {
  const vsix = join(root, "agent-studio-vscode-linux-x64.vsix");
  if (existsSync(vsix) && lstatSync(vsix).isSymbolicLink()) throw new Error("refusing VSIX symlink");
  execFileSync(join(root, "node_modules/.bin/vsce"), ["package", "--target", "linux-x64", "--no-dependencies", "--allow-missing-repository", "--out", vsix], { cwd: root, stdio: "inherit" });
  verifyVsix(vsix, root);
  writeFileSync(vsix, normalizeZip(readFileSync(vsix), epoch));
  const evidence = writeReleaseEvidence(vsix, root, epoch);
  stdout.write(`Verified ${evidence.files.length} release entries; sha256=${evidence.vsixSha256}\n`);
}
