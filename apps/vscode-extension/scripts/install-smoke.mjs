// Fresh-profile install smoke test for the packaged dev VSIX (Linux x64).
// Usage: node scripts/install-smoke.mjs [path/to.vsix]   (run `pnpm run package` first; `pnpm run test:install` does both)
//
// Installs the VSIX into a disposable VS Code profile (fresh --user-data-dir and --extensions-dir under a new
// mkdtemp directory), checks `--list-extensions --show-versions`, verifies that the installed native core and shim
// match the SHA-256 digests in the installed native/manifest.json (and the packaged build's manifest), checks
// their permissions against the runtime adapter's rules, then deletes the temporary directories.
// The VS Code CLI is taken from $VSCODE_CLI, else a cached @vscode/test-electron download in .vscode-test/,
// else the system install at /usr/share/code/bin/code. Nothing is downloaded.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { argv, env, exit, stderr, stdout, platform, arch } from "node:process";
import { fileURLToPath } from "node:url";
import { readZipEntries, verifyVsix, verifyInstalledPackage } from "./release-artifacts.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "../..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const extensionId = `${pkg.publisher}.${pkg.name}`;
const vsix = resolve(argv[2] ?? join(root, "agent-studio-vscode-linux-x64.vsix"));

function log(message) {
  stdout.write(`[install-smoke] ${message}\n`);
}

class SmokeFailure extends Error {}

/** Throws so the temporary profile is still removed; the top level reports and exits non-zero. */
function fail(message) {
  throw new SmokeFailure(message);
}

function report(error) {
  const detail = error && typeof error === "object" && "stderr" in error && error.stderr ? `\n${String(error.stderr)}` : "";
  stderr.write(`[install-smoke] FAIL: ${error instanceof Error ? error.message : String(error)}${detail}\n`);
  exit(1);
}

function findCli() {
  if (env.VSCODE_CLI) return { cli: env.VSCODE_CLI, source: "$VSCODE_CLI" };
  for (const base of [join(root, ".vscode-test"), join(repo, ".vscode-test")]) {
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base).sort().reverse()) {
      const candidate = join(base, entry, "bin", "code");
      if (entry.startsWith("vscode-linux-x64") && existsSync(candidate)) return { cli: candidate, source: "cached .vscode-test" };
    }
  }
  if (existsSync("/usr/share/code/bin/code")) return { cli: "/usr/share/code/bin/code", source: "system install" };
  return undefined;
}

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

if (!existsSync(vsix)) report(new SmokeFailure(`VSIX not found: ${vsix} (run \`pnpm --filter agent-studio-vscode run package\` first)`));
if (platform !== "linux" || arch !== "x64") report(new SmokeFailure("install smoke is supported only on Linux x64"));
try { verifyVsix(vsix, root); } catch (error) { report(error); }
const packaged = readZipEntries(readFileSync(vsix));
const found = findCli();
if (!found) report(new SmokeFailure("no VS Code CLI found: set VSCODE_CLI, or install VS Code; this script does not download one"));
const { cli, source } = found;

// Never let the CLI forward to an already running VS Code window (e.g. when started from its terminal).
const cliEnv = { ...env };
for (const key of Object.keys(cliEnv)) if (key.startsWith("VSCODE_") || key === "ELECTRON_RUN_AS_NODE") delete cliEnv[key];

const tmp = mkdtempSync(join(tmpdir(), "agent-studio-install-"));
const userData = join(tmp, "user-data");
const extensionsDir = join(tmp, "extensions");
const profile = ["--user-data-dir", userData, "--extensions-dir", extensionsDir];
const code = (...args) => execFileSync(cli, [...profile, ...args], { env: cliEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });

let failure;
try {
  log(`vsix=${vsix} sha256=${sha256(vsix)}`);
  log(`cli=${cli} (${source}) version=${code("--version").split("\n")[0]}`);
  log(`profile=${tmp}`);

  const listedBefore = code("--list-extensions").split("\n").filter(Boolean);
  if (listedBefore.length !== 0) fail(`fresh profile is not empty: ${JSON.stringify(listedBefore)}`);

  const installOut = code("--install-extension", vsix, "--force");
  log(`install: ${installOut.trim().replace(/\n/g, " | ")}`);

  const listed = code("--list-extensions", "--show-versions").split("\n").filter(Boolean);
  log(`--list-extensions --show-versions: ${JSON.stringify(listed)}`);
  const expected = `${extensionId}@${pkg.version}`;
  if (!listed.includes(expected)) fail(`expected ${expected} in the installed extension list`);

  const dirs = readdirSync(extensionsDir).filter((d) => d.startsWith(`${extensionId}-${pkg.version}`));
  if (dirs.length !== 1) fail(`expected one installed directory for ${extensionId}, found ${JSON.stringify(dirs)}`);
  const installed = join(extensionsDir, dirs[0]);
  log(`installed at ${installed}`);
  if (lstatSync(installed).isSymbolicLink()) fail("installed extension directory is a symlink");
  for (const entry of packaged) {
    if (!entry.name.startsWith("extension/")) continue;
    const path = join(installed, entry.name.slice(10));
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) fail(`installed product is not a regular file: ${entry.name}`);
    const bytes = readFileSync(path);
    if (entry.name === "extension/package.json") verifyInstalledPackage(entry.bytes, bytes);
    else if (!bytes.equals(entry.bytes)) fail(`installed bytes differ: ${entry.name}`);
  }
  log("installed product bytes match; package fields match with validated installer metadata");

  const manifestPath = join(installed, "native", "manifest.json");
  if (!existsSync(manifestPath)) fail("installed extension has no native/manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.target !== "x86_64-unknown-linux-gnu") fail(`unexpected native target ${manifest.target}`);
  const built = join(root, "native", "manifest.json");
  if (existsSync(built) && readFileSync(built, "utf8") !== readFileSync(manifestPath, "utf8")) {
    fail("installed native/manifest.json differs from the packaged build's manifest");
  }

  for (const [name, key] of [["agentstudio-core", "coreDigest"], ["agentstudio-exec-shim", "shimDigest"]]) {
    const path = join(installed, "native", name);
    const st = lstatSync(path);
    if (!st.isFile() || st.isSymbolicLink()) fail(`${name} is not a regular file`);
    const digest = sha256(path);
    const mode = (st.mode & 0o777).toString(8).padStart(3, "0");
    log(`${name}: sha256=${digest} manifest=${manifest[key]} mode=${mode}`);
    if (digest !== manifest[key]) fail(`${name} SHA-256 does not match native/manifest.json ${key}`);
    // Same rule as packages/runtime/src/adapters/native-safety.ts verifyBinary(), plus owner-executable.
    if ((st.mode & 0o022) !== 0) fail(`${name} is group- or world-writable (mode ${mode})`);
    if ((st.mode & 0o100) === 0) fail(`${name} is not executable by its owner (mode ${mode})`);
  }
  code("--uninstall-extension", extensionId);
  if (code("--list-extensions").split("\n").filter(Boolean).length !== 0) fail("extension remains listed after uninstall");
  log("uninstall: extension list is empty");
} catch (e) {
  failure = e;
} finally {
  rmSync(tmp, { recursive: true, force: true });
  log(`removed ${tmp}: ${!existsSync(tmp)}`);
}
if (failure !== undefined) report(failure);
log("PASS");
