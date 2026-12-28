/** WeatherGPT — builds the application from its configuration. Shared by the server and the tests. */
import express, { type Express } from "express";
import path from "node:path";
import type { AppConfig } from "./config";
import { CacheService } from "./cache";
import { createGateway } from "./gateway";
import { logger } from "./logger";
import { createApi, type ApiService } from "./api";
import { WeatherGPTEngine } from "./engine";
import { createProviderRegistry } from "./providers";
import { ImdWarningProvider } from "./providers/imd/warning";
import { CapFeedProvider, NdmASachetProvider } from "./providers/ndmaSachet";
import { AlertService } from "./services/alertsService";
import { createAlertStore } from "./services/alertStore";
import { LocationService } from "./services/locationService";

/** Where the browser may load things from. vercel.json repeats it; a test keeps the two equal. */
export const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "worker-src 'self' blob:",
  "img-src 'self' data: blob: https://tilecache.rainviewer.com https://gibs.earthdata.nasa.gov https://tiles.openfreemap.org",
  "connect-src 'self' ws: wss: https://tiles.openfreemap.org https://tilecache.rainviewer.com https://gibs.earthdata.nasa.gov",
  "font-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");

export interface Built {
  app: Express;
  api: ApiService;
  alerts: AlertService;
  cache: CacheService;
  engine: WeatherGPTEngine;
}

export async function buildApp(cfg: AppConfig): Promise<Built> {
  const registry = await createProviderRegistry(cfg);
  const cache = new CacheService(cfg.redisUrl);
  const alerts = new AlertService(createAlertStore());
  if (registry.demo) alerts.registerSource(registry.demo.alertSource);
  else {
    if (cfg.ndmaSachetEnabled) alerts.registerSource(new NdmASachetProvider({ baseUrl: cfg.ndmaSachetUrl, cache }));
    // IMD's own API only answers registered addresses.
    if (cfg.imdEnabled) alerts.registerSource(new ImdWarningProvider({ apiKey: cfg.imdApiKey, districtIds: cfg.imdDistrictIds }));
    for (const feed of cfg.capFeeds) alerts.registerSource(new CapFeedProvider(`cap:${new URL(feed.url).hostname}`, feed.label, feed.url, { cache }));
  }

  const llm = createGateway(cfg);
  const engine = new WeatherGPTEngine(
    { cache, alerts, llm, config: { modelVersion: cfg.mlModelVersion, cacheTtl: cfg.cacheTtlSeconds } },
    new LocationService(cache, registry.geocoding)
  );
  const api = createApi({ cfg, engine, alerts, cache, llm });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", cfg.trustProxy);
  app.use("/api", express.json({ limit: "64kb" }));
  app.get("/api/health", (_req, res) => { res.json({ status: "ok", timestamp: new Date().toISOString() }); });
  app.use("/api/v1", api.router);
  // The model endpoints are also reachable without a version, as their documentation gives them.
  app.use("/api/ml", (req, _res, next) => { req.url = `/ml${req.url}`; next(); }, api.router);
  // Broken JSON is rejected before the API's own error handler is reached.
  app.use("/api", (err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.warn("Request rejected", { status: err.status });
    res.status(err.status ?? 400).json({ error: { code: "invalid_body", message: "The request body could not be read." } });
  });
  return { app, api, alerts, cache, engine };
}

/** The built web client. Hashed files are cached for a year; the page and service worker never are. */
export function serveClient(app: Express, dir: string, production: boolean): void {
  app.use((_req, res, next) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=()");
    if (production) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  app.use("/assets", express.static(path.join(dir, "assets"), { maxAge: "1y", immutable: true, fallthrough: false }));
  app.use(express.static(dir, { index: false, setHeaders: (res) => res.setHeader("Cache-Control", "no-cache") }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(dir, "index.html"));
  });
}
