import { defineConfig } from "vitest/config";

// Integration tests spawn the BUILT worker (dist/worker/main.js) as a real child process.
// The built worker resolves @agent-studio/contracts through node_modules -> packages/contracts/dist,
// so contracts must be built first (see README in the stage report / docs/DEVELOPMENT.md).
export default defineConfig({
  test: {
    maxWorkers: 1,
    include: ["test/integration/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
