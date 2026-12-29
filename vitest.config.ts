import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globals: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // npm run test:coverage. The pages are covered by the browser tests, which are not counted here.
    coverage: {
      include: ["src/server/**/*.ts", "shared/**/*.ts"],
      reporter: ["text"],
      // Reached only with PostgreSQL and Redis, as in CI.
      thresholds: { lines: 74, branches: 59 },
    },
  },
});
