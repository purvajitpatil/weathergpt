/** WeatherGPT — health, status, metrics, data sources and the alert stream. */
import { Router, type Request, type Response } from "express";
import { db } from "../db";
import { getRegistry } from "../providers";
import { requireAdmin } from "../middleware/auth";
import { handler, HttpError } from "../middleware/http";
import { metricsCollector } from "../metrics";
import { hostHealth } from "../utils/http";
import { ok, type RouteDeps } from "./shared";

const MAX_STREAMS = 200;

export function systemRoutes({ cfg, alerts, cache, llm, notifications }: RouteDeps): Router {
  const r = Router();
  const llmAvailable = () => llm?.isAvailable() ?? false;

  r.get("/health", (_req, res) => { res.json({ status: "ok", timestamp: new Date().toISOString() }); });
  // Not ready when the database stops answering. If it was already gone at the start, the app runs without it and says so.
  r.get("/ready", handler(async (_req, res) => {
    const reg = getRegistry();
    const [cacheHealth, dbHealth] = await Promise.all([cache.ping(), db.health()]);
    const databaseOk = !db.isConnected() || dbHealth.ok;
    res.status(databaseOk ? 200 : 503).json({
      ok: databaseOk, mode: reg.mode, weatherProvider: reg.weather.id, cache: cacheHealth, database: cfg.databaseUrl ? (dbHealth.ok ? "ok" : "down") : "not_configured",
      warningsConfigured: alerts.officialWarningsConfigured, llmAvailable: llmAvailable(),
    });
  }));
  r.get("/meta", (_req, res) => { res.json({ ...ok(null).meta, demoModeConfigured: cfg.demoMode }); });

  r.get("/sources", (_req, res) => {
    const reg = getRegistry();
    res.json(ok({
      mode: reg.mode,
      weather: { id: reg.weather.id, label: reg.weather.label, isDemo: reg.weather.isDemo },
      weatherFallbacks: reg.weatherFallbacks.map((p) => ({ id: p.id, label: p.label })),
      geocoding: { id: reg.geocoding.id, isDemo: reg.geocoding.isDemo },
      stations: { id: "openaq", configured: reg.airQuality.isConfigured() },
      alerts: alerts.configuredSources, officialWarningsConfigured: alerts.officialWarningsConfigured,
    }));
  });
  /** What each outside service did lately, seen from this server. */
  r.get("/providers/health", (_req, res) => { res.json(ok({ providers: hostHealth(), checkedAt: new Date().toISOString() })); });

  r.get("/system/status", handler(async (_req, res) => {
    const reg = getRegistry();
    const [cacheHealth, dbHealth, ml] = await Promise.all([cache.ping(), db.health(), mlHealth(cfg.mlInferenceUrl)]);
    res.json(ok({
      status: "ok", uptimeSeconds: Math.floor(process.uptime()), mode: reg.mode,
      providers: { weather: { id: reg.weather.id, isDemo: reg.weather.isDemo }, geocoding: { id: reg.geocoding.id, isDemo: reg.geocoding.isDemo }, warnings: alerts.configuredSources },
      ai: { llmProvider: llm?.getProviderId?.() ?? "none", llmAvailable: llmAvailable(), llmAvailableMeaning: "configured; calls can fail and then answers are composed without a model", library: "bm25" },
      ml, notifications: { push: notifications.pushEnabled },
      infrastructure: { cacheBackend: cacheHealth.backend, cacheOk: cacheHealth.ok, databaseOk: dbHealth.ok }, timestamp: new Date().toISOString(),
    }));
  }));

  r.get("/metrics", handler(async (_req, res) => {
    const reg = getRegistry();
    const [cacheHealth, dbHealth] = await Promise.all([cache.ping(), db.health()]);
    res.json({
      uptime_seconds: Math.floor(process.uptime()), mode: reg.mode, weather_provider: reg.weather.id, cache_backend: cacheHealth.backend, cache_ok: cacheHealth.ok,
      database_ok: dbHealth.ok, llm_available: llmAvailable(), alert_sources: alerts.configuredSources.length, official_warnings: alerts.officialWarningsConfigured,
      http: metricsCollector.snapshot(), timestamp: new Date().toISOString(),
    });
  }));
  r.get("/metrics/prometheus", handler(async (_req, res) => {
    const [cacheHealth, dbHealth] = await Promise.all([cache.ping(), db.health()]);
    const hosts = hostHealth();
    const text = metricsCollector.toPrometheusText({ uptimeSeconds: Math.floor(process.uptime()), cacheOk: cacheHealth.ok, databaseOk: dbHealth.ok, llmAvailable: llmAvailable(), mode: getRegistry().mode });
    const providers = ["# HELP weathergpt_provider_up Outside service state seen from this server (1 = answering, 0 = circuit open)", "# TYPE weathergpt_provider_up gauge",
      ...hosts.map((h) => `weathergpt_provider_up{host="${h.host}"} ${h.state === "open" ? 0 : 1}`)].join("\n");
    res.type("text/plain; version=0.0.4").send(`${text}${providers}\n`);
  }));
  r.get("/admin/overview", requireAdmin, handler(async (_req, res) => {
    const [cacheHealth, dbHealth] = await Promise.all([cache.ping(), db.health()]);
    res.json(ok({ mode: getRegistry().mode, uptimeSeconds: Math.floor(process.uptime()), cache: cacheHealth, database: dbHealth, alertSources: alerts.configuredSources, lastAlertChecks: alerts.lastIngestionTimes, llmProvider: cfg.llmProvider, providers: hostHealth() }));
  }));

  r.post("/voice/transcribe", (_req, _res, next) => next(new HttpError(501, "not_implemented", "Speech is turned into text by the browser. The server does not transcribe audio.")));

  let streams = 0;
  r.get("/alerts/stream", (req: Request, res: Response, next) => {
    if (streams >= MAX_STREAMS) return next(new HttpError(503, "too_many_streams", "Too many open streams. Use GET /alerts."));
    streams += 1;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    let previous = "";
    const push = async (type: "snapshot" | "update") => {
      try {
        const active = await alerts.getAllActive();
        const ids = active.map((a) => `${a.id}:${a.severity}`).sort().join("|");
        if (type === "update" && ids === previous) return void res.write(":heartbeat\n\n");
        previous = ids;
        res.write(`data: ${JSON.stringify({ type, alerts: active, warningsInfo: alerts.getWarningsInfo(), timestamp: new Date().toISOString() })}\n\n`);
      } catch { /* the next tick tries again */ }
    };
    void push("snapshot");
    const timer = setInterval(() => void push("update"), 30_000);
    req.on("close", () => { clearInterval(timer); streams -= 1; });
  });
  return r;
}

async function mlHealth(url?: string): Promise<{ configured: boolean; reachable: boolean; modelVersion?: string }> {
  if (!url) return { configured: false, reachable: false };
  try {
    const res = await fetch(`${url.replace(/\/$/, "")}/health`, { signal: AbortSignal.timeout(2000) });
    const body = (await res.json()) as { model_version?: string };
    return { configured: true, reachable: res.ok, modelVersion: body.model_version };
  } catch {
    return { configured: true, reachable: false };
  }
}
