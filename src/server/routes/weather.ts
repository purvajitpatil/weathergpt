/** WeatherGPT — places, weather, map, risk, travel and agriculture endpoints. */
import { Router } from "express";
import { z } from "zod";
import type { ResolvedLocation } from "../core/models";
import { handler, HttpError } from "../middleware/http";
import { getMapLayers } from "../services/mapLayers";
import { agricultureEngine } from "../services/agricultureEngine";
import { ACTIVITIES } from "../services/activity";
import type { Intelligence } from "../services/intelligence";
import { latitude, longitude, ok, orUnavailable, parse, placeFromQuery, placeInput, resolvePlaceInput, type RouteDeps } from "./shared";

const historyQuery = z.object({
  range: z.enum(["yesterday", "7d", "30d", "90d", "1y"]).default("7d"),
  source: z.enum(["auto", "open-meteo", "nasa-power"]).default("auto"),
});
const travelBody = z.object({
  from: placeInput, to: placeInput, mode: z.enum(["driving", "train", "flight"]).default("driving"), departure: z.iso.datetime({ offset: true }).optional(),
}).strict();
const farmBody = z.object({
  crop: z.string().min(1).max(40), stage: z.string().max(60).optional(), soil: z.string().max(40).optional(), location: placeInput, irrigationAvailable: z.boolean().default(false),
}).strict();

export function weatherRoutes({ cfg, engine, alerts, cache, intel }: RouteDeps): Router {
  const r = Router();
  const language = (v: unknown) => (typeof v === "string" && /^[a-z]{2}$/i.test(v) ? v.toLowerCase() : undefined);

  // ── places ───────────────────────────────────────────────────────────────
  r.get(["/locations/search", "/location/search"], handler(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) throw new HttpError(400, "invalid_query", "Missing ?q=");
    res.json(ok(await engine.locationService.searchMany(q, { language: language(req.query.lang) })));
  }));
  const reverse = handler(async (req, res) => {
    const { lat, lon } = parse(z.object({ lat: latitude, lon: longitude }), req.query, "invalid_coordinates");
    const match = await engine.locationService.reverseGeocode(lat, lon, { language: language(req.query.lang) });
    if (!match) throw new HttpError(404, "location_not_found", "No named place was found at these coordinates.");
    res.json(ok(match));
  });
  r.get(["/locations/reverse-geocode", "/location/reverse-geocode"], reverse);
  // Coordinates the browser sent after the person agreed. The server never guesses a place from an IP address.
  r.get("/location/current", handler(async (req, res) => {
    const { lat, lon } = parse(z.object({ lat: latitude, lon: longitude }), req.query, "invalid_coordinates");
    res.json(ok(await engine.locationService.describe(lat, lon, { language: language(req.query.lang) })));
  }));

  // ── weather ──────────────────────────────────────────────────────────────
  r.get(["/weather", "/weather/by-coordinates"], handler(async (req, res) => {
    res.json(ok(await engine.gatherData(await placeFromQuery(engine, req), "current_weather")));
  }));
  r.get("/weather/current", handler(async (req, res) => {
    const d = await engine.gatherData(await placeFromQuery(engine, req), "current_weather");
    res.json(ok({ current: d.current ?? null, aqi: d.aqi ?? null, location: d.location, dataStatus: d.componentStatus.current, componentStatus: d.componentStatus, sources: d.sources, mode: d.mode }));
  }));
  for (const part of ["forecast", "hourly", "daily"] as const) {
    r.get(`/weather/${part}`, handler(async (req, res) => {
      const d = await engine.gatherData(await placeFromQuery(engine, req), "forecast");
      const value = part === "forecast" ? { forecast: d.forecast ?? null } : { [part]: d.forecast?.[part] ?? [], timezone: d.forecast?.location.timezone };
      res.json(ok({ ...value, location: d.location, dataStatus: d.componentStatus.forecast, sources: d.sources, mode: d.mode }));
    }));
  }

  /** Endpoints that take one place and return one service result. */
  const forPlace = (path: string | string[], load: (location: ResolvedLocation, query: Record<string, unknown>) => ReturnType<Intelligence[keyof Intelligence & "risk"]> | Promise<unknown>) =>
    r.get(path, handler(async (req, res) => {
      const location = await placeFromQuery(engine, req);
      res.json(ok(await orUnavailable(Promise.resolve(load(location, req.query)), { location })));
    }));
  forPlace(["/weather/air-quality", "/air-quality"], (l) => intel.airQuality(l));
  forPlace("/weather/compare", (l) => intel.compareModels(l));
  forPlace(["/weather/marine", "/marine"], (l) => intel.marine(l));
  forPlace(["/weather/flood", "/flood"], (l) => intel.flood(l));
  forPlace("/weather/nearby", (l, q) => intel.nearby(l, parse(z.coerce.number().min(10).max(300).default(75), q.radiusKm)));
  forPlace("/weather/outdoor", (l, q) => intel.outdoor(l, parse(z.enum(ACTIVITIES).default("general"), q.activity)));
  forPlace(["/risk", "/risk/analyze"], (l) => intel.risk(l));
  r.get("/weather/history", handler(async (req, res) => {
    const { range, source } = parse(historyQuery, { range: req.query.range, source: req.query.source }, "invalid_history_query");
    const location = await placeFromQuery(engine, req);
    res.json(ok(await orUnavailable(intel.history(location, range, source), { location, range })));
  }));
  r.get("/weather/global", handler(async (_req, res) => { res.json(ok(await orUnavailable(intel.global()))); }));
  r.post("/weather/compare-locations", handler(async (req, res) => {
    const { locations } = parse(z.object({ locations: z.array(placeInput).min(2).max(5) }).strict(), req.body);
    res.json(ok(await intel.compareLocations(await Promise.all(locations.map((l) => resolvePlaceInput(engine, l))))));
  }));

  // ── map ──────────────────────────────────────────────────────────────────
  r.get(["/map/layers", "/map/metadata"], handler(async (_req, res) => {
    res.json(ok(await getMapLayers(cache, { timeoutMs: Math.min(cfg.requestTimeoutMs, 8_000) })));
  }));
  r.get("/map/grid", handler(async (req, res) => {
    const q = parse(z.object({ west: z.coerce.number().min(-540).max(540), south: latitude, east: z.coerce.number().min(-540).max(540), north: latitude, layer: z.enum(["weather", "air"]).default("weather") })
      .refine((b) => b.east > b.west && b.north > b.south, "The box is empty."), req.query, "invalid_bounds");
    res.json(ok(await orUnavailable(intel.mapGrid(q, q.layer))));
  }));

  // ── warnings and events ──────────────────────────────────────────────────
  const alertList = handler(async (req, res) => {
    const wanted = req.query.location !== undefined || req.query.lat !== undefined;
    if (!wanted && req.path.endsWith("/nearby")) throw new HttpError(400, "missing_location", "Provide ?location= or ?lat= and ?lon=.");
    const location = wanted ? await placeFromQuery(engine, req) : undefined;
    const list = location ? await alerts.getActiveForLocation(location) : await alerts.getAllActive();
    res.json(ok({
      alerts: list, totalActive: list.length, location, warningsInfo: alerts.getWarningsInfo(location), sources: alerts.configuredSources,
      officialWarningsConfigured: alerts.officialWarningsConfigured,
    }));
  });
  r.get(["/alerts", "/alerts/nearby"], alertList);
  r.get("/alerts/outlines", handler(async (_req, res) => { res.json(ok(await alerts.getOutlines())); }));
  r.get("/hazards", handler(async (req, res) => {
    const near = req.query.lat !== undefined || req.query.location !== undefined ? await placeFromQuery(engine, req) : undefined;
    const radiusKm = parse(z.coerce.number().min(50).max(20_000).default(1000), req.query.radiusKm);
    res.json(ok(await orUnavailable(intel.hazards(near && { latitude: near.latitude, longitude: near.longitude, radiusKm }))));
  }));

  // ── travel and agriculture ───────────────────────────────────────────────
  const travel = async (input: z.infer<typeof travelBody>) => {
    const [from, to] = await Promise.all([resolvePlaceInput(engine, input.from), resolvePlaceInput(engine, input.to)]);
    const departure = input.departure ? new Date(input.departure) : new Date();
    const ahead = departure.getTime() - Date.now();
    if (ahead < -3_600_000 || ahead > 6 * 86_400_000) throw new HttpError(400, "invalid_departure", "Choose a departure between now and six days from now.");
    return orUnavailable(intel.travel(from, to, input.mode, departure), { from, to, route: null });
  };
  r.post("/travel/analyze", handler(async (req, res) => { res.json(ok(await travel(parse(travelBody, req.body)))); }));
  r.get("/travel/route", handler(async (req, res) => {
    const { from, to, mode, departure } = req.query;
    res.json(ok(await travel(parse(travelBody, { from, to, mode, departure }, "invalid_route_query"))));
  }));
  r.get("/agriculture/crops", (_req, res) => { res.json(ok(agricultureEngine.listCrops())); });
  r.post(["/agriculture/analyze", "/agriculture/advisory"], handler(async (req, res) => {
    const body = parse(farmBody, req.body, "invalid_advisory_body");
    const supported = agricultureEngine.listCrops().map((c) => c.id);
    if (!supported.includes(body.crop)) throw new HttpError(400, "unknown_crop", `Unknown crop. Supported: ${supported.join(", ")}`, { supportedCrops: supported });
    const { advisory, data } = await intel.agriculture(await resolvePlaceInput(engine, body.location), body);
    res.json(ok({
      advisory, location: data.location, weather: { current: data.current ?? null, forecast: data.forecast ?? null }, alerts: data.alerts,
      dataStatus: data.dataStatus, componentStatus: data.componentStatus, sources: data.sources, mode: data.mode,
    }));
  }));
  return r;
}
