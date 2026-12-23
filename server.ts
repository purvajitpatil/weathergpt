/**
 * WeatherGPT — application entrypoint.
 *
 * Boots config, providers, cache, persistence, alert ingestion, the LLM
 * gateway and the WeatherGPT engine, then mounts the v1 API + frontend.
 *
 * Boot order:
 *   1. Config & logging
 *   2. Database (PostgreSQL via Supabase)
 *   3. Provider registry (live / demo / auto)
 *   4. Cache (Redis)
 *   5. Alert service
 *   6. LLM gateway (Gemini)
 *   7. WeatherGPT engine
 *   8. Express + API v1
 *   9. Background ingestion service
 *   10. Real-time WebSocket
 */
import express from "express";
import { createServer as createHttpServer } from "http";
import path from "path";
import dotenv from "dotenv";
import { createServer as createViteServer } from "vite";

import { loadConfig, validateConfig } from "./src/server/config";
import { setLogLevel, logger } from "./src/server/logger";
import { db } from "./src/server/db";
import { CacheService } from "./src/server/cache";
import { createProviderRegistry } from "./src/server/providers";
import { LocationService } from "./src/server/services/locationService";
import { AlertService } from "./src/server/services/alertsService";
import { createAlertStore } from "./src/server/services/alertStore";
import { WeatherGPTEngine } from "./src/server/engine";
import { LLMGateway, type LLMProvider, NoOpProvider } from "./src/server/gateway/llmGateway";
import { GeminiProvider } from "./src/server/gateway/geminiProvider";
import { HFInferenceProvider } from "./src/server/gateway/hfInferenceProvider";
import { OllamaProvider } from "./src/server/gateway/ollamaProvider";
import { createApi } from "./src/server/api";
import { createDemoProviders } from "./src/server/providers/demo";
import { ingestionService } from "./src/server/services/weatherIngestion";
import { RealtimeServer } from "./src/server/services/realtimeService";
import { NdmASachetProvider } from "./src/server/providers/ndmaSachet";
import { ImdWarningProvider } from "./src/server/providers/imd/warning";

dotenv.config();

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  for (const warning of validateConfig(cfg)) {
    logger.warn("config_warning", { detail: warning });
  }

  // ── Database ──────────────────────────────────────────────────────────────
  db.init(cfg.databaseUrl);
  await db.runMigrations();

  // ── Providers ─────────────────────────────────────────────────────────────
  const registry = await createProviderRegistry(cfg);

  // ── Cache ─────────────────────────────────────────────────────────────────
  const cache = new CacheService(cfg.redisUrl);

  // ── Services ──────────────────────────────────────────────────────────────
  const locationService = new LocationService(cache, registry.geocoding);
  const alerts = new AlertService(createAlertStore());

  if (registry.mode === "demo") {
    const demo = createDemoProviders();
    alerts.registerSource(demo.alertSource);
    const results = await alerts.ingest();
    logger.info("Demo alert source registered", { results });
  }

  // ── Official warning sources (Phase 1) ──────────────────────────────
  // NDMA SACHET CAP feed — official IMD/CWC/state warnings (polled every 5 min by alert re-ingestion).
  if (cfg.ndmaSachetEnabled) {
    const ndma = new NdmASachetProvider({ baseUrl: cfg.ndmaSachetUrl });
    alerts.registerSource(ndma);
    const results = await alerts.ingest("ndma-sachet").catch(() => []);
    logger.info("NDMA SACHET alert source registered", { results });
  }

  // IMD direct API — requires IP whitelisting; kept behind IMD_ENABLED feature flag.
  if (cfg.imdEnabled) {
    const imd = new ImdWarningProvider({ apiKey: cfg.imdApiKey });
    alerts.registerSource(imd);
    const results = await alerts.ingest("imd-warning").catch(() => []);
    logger.info("IMD alert source registered", { results });
  }

  // ── LLM Gateway (Phase 2: open-source default) ────────────────────────
  // Default provider is Hugging Face Inference (open models). Falls back to
  // Ollama (local) then Gemini (optional hosted). Set LLM_PROVIDER=none to
  // run fully deterministic (no LLM).
  const llmProviders: LLMProvider[] = [];
  let primaryModel = cfg.geminiModel;
  let primaryId = "none";

  if (cfg.llmProvider === "huggingface" && cfg.hfApiKey) {
    llmProviders.push(new HFInferenceProvider({ apiKey: cfg.hfApiKey, baseUrl: cfg.hfBaseUrl, model: cfg.hfModel }));
    primaryModel = cfg.hfModel ?? "Qwen/Qwen3-4B-Instruct";
    primaryId = "huggingface";
  } else if (cfg.llmProvider === "ollama") {
    llmProviders.push(new OllamaProvider({ baseUrl: cfg.ollamaBaseUrl, model: cfg.ollamaModel }));
    primaryModel = cfg.ollamaModel ?? "qwen3:4b";
    primaryId = "ollama";
  } else if (cfg.llmProvider === "gemini" && cfg.geminiApiKey) {
    llmProviders.push(new GeminiProvider({ apiKey: cfg.geminiApiKey }));
    primaryModel = cfg.geminiModel;
    primaryId = "gemini";
  }

  // Fallbacks (open-source preference): add any not-yet-used provider that is available.
  if (cfg.hfApiKey && primaryId !== "huggingface") {
    llmProviders.push(new HFInferenceProvider({ apiKey: cfg.hfApiKey, baseUrl: cfg.hfBaseUrl, model: cfg.hfModel }));
  }
  if ((cfg.ollamaBaseUrl || cfg.ollamaModel) && primaryId !== "ollama") {
    llmProviders.push(new OllamaProvider({ baseUrl: cfg.ollamaBaseUrl, model: cfg.ollamaModel }));
  }
  if (cfg.geminiApiKey && primaryId !== "gemini") {
    llmProviders.push(new GeminiProvider({ apiKey: cfg.geminiApiKey }));
  }

  const llm = new LLMGateway({
    provider: llmProviders[0] ?? new NoOpProvider(),
    model: primaryModel,
    defaultTimeoutMs: cfg.llmTimeoutMs,
    maxRetries: 2,
    fallbacks: llmProviders.slice(1),
    fallbackModel: primaryModel,
  });

  // ── Engine ────────────────────────────────────────────────────────────────
  const engine = new WeatherGPTEngine(
    {
      cache,
      alerts,
      llm,
      config: { mlInferenceUrl: cfg.mlInferenceUrl, modelVersion: cfg.mlModelVersion },
    },
    locationService
  );

  // ── Express App ───────────────────────────────────────────────────────────
  const api = createApi({ cfg, engine, alerts, cache, llm });

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: false }));

  // Production security: trust proxy (for rate limiting behind reverse proxy)
  if (cfg.nodeEnv === "production") {
    app.set("trust proxy", 1);
  }

  // legacy liveness (kept for old probes)
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString(), version: "2.4.0" });
  });

  app.use("/api/v1", api.router);

  // frontend
  if (cfg.nodeEnv !== "production") {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath, {
      maxAge: "1y",
      etag: true,
      immutable: true,
    }));
    // Non-immutable assets (index.html never cached)
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // ── HTTP server (needed to attach WebSocket) ──────────────────────────────
  const httpServer = createHttpServer(app);

  // ── Real-time WebSocket ───────────────────────────────────────────────────
  const realtime = new RealtimeServer(httpServer, { cache, engine, alerts });
  realtime.start();

  // ── Periodic alert re-ingestion ───────────────────────────────────────────
  if (alerts.configuredSources.length > 0) {
    setInterval(() => {
      alerts.ingest().catch(() => undefined);
    }, 5 * 60 * 1000).unref();
  }

  // ── Wire ingestion → realtime broadcast ───────────────────────────────────
  ingestionService.setCycleListener((results) =>
    realtime.broadcastCycle(results as Array<{ location: string; jobType: string; success: boolean }>)
  );

  // ── Start server ──────────────────────────────────────────────────────────
  httpServer.listen(cfg.port, "0.0.0.0", () => {
    logger.info("WeatherGPT server started", {
      port: cfg.port,
      mode: registry.mode,
      demoMode: cfg.demoMode,
      nodeEnv: cfg.nodeEnv,
      apiDoc: `http://localhost:${cfg.port}/api/v1/health`,
      realtime: `ws://localhost:${cfg.port}/api/v1/realtime`,
    });
  });

  // ── Graceful Shutdown ─────────────────────────────────────────────────────
  const shutdown = (signal: string) => {
    logger.info(`Received ${signal} — shutting down gracefully...`);
    ingestionService.stop();
    realtime.stop();
    httpServer.close(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("Fatal boot error", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
