import { defineConfig, devices } from "@playwright/test";

/** Run `npm run build` first: the tests use the production build. The AI tests also need `pip install -r ai/requirements.txt`. */
const AI_KEY = "browser-tests-only-ai-service-key";
const env = { NODE_ENV: "production", SESSION_SECRET: "browser-tests-only-0123456789abcdef", DATABASE_URL: "", REDIS_URL: "", HF_API_KEY: "", GEMINI_API_KEY: "", AI_SERVICE_URL: "", ML_INFERENCE_URL: "" };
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
  webServer: [
    server(4173),
    server(4174, { E2E_PROVIDERS: "down" }),
    // The whole chain for the AI tests: browser, API, the real Python service, and a stand-in for the model host.
    server(4175, { AI_SERVICE_URL: "http://127.0.0.1:4176", AI_SERVICE_KEY: AI_KEY }),
    { command: `${process.env.PYTHON ?? "python3"} -m uvicorn service:app --host 127.0.0.1 --port 4176`, cwd: "ai", url: "http://127.0.0.1:4176/health", reuseExistingServer: false,
      env: { AI_SERVICE_KEY: AI_KEY, AGENT_API_URL: "http://127.0.0.1:4175/api/v1/internal", LLM_PROVIDER: "custom", CUSTOM_LLM_BASE_URL: "http://127.0.0.1:4177/v1", CUSTOM_LLM_API_KEY: "none", CUSTOM_LLM_MODEL: "stand-in", DATABASE_URL: "", DURABLE_DATABASE_URL: "" } },
    { command: "node tests/e2e/model-server.mjs", url: "http://127.0.0.1:4177/", env: { PORT: "4177" }, reuseExistingServer: false },
  ],
});
