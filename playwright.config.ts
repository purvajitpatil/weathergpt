import { defineConfig, devices } from "@playwright/test";

/** Run `npm run build` first: the tests use the production build. */
const env = { NODE_ENV: "production", SESSION_SECRET: "browser-tests-only-0123456789abcdef", DATABASE_URL: "", REDIS_URL: "", HF_API_KEY: "", GEMINI_API_KEY: "" };
const server = (port: number, extra: Record<string, string> = {}) => ({
  command: "node -r ./tests/e2e/fixture-providers.cjs dist/server.cjs",
  url: `http://localhost:${port}/api/health`,
  env: { ...env, PORT: String(port), ...extra },
  reuseExistingServer: false,
});

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 3,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:4173",
    locale: "en-GB",
    timezoneId: "Asia/Kolkata",
    trace: "retain-on-failure",
    launchOptions: { args: ["--enable-unsafe-swiftshader"], executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: [server(4173), server(4174, { E2E_PROVIDERS: "down" })],
});
