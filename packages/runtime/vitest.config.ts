import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests resolve the frozen contracts from source (alias) so they do not depend on a prior contracts build.
export default defineConfig({
  resolve: {
    alias: { "@agent-studio/contracts": fileURLToPath(new URL("../contracts/src/index.ts", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/integration/**", "**/node_modules/**"],
    environment: "node",
    testTimeout: 15_000,
  },
});
