/**
 * WeatherGPT — a process that only does the recurring work: warnings, notifications and monitoring tasks.
 *
 * Use it where a process may run all the time, and set EMBEDDED_WORKER=false on the web server. It needs PostgreSQL,
 * because the tasks come from there. Several workers can run side by side.
 */
import dotenv from "dotenv";
import { buildApp } from "./src/server/app";
import { loadConfig, validateConfig } from "./src/server/config";
import { db } from "./src/server/db";
import { startJobs } from "./src/server/jobs";
import { logger, setLogLevel } from "./src/server/logger";

dotenv.config();

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  for (const detail of validateConfig(cfg)) logger.warn("config_warning", { detail });
  if (!cfg.databaseUrl) throw new Error("The worker needs DATABASE_URL.");
  db.init(cfg.databaseUrl);
  await db.start();
  if (!db.isConnected()) throw new Error("The worker cannot work without its database.");
  const { api, alerts } = await buildApp(cfg);
  const stop = startJobs({ cfg: { ...cfg, embeddedWorker: true, idleJobs: true }, alerts, notifications: api.notifications, worker: api.worker, agents: api.agents, onAlertsChanged: () => undefined });
  // The timers alone do not keep a process alive.
  const alive = setInterval(() => undefined, 60_000);
  logger.info("WeatherGPT worker started");
  const end = () => {
    stop();
    clearInterval(alive);
    // A check that is cut off here is taken up by another worker when its lease ends.
    void db.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", end);
  process.on("SIGINT", end);
}

main().catch((err) => {
  logger.error("Fatal worker error", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
