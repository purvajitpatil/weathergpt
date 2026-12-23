/**
 * WeatherGPT — BullMQ worker process.
 *
 * Runs the consumer side of the weather-ingestion queue. Each job fetches
 * weather/forecast/aqi/risk for one location and persists snapshots.
 *
 * Start: npx tsx scripts/worker.ts
 *
 * Requires REDIS_URL. Deploy as a separate worker service (see docker-compose.yml).
 */
import dotenv from "dotenv";
import { loadConfig, validateConfig } from "../src/server/config";
import { setLogLevel, logger } from "../src/server/logger";
import { db } from "../src/server/db";
import { createProviderRegistry } from "../src/server/providers";
import { startWorker } from "../src/server/workers/queue";
import { processIngestionJob } from "../src/server/workers/ingestionWorker";

dotenv.config();

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  for (const warning of validateConfig(cfg)) {
    logger.warn("config_warning", { detail: warning });
  }

  db.init(cfg.databaseUrl);
  await db.runMigrations();

  // Ensure provider registry is initialized (jobs call getRegistry()).
  await createProviderRegistry(cfg);

  // BullMQ requires Redis.
  if (!cfg.redisUrl) {
    logger.error("REDIS_URL is required for the BullMQ worker. Failing fast.");
    process.exit(1);
  }

  startWorker(processIngestionJob);

  logger.info("WeatherGPT BullMQ worker started", {
    queue: "weather-ingestion",
    mode: cfg.demoMode,
    nodeEnv: cfg.nodeEnv,
  });
}

main().catch((err) => {
  logger.error("Worker fatal error", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
