import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Pure unit tests (no VS Code). Contracts resolve from source.
export default defineConfig({
  resolve: {
    alias: {
      "vscode": fileURLToPath(new URL("./test/unit/stubs/vscode.ts", import.meta.url)),
      "@agent-studio/contracts": fileURLToPath(new URL("../../packages/contracts/src/index.ts", import.meta.url)),
      "@agent-studio/runtime": fileURLToPath(new URL("../../packages/runtime/src/index.ts", import.meta.url)),
    },
  },
  test: { include: ["test/unit/**/*.test.ts"], environment: "node", maxWorkers: 2, testTimeout: 15_000 },
});
