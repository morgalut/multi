import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: [".claude/**", "**/dist/**", "**/out/**", "**/node_modules/**", "prototypes/**", "target/**", "**/.vscode-test/**"] },
  // Captured program evidence is immutable output; its exact bytes and hash are verified in the live report.
  { ignores: ["docs/reviews/evidence/hello-world-live/hello-world.js"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-imports": ["error", { "paths": [
        { "name": "child_process", "message": "Process spawning is restricted; only the worker launcher may spawn (see docs/adr/0003)." },
        { "name": "node:child_process", "message": "Process spawning is restricted; only the worker launcher may spawn (see docs/adr/0003)." },
        { "name": "@modelcontextprotocol/client/stdio", "message": "The SDK stdio transport spawns servers outside the native sandbox. Local MCP servers launch only through the broker (ADR 0013)." },
        { "name": "cross-spawn", "message": "Process spawning is restricted (ADR 0003/0013)." }
      ] }]
    }
  },
  {
    // Runtime integration tests spawn the built worker with fd 3 exactly like the extension launcher.
    files: ["packages/runtime/test/integration/**"],
    rules: { "no-restricted-imports": "off" }
  },
  {
    // Trusted adapter may launch only the integrity-checked native broker; tool execution stays in Rust.
    files: ["packages/runtime/src/adapters/native-safety.ts"],
    rules: { "no-restricted-imports": "off" }
  },
  {
    // Packaging invokes fixed Cargo build arguments and the install smoke test invokes the VS Code CLI with fixed
    // arguments in a disposable profile; these scripts never run user or model commands.
    files: ["apps/vscode-extension/scripts/build.mjs", "apps/vscode-extension/scripts/install-smoke.mjs", "scripts/ci.mjs"],
    rules: { "no-restricted-imports": "off" }
  },
  {
    // The extension's worker launcher is the only extension module allowed to spawn (the bundled runtime worker); tests exercise it.
    files: ["apps/vscode-extension/src/worker-launcher.ts", "apps/vscode-extension/test/**"],
    rules: { "no-restricted-imports": "off" }
  }
);
