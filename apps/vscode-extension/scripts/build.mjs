// Bundles the extension, the runtime worker and the webview client with esbuild (pinned 0.28.2).
// Usage: node scripts/build.mjs [--e2e]   (--e2e additionally bundles the E2E runner and suite into out/)
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { argv, exit, platform, arch, stderr } from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "../..");
const e2e = argv.includes("--e2e");
const native = argv.includes("--native");

/** Resolve the frozen contracts from source so the bundle does not depend on a prior contracts build. */
const alias = { "@agent-studio/contracts": resolve(repo, "packages/contracts/src/index.ts") };
const common = { bundle: true, logLevel: "warning", legalComments: "none", alias, absWorkingDir: root };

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
try {
  await Promise.all(targets.map((t) => build(t)));
} catch {
  exit(1);
}

if (native) {
  if (platform !== "linux" || arch !== "x64") {
    stderr.write("Native strict execution is packaged only for verified Linux x64 hosts.\n");
    exit(1);
  }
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
}
