/** WeatherGPT — entry point: configuration, database, application, jobs, shutdown. */
import { createServer } from "node:http";
import path from "node:path";
import dotenv from "dotenv";
import { buildApp, serveClient } from "./src/server/app";
import { loadConfig, validateConfig } from "./src/server/config";
import { db } from "./src/server/db";
import { startJobs } from "./src/server/jobs";
import { logger, setLogLevel } from "./src/server/logger";
import { RealtimeServer } from "./src/server/services/realtimeService";

dotenv.config();

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);
  for (const detail of validateConfig(cfg)) logger.warn("config_warning", { detail });

  db.init(cfg.databaseUrl);
  await db.start();
  if (cfg.previousDatabaseUrl) await db.copyFrom(cfg.previousDatabaseUrl);

  const { app, api, alerts, cache, engine } = await buildApp(cfg);
  if (cfg.nodeEnv === "production") serveClient(app, path.join(process.cwd(), "dist", "web"), true);
  else {
    const { createServer: createVite } = await import("vite");
    app.use((await createVite({ server: { middlewareMode: true }, appType: "spa" })).middlewares);
  }

  const http = createServer(app);
  const realtime = new RealtimeServer(http, { cache, engine, alerts });
  realtime.start();
  http.listen(cfg.port, "0.0.0.0", () => logger.info("WeatherGPT started", { port: cfg.port, nodeEnv: cfg.nodeEnv, demoMode: cfg.demoMode }));
  // Slow warning feeds must not delay the first page, so these start after listening.
  const stopJobs = startJobs({ cfg, alerts, notifications: api.notifications, worker: api.worker, agents: api.agents, onAlertsChanged: () => realtime.broadcastAlertsChanged() });

  const shutdown = (signal: string) => {
    logger.info("Shutting down", { signal });
    stopJobs();
    realtime.stop();
    http.close(() => void db.close().finally(() => process.exit(0)));
    http.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("Fatal boot error", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
