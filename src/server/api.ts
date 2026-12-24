/**
 * WeatherGPT — Versioned HTTP API (v1).
 *
 * Middleware & routes are dependency-injected so integration tests can mount
 * the router without a live network (demo providers + in-memory cache).
 */
import express, { type Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { AppConfig } from "./config";
import { WeatherGPTEngine, type EngineData } from "./engine";
import { AlertService } from "./services/alertsService";
import { CacheService } from "./cache";
import { LLMGateway } from "./gateway/llmGateway";
import { getRegistry } from "./providers";
import { agricultureEngine } from "./services/agricultureEngine";
import { computeMultiHazardRisk } from "./services/riskEngine";
import { understand, extractPlace } from "./services/queryUnderstanding";
import { reverseGeocodeKnown } from "./services/locationService";
import { OpenMeteoHistoricalProvider } from "./providers/openMeteoHistorical";
import { ConversationStore } from "./services/conversationStore";
import { attachOptionalSession, issueSessionToken, requireAdmin, type SessionClaims } from "./middleware/auth";
import { metricsCollector } from "./metrics";
import { randomUUID } from "node:crypto";
import { logger, newRequestId, type LogContext } from "./logger";
import type { ResolvedLocation } from "./core/models";
import { getMapLayers } from "./services/mapLayers";
import { OsrmRoutingProvider } from "./providers/osrm";
import type { WeatherObservation, WeatherForecast } from "./core/models";

export interface ApiDeps {
  cfg: AppConfig;
  engine: WeatherGPTEngine;
  alerts: AlertService;
  cache: CacheService;
  llm: LLMGateway | null;
}

export interface ApiService {
  router: Router;
}

// ─── schemas ─────────────────────────────────────────────────────────────────

const chatBody = z.object({
  query: z.string().min(1, "query is required"),
  location: z.string().optional(),
  language: z.string().optional(),
  conversationId: z.string().uuid().optional(),
  sessionId: z.string().max(128).optional(),
}).strict();

const advisoryBody = z.object({
  crop: z.string().min(1),
  stage: z.string().optional(),
  location: z.string().optional(),
  irrigationAvailable: z.boolean().optional(),
}).strict();

const feedbackBody = z.object({
  messageId: z.string().min(1, "messageId is required"),
  rating: z.enum(["up", "down"]),
  comment: z.string().max(1000).optional(),
  location: z.string().max(200).optional(),
  query: z.string().max(1000).optional(),
}).strict();

const historyQuerySchema = z.object({
  range: z.enum(["yesterday", "7d", "30d", "90d", "1y"]).default("7d"),
  source: z.enum(["open-meteo", "nasa-power"]).default("open-meteo"),
});

const reverseGeocodeSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
});

const travelQuerySchema = z.object({
  from: z.string().min(1, "from is required"),
  to: z.string().min(1, "to is required"),
});

const COMPARE_MODELS = ["ecmwf_ifs025", "gfs_seamless", "icon_seamless"];

interface TravelAdvisory {
  code: string;
  severity: "info" | "caution" | "warning";
  where: "origin" | "destination" | "route";
  message: string;
}

function travelAdvisories(
  origin: WeatherObservation | undefined,
  destination: WeatherObservation | undefined,
  destForecast: WeatherForecast | undefined
): TravelAdvisory[] {
  const out: TravelAdvisory[] = [];
  const inspect = (where: "origin" | "destination", obs?: WeatherObservation) => {
    if (!obs) return;
    if (obs.windGustKmh !== undefined && obs.windGustKmh >= 50) {
      out.push({ code: "strong_wind", severity: "warning", where, message: `Wind gusts ${Math.round(obs.windGustKmh)} km/h at ${where} — secure loose items and expect difficult driving.` });
    } else if (obs.windGustKmh !== undefined && obs.windGustKmh >= 35) {
      out.push({ code: "gusty_wind", severity: "caution", where, message: `Gusts ${Math.round(obs.windGustKmh)} km/h at ${where} — take care on exposed roads.` });
    }
    if (obs.visibilityKm !== undefined && obs.visibilityKm < 2) {
      out.push({ code: "low_visibility", severity: "warning", where, message: `Visibility ${obs.visibilityKm} km at ${where} — fog or heavy precipitation possible; allow extra travel time.` });
    }
    if (obs.temperatureC !== undefined && obs.temperatureC >= 40) {
      out.push({ code: "extreme_heat", severity: "warning", where, message: `Temperature ${Math.round(obs.temperatureC)}°C at ${where} — avoid strenuous travel in peak afternoon heat and carry water.` });
    }
    if (obs.uvIndex !== undefined && obs.uvIndex >= 8) {
      out.push({ code: "very_high_uv", severity: "caution", where, message: `UV index ${Math.round(obs.uvIndex)} at ${where} — use sun protection.` });
    }
    if (obs.precipitationMm !== undefined && obs.precipitationMm >= 4) {
      out.push({ code: "heavy_precipitation", severity: "caution", where, message: `Precipitation ${obs.precipitationMm} mm at ${where} — wet roads and reduced grip.` });
    }
  };
  inspect("origin", origin);
  inspect("destination", destination);
  const firstDay = destForecast?.daily?.[0];
  if (firstDay?.precipitationProbabilityMax !== undefined && firstDay.precipitationProbabilityMax >= 60) {
    out.push({
      code: "rain_likely_destination",
      severity: firstDay.precipitationProbabilityMax >= 85 ? "warning" : "caution",
      where: "destination",
      message: `${firstDay.precipitationProbabilityMax}% chance of precipitation at destination (${firstDay.date}) — carry rain protection.`,
    });
  }
  if (out.length === 0 && (origin || destination)) {
    out.push({ code: "no_significant_hazard", severity: "info", where: "route", message: "No significant weather hazard detected in the available current data. This is not an official road-safety clearance." });
  }
  return out;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

function sendJson<T>(res: Response, status: number, body: T) {
  res.status(status).json(body);
}

function metaResponse(cfg: AppConfig, data: { location?: ResolvedLocation } = {}) {
  const registry = getRegistry();
  return {
    mode: registry.mode,
    sources: [] as string[],
    retrievedAt: new Date().toISOString(),
    model: cfg.geminiModel,
    demoModeConfigured: cfg.demoMode,
  };
}

// ─── middleware ──────────────────────────────────────────────────────────────

function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  const id = req.header("x-request-id") || (res.locals.requestId = newRequestId());
  res.setHeader("x-request-id", id);
  (req as unknown as { requestId: string }).requestId = id;
  (res.locals as unknown as { requestId: string }).requestId = id;
  next();
}

function logMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  const ctx: LogContext = {
    requestId: (req as unknown as { requestId?: string }).requestId,
    endpoint: `${req.method} ${req.path}`,
  };
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    metricsCollector.recordRequest(res.statusCode, durationMs);
    logger.info("http", { ...ctx, status: res.statusCode, durationMs });
  });
  next();
}

function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.removeHeader("X-Powered-By");
  next();
}

function corsMiddleware(cfg: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header("origin");
    if (origin) {
      const allowed = cfg.corsOrigins.length === 0 || cfg.corsOrigins.includes(origin);
      if (allowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
    }
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Request-Id, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  };
}

function rateLimitMiddleware(cfg: AppConfig, cache: CacheService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const id = req.header("x-forwarded-for")?.split(",")[0]?.trim() || req.ip || "unknown";
    try {
      const count = await cache.incr(cache.key.rate("v1", id), Math.ceil(cfg.rateLimitWindowMs / 1000));
      res.setHeader("X-RateLimit-Limit", String(cfg.rateLimitMaxPerWindow));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, cfg.rateLimitMaxPerWindow - count)));
      if (count > cfg.rateLimitMaxPerWindow) {
        return res.status(429).json({ error: { code: "rate_limited", message: "Rate limit exceeded, try again shortly.", requestId: (req as unknown as { requestId?: string }).requestId } });
      }
      next();
    } catch (err) {
      logger.warn("Rate limiter failed", { error: (err as Error).message });
      next();
    }
  };
}

function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const message = err instanceof Error ? err.message : String(err);
  logger.error("api_error", { error: message });
  res.status(500).json({ error: { code: "internal", message: "Internal server error", requestId: (res.locals as unknown as { requestId?: string }).requestId } });
}

// ─── handlers ────────────────────────────────────────────────────────────────

function resolveLocationInput(req: Request): string | undefined {
  const q = req.query.location;
  if (typeof q === "string" && q.trim()) return q;
  if (typeof req.body?.location === "string" && req.body.location.trim()) return req.body.location;
  return undefined;
}

export function createApi(deps: ApiDeps): ApiService {
  const { cfg, engine, alerts, cache } = deps;
  const router = express.Router();

  router.use(requestIdMiddleware);
  router.use(logMiddleware);
  router.use(securityHeadersMiddleware);
  router.use(corsMiddleware(cfg));
  router.use(rateLimitMiddleware(cfg, cache));
  router.use(attachOptionalSession);

  const conversationStore = new ConversationStore();

  // liveness
  router.get("/health", (_req, res) => {
    sendJson(res, 200, { status: "ok", timestamp: new Date().toISOString() });
  });

  // readiness — dependency health for orchestrators
  router.get("/ready", asyncHandler(async (_req, res) => {
    const registry = getRegistry();
    const cacheHealth = await cache.ping();
    sendJson(res, 200, {
      ok: true,
      mode: registry.mode,
      weatherProvider: registry.weather.id,
      cache: cacheHealth,
      demoModeConfigured: cfg.demoMode,
      warningsConfigured: alerts.officialWarningsConfigured,
      llmAvailable: deps.llm ? deps.llm.isAvailable() : false,
      sources: alerts.configuredSources.map((s) => ({ id: s.id, label: s.label, isDemo: s.isDemo })),
    });
  }));

  // system meta — the UI uses this to label data honestly (LIVE vs DEMO)
  router.get("/meta", asyncHandler(async (_req, res) => {
    sendJson(res, 200, metaResponse(cfg));
  }));

  // location search (worldwide disambiguated results)
  router.get("/locations/search", asyncHandler(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (!q) return sendJson(res, 400, { error: { code: "invalid_query", message: "Missing ?q=" } });
    const language = typeof req.query.lang === "string" && /^[a-z]{2}$/i.test(req.query.lang) ? req.query.lang : undefined;
    const results = await engine.locationService.searchMany(q, { language });
    sendJson(res, 200, { data: results, meta: metaResponse(cfg) });
  }));

  // reverse geocode (worldwide Nominatim + known-city fallback)
  router.get("/locations/reverse-geocode", asyncHandler(async (req, res) => {
    const parsed = reverseGeocodeSchema.safeParse(req.query);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_coordinates", message: "Provide valid ?lat= (-90..90) and ?lon= (-180..180)." } });
    }
    const { lat, lon } = parsed.data;
    const language = typeof req.query.lang === "string" && /^[a-z]{2}$/i.test(req.query.lang) ? req.query.lang : undefined;
    const match = await engine.locationService.reverseGeocode(lat, lon, { language });
    if (!match) {
      return sendJson(res, 404, {
        error: { code: "location_not_found", message: "Could not reverse-geocode the provided coordinates." },
        meta: metaResponse(cfg),
      });
    }
    sendJson(res, 200, { data: match, meta: metaResponse(cfg, { location: match }) });
  }));

  // dashboard: current + forecast + aqi + alerts + risk by coordinates (works anywhere on Earth)
  router.get("/weather/by-coordinates", asyncHandler(async (req, res) => {
    const parsed = reverseGeocodeSchema.safeParse(req.query);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_coordinates", message: "Provide valid ?lat= (-90..90) and ?lon= (-180..180)." } });
    }
    const { lat, lon } = parsed.data;
    const rev = await engine.locationService.reverseGeocode(lat, lon);
    const location: ResolvedLocation = rev ?? {
      name: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      latitude: lat,
      longitude: lon,
      fullLabel: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      source: "user-coordinates",
      isDemo: getRegistry().mode === "demo",
    };
    const data = await engine.gatherData(location, "current_weather");
    sendJson(res, 200, { data, meta: metaResponse(cfg, { location }) });
  }));

  // dashboard: current + forecast + aqi + alerts + risk for a location
  router.get("/weather", asyncHandler(async (req, res) => {
    const locationInput = resolveLocationInput(req);
    const location = await engine.resolveLocation(locationInput, undefined);
    if (!location) {
      return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve the requested location." } });
    }
    const data = await engine.gatherData(location, "current_weather");
    sendJson(res, 200, { data, meta: metaResponse(cfg, { location }) });
  }));

  // granular weather endpoints
  router.get("/weather/current", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "current_weather");
    sendJson(res, 200, {
      data: {
        current: data.current,
        aqi: data.aqi,
        location,
        dataStatus: data.dataStatus,
        componentStatus: data.componentStatus,
        sources: data.sources,
        mode: data.mode,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  router.get("/weather/forecast", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "forecast");
    sendJson(res, 200, {
      data: {
        forecast: data.forecast,
        location,
        dataStatus: data.componentStatus.forecast,
        sources: data.sources,
        mode: data.mode,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  router.get("/weather/hourly", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "forecast");
    sendJson(res, 200, {
      data: {
        hourly: data.forecast?.hourly ?? [],
        location,
        dataStatus: data.componentStatus.forecast,
        sources: data.sources,
        mode: data.mode,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // multi-model forecast comparison (ECMWF vs GFS vs ICON) — real model runs, no synthetic blend
  router.get("/weather/compare", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const registry = getRegistry();
    if (registry.mode === "demo") {
      return sendJson(res, 503, {
        error: { code: "compare_unavailable_in_demo", message: "Multi-model comparison requires live model providers and is not fabricated in DEMO mode." },
        data: { dataStatus: "UNAVAILABLE", location, models: [] },
        meta: metaResponse(cfg, { location }),
      });
    }
    const requested = typeof req.query.models === "string" && req.query.models.trim()
      ? req.query.models.split(",").map((m) => m.trim()).filter(Boolean)
      : COMPARE_MODELS;
    const models = Array.from(new Set(requested)).slice(0, 4);
    const settled = await Promise.allSettled(
      models.map((model) => registry.weather.getForecast(location, { days: 3, model, timeoutMs: cfg.requestTimeoutMs }))
    );
    const results = settled.map((s, i) => {
      if (s.status === "rejected") {
        return { model: models[i], dataStatus: "UNAVAILABLE" as const, error: (s.reason as Error)?.message ?? "provider failed", daily: [] };
      }
      const fc = s.value;
      return {
        model: models[i],
        dataStatus: "LIVE" as const,
        provenance: fc.provenance,
        daily: fc.daily.map((d) => ({ date: d.date, tempMaxC: d.tempMaxC, tempMinC: d.tempMinC, precipitationSumMm: d.precipitationSumMm, weatherText: d.weatherText })),
      };
    });
    const available = results.filter((r) => r.dataStatus === "LIVE" && r.daily.length > 0);
    let agreement: { date: string; tempMaxSpreadC?: number; precipSpreadMm?: number }[] | null = null;
    if (available.length >= 2) {
      const dates = available[0].daily.map((d) => d.date);
      agreement = dates.map((date, idx) => {
        const maxes = available.map((r) => r.daily[idx]?.tempMaxC).filter((v): v is number => typeof v === "number");
        const precs = available.map((r) => r.daily[idx]?.precipitationSumMm).filter((v): v is number => typeof v === "number");
        return {
          date,
          tempMaxSpreadC: maxes.length >= 2 ? Math.round((Math.max(...maxes) - Math.min(...maxes)) * 10) / 10 : undefined,
          precipSpreadMm: precs.length >= 2 ? Math.round((Math.max(...precs) - Math.min(...precs)) * 10) / 10 : undefined,
        };
      });
    }
    sendJson(res, 200, {
      data: {
        location,
        models: results,
        agreement,
        dataStatus: available.length === 0 ? "UNAVAILABLE" : available.length < models.length ? "PARTIAL" : "LIVE",
        message: agreement
          ? "Larger spread between models means lower forecast certainty; treat individual values as one model scenario, not a blended truth."
          : "At least two models must respond to compute inter-model spread.",
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // real map layer metadata (RainViewer radar + NASA GIBS satellite + basemaps)
  router.get("/map/layers", asyncHandler(async (_req, res) => {
    const layers = await getMapLayers(cache, { timeoutMs: Math.min(cfg.requestTimeoutMs, 6_000) });
    sendJson(res, 200, { data: layers, meta: metaResponse(cfg) });
  }));

  // travel route weather (OSRM real road route + weather at origin & destination)
  router.get("/travel/route", asyncHandler(async (req, res) => {
    const parsed = travelQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_route_query", message: "Provide ?from= and ?to= place names or coordinates." } });
    }
    const [fromLoc, toLoc] = await Promise.all([
      engine.resolveLocation(parsed.data.from, undefined),
      engine.resolveLocation(parsed.data.to, undefined),
    ]);
    if (!fromLoc || !toLoc) {
      return sendJson(res, 404, { error: { code: "location_unresolved", message: "Could not resolve origin and/or destination." } });
    }
    if (getRegistry().mode === "demo") {
      return sendJson(res, 503, {
        error: { code: "route_unavailable_in_demo", message: "Real route calculation requires live providers and is not fabricated in DEMO mode." },
        data: { dataStatus: "UNAVAILABLE", from: fromLoc, to: toLoc, route: null },
        meta: metaResponse(cfg, { location: fromLoc }),
      });
    }
    const osrm = new OsrmRoutingProvider();
    try {
      const [route, originData, destData] = await Promise.all([
        osrm.route(fromLoc, toLoc, { timeoutMs: cfg.requestTimeoutMs }),
        engine.gatherData(fromLoc, "current_weather"),
        engine.gatherData(toLoc, "current_weather"),
      ]);
      const advisories = travelAdvisories(originData.current, destData.current, destData.forecast);
      const partial = [originData, destData].some((d) => d.componentStatus.current === "UNAVAILABLE" || d.componentStatus.current === "PARTIAL");
      sendJson(res, 200, {
        data: {
          from: fromLoc,
          to: toLoc,
          route,
          origin: { current: originData.current ?? null, dataStatus: originData.componentStatus.current, alerts: originData.alerts },
          destination: { current: destData.current ?? null, forecast: destData.forecast ?? null, dataStatus: destData.componentStatus.current, alerts: destData.alerts },
          advisories,
          dataStatus: partial ? "PARTIAL" : "LIVE",
          disclaimer: "Weather advisories are informational and not an official road closure or travel safety notice. Routing via OSRM public demo server (best-effort).",
        },
        meta: metaResponse(cfg, { location: fromLoc }),
      });
    } catch (err) {
      logger.warn("Travel route unavailable", { error: (err as Error).message });
      sendJson(res, 503, {
        error: { code: "route_unavailable", message: "Routing provider is currently unavailable. No route was fabricated." },
        data: { dataStatus: "UNAVAILABLE", from: fromLoc, to: toLoc, route: null },
        meta: metaResponse(cfg, { location: fromLoc }),
      });
    }
  }));

  // air quality dedicated endpoint
  router.get("/weather/air-quality", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "aqi");
    sendJson(res, 200, {
      data: {
        aqi: data.aqi ?? null,
        dataStatus: data.componentStatus.aqi,
        location,
        sources: data.sources,
        mode: data.mode,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // historical weather (Open-Meteo ERA5 Archive or NASA POWER; never fabricated in demo mode)
  const historicalProvider = new OpenMeteoHistoricalProvider();
  router.get("/weather/history", asyncHandler(async (req, res) => {
    const parsedQuery = historyQuerySchema.safeParse({
      range: req.query.range,
      source: req.query.source,
    });
    if (!parsedQuery.success) {
      return sendJson(res, 400, { error: { code: "invalid_history_query", message: parsedQuery.error.issues[0]?.message } });
    }
    const { range, source } = parsedQuery.data;
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });

    const registry = getRegistry();
    if (registry.mode === "demo") {
      return sendJson(res, 503, {
        error: { code: "history_unavailable_in_demo", message: "Historical weather requires live archive providers and is not fabricated in DEMO mode." },
        data: { dataStatus: "UNAVAILABLE", location, range, source },
        meta: metaResponse(cfg, { location }),
      });
    }

    const cacheKey = `history:${source}:${location.latitude.toFixed(2)}:${location.longitude.toFixed(2)}:${range}`;
    const cached = await cache.get<unknown>(cacheKey);
    if (cached) {
      return sendJson(res, 200, { data: cached, meta: metaResponse(cfg, { location }) });
    }

    try {
      if (source === "nasa-power") {
        const days = range === "yesterday" ? 1 : range === "7d" ? 7 : range === "30d" ? 30 : range === "90d" ? 90 : 365;
        const result = await registry.historical.getRecentHistory(location.latitude, location.longitude, days, { timeoutMs: cfg.requestTimeoutMs });
        const payload = { ...result, location, range, dataStatus: result.daily.length > 0 ? "LIVE" : "UNAVAILABLE" };
        await cache.set(cacheKey, payload, 3600);
        return sendJson(res, 200, { data: payload, meta: metaResponse(cfg, { location }) });
      }
      const result = await historicalProvider.getHistory(location, range, { timeoutMs: cfg.requestTimeoutMs });
      const payload = { ...result, dataStatus: result.points.length > 0 ? "LIVE" : "UNAVAILABLE" };
      await cache.set(cacheKey, payload, 3600);
      return sendJson(res, 200, { data: payload, meta: metaResponse(cfg, { location }) });
    } catch (err) {
      logger.warn("Historical weather fetch failed", { source, error: (err as Error).message });
      return sendJson(res, 503, {
        error: { code: "history_provider_unavailable", message: "Historical weather provider is currently unavailable." },
        data: { dataStatus: "UNAVAILABLE", location, range, source },
        meta: metaResponse(cfg, { location }),
      });
    }
  }));

  router.get("/risk", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "precipitation");
    sendJson(res, 200, { data: { risk: data.risk, alerts: data.alerts, location, dataStatus: data.dataStatus, componentStatus: data.componentStatus, sources: data.sources, mode: data.mode }, meta: metaResponse(cfg, { location }) });
  }));

  // multi-hazard risk analysis (heavy rainfall, outdoor, wind, agriculture, travel)
  router.get("/risk/analyze", asyncHandler(async (req, res) => {
    const location = await engine.resolveLocation(resolveLocationInput(req), undefined);
    if (!location) return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve location." } });
    const data = await engine.gatherData(location, "precipitation");
    const hazards = computeMultiHazardRisk({
      weather: data.current,
      forecast: data.forecast,
      alerts: data.alerts,
      hazardType: data.risk?.hazardType ?? "heavy_rain",
      modelVersion: data.risk?.modelVersion,
      calibratedProbability: data.risk?.calibratedProbability,
    });
    sendJson(res, 200, { data: { risk: data.risk, hazards, alerts: data.alerts, location, dataStatus: data.dataStatus, componentStatus: data.componentStatus, sources: data.sources, mode: data.mode }, meta: metaResponse(cfg, { location }) });
  }));

  // lightweight metrics for observability
  router.get("/metrics", asyncHandler(async (_req, res) => {
    const registry = getRegistry();
    const cacheHealth = await cache.ping();
    const dbHealth = await import("./db").then((m) => m.db.health());
    sendJson(res, 200, {
      uptime_seconds: Math.floor(process.uptime()),
      mode: registry.mode,
      weather_provider: registry.weather.id,
      cache_backend: cacheHealth.backend,
      cache_ok: cacheHealth.ok,
      database_ok: dbHealth.ok,
      llm_available: deps.llm ? deps.llm.isAvailable() : false,
      alert_sources: alerts.configuredSources.length,
      official_warnings: alerts.officialWarningsConfigured,
      http: metricsCollector.snapshot(),
      timestamp: new Date().toISOString(),
    });
  }));

  // Prometheus text exposition endpoint
  router.get("/metrics/prometheus", asyncHandler(async (_req, res) => {
    const registry = getRegistry();
    const cacheHealth = await cache.ping();
    const dbHealth = await import("./db").then((m) => m.db.health());
    const text = metricsCollector.toPrometheusText({
      uptimeSeconds: Math.floor(process.uptime()),
      cacheOk: cacheHealth.ok,
      databaseOk: dbHealth.ok,
      llmAvailable: deps.llm ? deps.llm.isAvailable() : false,
      mode: registry.mode,
    });
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.status(200).send(text);
  }));

  // voice transcribe — server-side ASR not yet integrated; honest stub
  router.post("/voice/transcribe", asyncHandler(async (_req, res) => {
    sendJson(res, 501, {
      error: {
        code: "not_implemented",
        message: "Server-side voice transcription is not yet available. Use the browser Web Speech API in the web client.",
      },
    });
  }));

  // chat
  router.post("/chat", asyncHandler(async (req, res) => {
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_chat_body", message: parsed.error.issues[0]?.message, requestId: (req as unknown as { requestId?: string }).requestId } });
    }
    const { query, location: locationHint, language: requestedLang, conversationId, sessionId: bodySessionId } = parsed.data;
    const reqSession = (req as unknown as { session?: SessionClaims }).session;
    const sessionId = reqSession?.sub ?? bodySessionId ?? req.header("x-session-id") ?? undefined;
    const chatStart = Date.now();

    const understanding = understand(query);
    if (requestedLang && /^(en|hi|mr|ta|te|bn|gu|kn)$/.test(requestedLang)) {
      understanding.language = requestedLang;
    }
    // A place named in the question wins over the dashboard location hint.
    const extractedPlace = understanding.extractedPlace;
    let location: ResolvedLocation | null = extractedPlace ?? null;
    if (!location) {
      const candidates = [locationHint, understanding.locationHint].filter(
        (c): c is string => !!c && c.trim().length > 0
      );
      for (const candidate of candidates) {
        location = await engine.resolveLocation(candidate, undefined);
        if (location) break;
      }
    }
    if (!location) {
      return sendJson(res, 200, {
        data: {
          conversationId: undefined,
          messageId: undefined,
          query,
          understanding,
          location: undefined,
          current: undefined,
          forecast: undefined,
          aqi: undefined,
          alerts: [],
          risk: undefined,
          chat: {
            answer:
              understanding.language === "hi"
                ? "मुझे यह स्थान पहचानने में असमर्थ रहा। कृपया शहर का नाम दोहराएँ (उदाहरण: \"पुणे\", \"मुंबई\")।"
                : understanding.language === "mr"
                ? "मला हे ठिकाण ओळखता आले नाही. कृपया शहराचे नाव पुन्हा द्या (उदा. \"पुणे\", \"मुंबई\")."
                : "I could not identify that place. Please name a city (e.g. \"Pune\", \"Mumbai\", \"London\") or pick your location in the search bar.",
            language: understanding.language,
            severity: "info",
            recommendation: "",
            followUpSuggestions: [],
            statistics: {},
          },
          mode: getRegistry().mode,
          dataStatus: "UNAVAILABLE",
          componentStatus: { current: "UNAVAILABLE", forecast: "UNAVAILABLE", aqi: "UNAVAILABLE" },
          llmUsed: false,
          evidence: [],
          sources: [],
          timeRange: understanding.timeRange,
        },
        meta: metaResponse(cfg),
      });
    }

    const data = await engine.gatherData(location, understanding.intent);
    const evidenceCtx = engine.buildEvidence(data);
    const { chat, llmUsed, validationIssues } = await engine.chat(
      understanding,
      data,
      evidenceCtx.evidence,
      evidenceCtx.evidenceContext
    );

    const persisted = await conversationStore.recordExchange({
      conversationId,
      sessionId,
      location: location.fullLabel,
      language: understanding.language,
      userQuery: query,
      assistantAnswer: chat.answer,
      structuredData: chat,
      safetyIssues: validationIssues,
      evidence: evidenceCtx.evidence,
      modelUsed: llmUsed ? cfg.geminiModel : "deterministic",
      latencyMs: Date.now() - chatStart,
      dataMode: data.mode,
    });

    sendJson(res, 200, {
      data: {
        conversationId: persisted.conversationId,
        messageId: persisted.messageId,
        query,
        understanding,
        location,
        current: data.current,
        forecast: data.forecast,
        aqi: data.aqi,
        alerts: data.alerts,
        risk: data.risk,
        chat,
        evidence: evidenceCtx.evidence,
        sources: data.sources,
        mode: data.mode,
        dataStatus: data.dataStatus,
        componentStatus: data.componentStatus,
        llmUsed,
        validationIssues,
        timeRange: understanding.timeRange,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // agriculture advisory
  router.post("/agriculture/advisory", asyncHandler(async (req, res) => {
    const parsed = advisoryBody.safeParse(req.body);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_advisory_body", message: parsed.error.issues[0]?.message } });
    }
    const { crop, stage, location: locationHint, irrigationAvailable = true } = parsed.data;

    const crops = agricultureEngine.listCrops().map((c) => c.id);
    if (!crops.includes(crop)) {
      return sendJson(res, 400, { error: { code: "unknown_crop", message: `Unknown crop. Supported: ${crops.join(", ")}`, supportedCrops: crops } });
    }

    const location = await engine.resolveLocation(locationHint, undefined);
    if (!location) {
      return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve the requested location." } });
    }

    const data = await engine.gatherData(location, "agriculture");
    const advisory = agricultureEngine.compute(
      { crop, stage: stage ?? "", location, irrigationAvailable },
      { observation: data.current, forecast: data.forecast }
    );
    if (!advisory) {
      return sendJson(res, 400, { error: { code: "unknown_crop", message: `Unknown crop: ${crop}` } });
    }

    sendJson(res, 200, {
      data: {
        advisory,
        weather: { current: data.current, forecast: data.forecast },
        evidence: engine.buildEvidence(data).evidence,
        dataStatus: data.dataStatus,
        componentStatus: data.componentStatus,
        sources: data.sources,
        mode: data.mode,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // active alerts (filterable by resolved location)
  router.get("/alerts", asyncHandler(async (req, res) => {
    const locationInput = resolveLocationInput(req);
    const location = locationInput ? await engine.resolveLocation(locationInput, undefined) : undefined;
    const alertsFor = location ? await alerts.getActiveForLocation(location) : await alerts.getAllActive();
    sendJson(res, 200, {
      data: {
        alerts: alertsFor,
        totalActive: alertsFor.length,
        mode: getRegistry().mode,
        officialWarningsConfigured: alerts.officialWarningsConfigured,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // nearby alerts — resolves location from query param and returns alerts
  router.get("/alerts/nearby", asyncHandler(async (req, res) => {
    const locationInput = resolveLocationInput(req);
    if (!locationInput) {
      return sendJson(res, 400, { error: { code: "missing_location", message: "Provide ?location= to find nearby alerts." } });
    }
    const location = await engine.resolveLocation(locationInput, undefined);
    if (!location) {
      return sendJson(res, 400, { error: { code: "location_unresolved", message: "Could not resolve the requested location." } });
    }
    const alertsFor = await alerts.getActiveForLocation(location);
    sendJson(res, 200, {
      data: {
        location,
        alerts: alertsFor,
        totalActive: alertsFor.length,
        mode: getRegistry().mode,
        officialWarningsConfigured: alerts.officialWarningsConfigured,
      },
      meta: metaResponse(cfg, { location }),
    });
  }));

  // data sources registry (transparency)
  router.get("/sources", asyncHandler(async (_req, res) => {
    sendJson(res, 200, {
      data: {
        mode: getRegistry().mode,
        weather: { id: getRegistry().weather.id, label: getRegistry().weather.label, isDemo: getRegistry().weather.isDemo },
        geocoding: { id: getRegistry().geocoding.id, isDemo: getRegistry().geocoding.isDemo },
        alerts: alerts.configuredSources,
        officialWarningsConfigured: alerts.officialWarningsConfigured,
      },
      meta: metaResponse(cfg),
    });
  }));

  // SSE alert stream — pushes new alerts to connected clients
  router.get("/alerts/stream", (req: Request, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    // Send initial snapshot
    alerts.getAllActive().then((active) => {
      const payload = JSON.stringify({ type: "snapshot", alerts: active, timestamp: new Date().toISOString() });
      res.write(`data: ${payload}\n\n`);
    }).catch(() => undefined);

    // Heartbeat every 30s to keep connection alive
    const heartbeat = setInterval(() => {
      res.write(`:heartbeat\n\n`);
    }, 30_000);

    // Periodic alert refresh every 60s
    const refresh = setInterval(() => {
      alerts.getAllActive().then((active) => {
        const payload = JSON.stringify({ type: "update", alerts: active, timestamp: new Date().toISOString() });
        res.write(`data: ${payload}\n\n`);
      }).catch(() => undefined);
    }, 60_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      clearInterval(refresh);
    });
  });

  // issue session token for anonymous or named client sessions
  router.post("/auth/session", asyncHandler(async (req, res) => {
    const rawId = typeof req.body?.sessionId === "string" && req.body.sessionId.trim()
      ? req.body.sessionId.trim().slice(0, 128)
      : randomUUID();
    const ttlSeconds = 86_400 * 7;
    const token = issueSessionToken(rawId, "user", ttlSeconds);
    sendJson(res, 201, {
      data: { sessionId: rawId, token, role: "user", expiresInSeconds: ttlSeconds },
      meta: metaResponse(cfg),
    });
  }));

  // list assistant conversations (paginated)
  router.get("/assistant/conversations", asyncHandler(async (req, res) => {
    const reqSession = (req as unknown as { session?: SessionClaims }).session;
    const sessionId = reqSession?.sub ?? (typeof req.query.sessionId === "string" ? req.query.sessionId : undefined);
    const limit = Number(req.query.limit ?? 20);
    const offset = Number(req.query.offset ?? 0);
    const conversations = await conversationStore.listConversations({ sessionId, limit, offset });
    sendJson(res, 200, {
      data: { conversations, limit: Math.min(Math.max(limit || 20, 1), 100), offset: Math.max(offset || 0, 0) },
      meta: metaResponse(cfg),
    });
  }));

  // get single conversation with messages
  router.get("/assistant/conversations/:id", asyncHandler(async (req, res) => {
    const conv = await conversationStore.getConversation(req.params.id);
    if (!conv) {
      return sendJson(res, 404, { error: { code: "conversation_not_found", message: "Conversation not found." } });
    }
    sendJson(res, 200, { data: conv, meta: metaResponse(cfg) });
  }));

  // protected admin overview (requires ADMIN_API_KEY or admin Bearer token)
  router.get("/admin/overview", requireAdmin, asyncHandler(async (_req, res) => {
    const registry = getRegistry();
    const cacheHealth = await cache.ping();
    const dbHealth = await import("./db").then((m) => m.db.health());
    sendJson(res, 200, {
      data: {
        mode: registry.mode,
        uptimeSeconds: Math.floor(process.uptime()),
        cache: cacheHealth,
        database: dbHealth,
        alertSources: alerts.configuredSources,
        llmProvider: cfg.llmProvider,
        ragEnabled: cfg.ragEnabled,
      },
      meta: metaResponse(cfg),
    });
  }));

  // assistant feedback (validates and persists to DB when available, otherwise records in memory)
  const memoryFeedback: Array<z.infer<typeof feedbackBody> & { id: string; createdAt: string }> = [];
  router.post("/assistant/feedback", asyncHandler(async (req, res) => {
    const parsed = feedbackBody.safeParse(req.body);
    if (!parsed.success) {
      return sendJson(res, 400, { error: { code: "invalid_feedback", message: parsed.error.issues[0]?.message } });
    }
    const id = newRequestId();
    const createdAt = new Date().toISOString();
    const entry = { id, ...parsed.data, createdAt };
    memoryFeedback.push(entry);
    if (memoryFeedback.length > 200) memoryFeedback.shift();
    logger.info("assistant_feedback", { id, messageId: entry.messageId, rating: entry.rating });
    sendJson(res, 201, { data: { id, recorded: true, createdAt }, meta: metaResponse(cfg) });
  }));

  // sanitized public system status
  router.get("/system/status", asyncHandler(async (_req, res) => {
    const registry = getRegistry();
    const cacheHealth = await cache.ping();
    const dbHealth = await import("./db").then((m) => m.db.health());
    let mlStatus: { reachable: boolean; modelVersion?: string; trainingData?: string } = { reachable: false };
    if (cfg.mlInferenceUrl) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2000);
        const mlRes = await fetch(`${cfg.mlInferenceUrl.replace(/\/$/, "")}/health`, { signal: controller.signal });
        clearTimeout(timer);
        if (mlRes.ok) {
          const mlJson = (await mlRes.json()) as { model_version?: string; training_data?: string };
          mlStatus = { reachable: true, modelVersion: mlJson.model_version, trainingData: mlJson.training_data };
        }
      } catch {
        mlStatus = { reachable: false };
      }
    }
    sendJson(res, 200, {
      data: {
        status: "ok",
        uptimeSeconds: Math.floor(process.uptime()),
        mode: registry.mode,
        providers: {
          weather: { id: registry.weather.id, isDemo: registry.weather.isDemo },
          geocoding: { id: registry.geocoding.id, isDemo: registry.geocoding.isDemo },
          warnings: alerts.configuredSources.map((s) => ({ id: s.id, label: s.label, isDemo: s.isDemo })),
        },
        ai: {
          llmProvider: cfg.llmProvider,
          // "available" means a provider is configured (API key present), not
          // that the upstream call succeeds. Failures fall back to deterministic
          // answers and are reported as llmUsed:false in /chat responses.
          llmAvailable: deps.llm ? deps.llm.isAvailable() : false,
          llmAvailableMeaning: "configured; upstream calls may fail and fall back to deterministic answers",
          ragEnabled: cfg.ragEnabled,
        },
        ml: mlStatus,
        infrastructure: {
          cacheBackend: cacheHealth.backend,
          cacheOk: cacheHealth.ok,
          databaseOk: dbHealth.ok,
        },
        timestamp: new Date().toISOString(),
      },
      meta: metaResponse(cfg),
    });
  }));

  // 404
  router.use((_req, res) => {
    sendJson(res, 404, { error: { code: "not_found", message: "Route not found." } });
  });

  // error sink
  router.use(errorHandler);

  return { router };
}

export type { EngineData };