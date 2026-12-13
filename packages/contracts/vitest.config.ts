import { defineConfig } from "vitest/config";

// Keep unit-test memory proportional to two isolated workers, rather than host CPU count.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node", maxWorkers: 2 } });
