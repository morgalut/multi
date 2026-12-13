import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Spawns the BUILT dist/worker.js with VS Code's Electron binary (ELECTRON_RUN_AS_NODE=1) via the real launcher.
export default defineConfig({
  resolve: {
    alias: {
      "@agent-studio/contracts": fileURLToPath(new URL("../../packages/contracts/src/index.ts", import.meta.url)),
      "@agent-studio/runtime": fileURLToPath(new URL("../../packages/runtime/src/index.ts", import.meta.url)),
    },
  },
  test: { include: ["test/integration/**/*.test.ts"], environment: "node", maxWorkers: 1, testTimeout: 30_000, hookTimeout: 30_000 },
});
