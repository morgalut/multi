/** Fixed developer verification plans. Never a model/tool execution surface. */
import { join } from "node:path";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
export const CI_PHASES = Object.freeze(["checks", "release", "desktop"]);
export function requireSupportedHost(host) {
  if (host.platform !== "linux" || host.arch !== "x64") throw new Error("CI execution requires Linux x64; other platforms are not verified");
}
export function ciEnvironment(source) {
  const result = {};
  for (const name of ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TMP", "TEMP", "CARGO_HOME", "RUSTUP_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"]) if (source[name] !== undefined) result[name] = source[name];
  return { ...result, CI: "true", CARGO_BUILD_JOBS: "1", SOURCE_DATE_EPOCH: "315532800", npm_config_offline: "true", AGENTSTUDIO_NATIVE_MCP: "1", AGENTSTUDIO_NATIVE_PATCH: "1" };
}
/** Hash bounded public build/review inputs; never traverse profiles, credentials or build output. */
export function sourceFingerprint(root) {
  const skipped = new Set(["node_modules","dist","out","target","native",".git",".claude",".codex",".aws",".vscode-test","scratch","sessions"]);
  const generated = new Set(["THIRD_PARTY_LICENSES.txt","THIRD_PARTY_MANIFEST.json"]);
  const files=[]; let total=0;
  function visit(relative) {
    const name=relative.split("/").at(-1);
    if (skipped.has(name) || generated.has(name) || /^\.env(?:\.|$)/i.test(name) || /\.vsix(?:\..*)?$/i.test(name) || /\.(?:pem|key|p12|pfx|db|log)$/i.test(name)) return;
    const path=join(root,relative); if (!existsSync(path)) return;
    const stat=lstatSync(path);
    if(stat.isSymbolicLink()) throw new Error("source fingerprint refuses symlink inputs");
    if(stat.isDirectory()) { for(const child of readdirSync(path).sort()) visit(`${relative}/${child}`); return; }
    if (!stat.isFile() || !(name === "LICENSE" || /\.(?:ts|mts|mjs|rs|json|toml|lock|ya?ml|md|sh|txt|html|css|svg)$/.test(name))) return;
    if (stat.size>16*1024*1024 || (total+=stat.size)>64*1024*1024 || files.length>=4096) throw new Error("source fingerprint bounds exceeded");
    files.push({path:relative,sha256:createHash("sha256").update(readFileSync(path)).digest("hex")});
  }
  for(const relative of ["apps","crates","packages","protocols","fixtures","scripts","tests","workers","docs",".github","AGENTS.md","DESIGN.md","LICENSE","package.json","pnpm-lock.yaml","pnpm-workspace.yaml","Cargo.toml","Cargo.lock","rust-toolchain.toml","eslint.config.mjs","tsconfig.json","tsconfig.base.json"]) visit(relative);
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {algorithm:"sha256-public-input-path-and-content-v1",fileCount:files.length,bytes:total,sha256:createHash("sha256").update(JSON.stringify(files)).digest("hex")};
}
export function buildCiPlan(phase, root, nodePath) {
  if (!CI_PHASES.includes(phase)) throw new Error("unknown CI phase");
  const app = join(root,"apps/vscode-extension");
  const groups={"contracts-unit":"Contract validation","runtime-unit":"Runtime unit suites including orchestrator","extension-unit":"Extension UI, consent and replay unit suites","runtime-integration":"Runtime ↔ native/protocol layer integration","extension-integration":"Extension ↔ bundled-worker layer integration","desktop-e2e":"Real editor workflows including orchestration","install-uninstall":"Package install and uninstall","release-regressions":"Release artifact validation","ci-regressions":"Developer process lifecycle","report-regressions":"Persistent result reporting","budget-regressions":"Inference budget contracts","real-code-regressions":"Authored real-code evaluator","rust-unit":"Native default unit and conformance suites"};
  const step = (id, command, args, cwd = root) => Object.freeze({id,group:groups[id]??(id.startsWith("release-")?"Release reproducibility and content":"Toolchain, build and static checks"),command,args:Object.freeze(args),cwd});
  const node = (id, script, args = [], cwd = root) => step(id,nodePath,[script,...args],cwd);
  const preflight = [step("pnpm-version","pnpm",["--version"]),step("rustc-version","rustc",["--version"]),step("cargo-version","cargo",["--version"])];
  const plans = {
    checks: [
      step("workspace-build","pnpm",["-r","--workspace-concurrency=1","run","build"]),
      step("typecheck","pnpm",["-r","--workspace-concurrency=1","run","typecheck"]),
      step("lint","pnpm",["lint"]),
      step("contracts-unit","pnpm",["--filter","@agent-studio/contracts","run","test"]),
      step("runtime-unit","pnpm",["--filter","@agent-studio/runtime","run","test"]),
      step("extension-unit","pnpm",["--filter","agent-studio-vscode","run","test"]),
      node("release-regressions","apps/vscode-extension/scripts/release-artifacts.test.mjs"),
      node("install-regressions","apps/vscode-extension/scripts/install.test.mjs"),
      node("ci-regressions","scripts/ci.test.mjs"),
      node("report-regressions","scripts/ci-report.test.mjs"),
      node("budget-regressions","packages/runtime/test/live/api-test-budget.test.mjs"),
      node("real-code-regressions","packages/runtime/test/live/evaluation-real-code.test.mjs"),
      step("rust-format","cargo",["fmt","--all","--","--check"]),
      step("rust-clippy","cargo",["clippy","--workspace","--all-targets","--locked","--offline","--","-D","warnings"]),
      step("rust-unit","cargo",["test","--workspace","--locked","--offline"]),
    ],
    release: [node("release-first","apps/vscode-extension/scripts/build.mjs",["--release"]),node("release-repeat","apps/vscode-extension/scripts/build.mjs",["--release"]),node("release-verify","apps/vscode-extension/scripts/release-artifacts.mjs")],
    desktop: [
      node("desktop-build","scripts/build.mjs",["--e2e","--native"],app),
      step("runtime-integration",join(root,"node_modules/.bin/vitest"),["run","--config","vitest.integration.config.ts"],join(root,"packages/runtime")),
      step("extension-integration",join(root,"node_modules/.bin/vitest"),["run","--config","vitest.integration.config.mts"],app),
      node("desktop-e2e","out/e2e/run.js",[],app),
      node("install-uninstall","scripts/install-smoke.mjs",[],app),
    ],
  };
  return Object.freeze([...preflight,...plans[phase]]);
}
