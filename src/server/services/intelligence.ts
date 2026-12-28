/**
 * WeatherGPT — one place for everything beyond basic weather.
 * The HTTP API and the assistant's tools both call these functions, so they cannot disagree.
 */
import type { AppConfig } from "../config";
import type { CacheService } from "../cache";
import type { WeatherGPTEngine, EngineData } from "../engine";
import type { AlertService } from "./alertsService";
import type { DataStatus, Provenance, ResolvedLocation, WeatherForecast } from "../core/models";
import { getRegistry } from "../providers";
import { logger } from "../logger";
import { GdacsProvider, type HazardEvent } from "../providers/gdacs";
import { OsrmRoutingProvider } from "../providers/osrm";
import { openMeteoAirPoints, openMeteoModelRun, openMeteoPoints, type ModelRun, type PointConditions } from "../providers/openMeteoGrid";
import { summarizeHistory, type HistoricalDailyPoint } from "../providers/openMeteoHistorical";
import { agricultureEngine } from "./agricultureEngine";
import { computeMultiHazardRisk } from "./riskEngine";
import { ML_KINDS, predict, type MlKind, type MlPrediction } from "./mlClient";
import { aqiStatus, combineStatus } from "./dataStatus";
import { haversineKm } from "./locationService";
import { assessOutdoor, comparePlaces, type Activity } from "./activity";
import { hazardsOf, roadRoute, stepAt, straightLine, summarize, warningHazard, waypoints, type RouteLine, type TravelMode, type WaypointWeather } from "./travel";
import { toLocalIso } from "../utils/localTime";
import { CAPITALS } from "../config/capitals";

export class UnavailableError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "UnavailableError";
  }
}

export type HistoryRange = "yesterday" | "7d" | "30d" | "90d" | "1y";
const RANGE_DAYS: Record<HistoryRange, number> = { yesterday: 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 };

const MODELS = [
  { id: "ecmwf_ifs025", name: "ECMWF IFS", organisation: "ECMWF (Europe)", resolutionKm: 25, meta: "ecmwf_ifs025" },
  { id: "gfs_seamless", name: "GFS", organisation: "NOAA (United States)", resolutionKm: 13, meta: "ncep_gfs013" },
  { id: "icon_seamless", name: "ICON", organisation: "DWD (Germany)", resolutionKm: 11, meta: "dwd_icon" },
] as const;

export interface ModelForecast {
  id: string;
  name: string;
  organisation: string;
  resolutionKm?: number;
  run: ModelRun;
  dataStatus: DataStatus;
  error?: string;
  daily: { date: string; tempMaxC?: number; tempMinC?: number; precipitationSumMm?: number; windSpeedMaxKmh?: number }[];
  hourly: { time: string; temperatureC?: number }[];
}

export interface ModelAgreement {
  date: string;
  models: number;
  tempMaxSpreadC?: number;
  precipSpreadMm?: number;
  windSpreadKmh?: number;
  /** how closely the models agree; not a probability of being right */
  agreement: "high" | "medium" | "low" | "unknown";
}

const spread = (values: (number | undefined)[]) => {
  const v = values.filter((x): x is number => typeof x === "number");
  return v.length >= 2 ? Math.round((Math.max(...v) - Math.min(...v)) * 10) / 10 : undefined;
};

export function modelAgreement(models: Pick<ModelForecast, "daily">[]): ModelAgreement[] {
  const dates = [...new Set(models.flatMap((m) => m.daily.map((d) => d.date)))].sort();
  return dates.map((date) => {
    const days = models.flatMap((m) => m.daily.filter((d) => d.date === date));
    const temp = spread(days.map((d) => d.tempMaxC));
    const rain = spread(days.map((d) => d.precipitationSumMm));
    return {
      date, models: days.length, tempMaxSpreadC: temp, precipSpreadMm: rain, windSpreadKmh: spread(days.map((d) => d.windSpeedMaxKmh)),
      agreement: temp === undefined && rain === undefined ? "unknown"
        : (temp ?? 0) <= 2 && (rain ?? 0) <= 3 ? "high" : (temp ?? 0) <= 4 && (rain ?? 0) <= 10 ? "medium" : "low",
    };
  });
}

const GRID_STEPS = [30, 20, 15, 10, 7.5, 5, 2.5, 1, 0.5, 0.25];
const MAX_GRID_POINTS = 80;

/** Points on a fixed world grid inside the view, so neighbouring views share cached values. */
export function gridPoints(b: { west: number; south: number; east: number; north: number }): { step: number; points: { latitude: number; longitude: number }[] } {
  const [south, north] = [Math.max(-80, b.south), Math.min(80, b.north)];
  const width = Math.min(360, b.east - b.west);
  let best = { step: GRID_STEPS[0], points: [] as { latitude: number; longitude: number }[] };
  for (const step of GRID_STEPS) {
    const points: { latitude: number; longitude: number }[] = [];
    const seen = new Set<number>();
    for (let x = Math.ceil(b.west / step) * step; x <= b.west + width; x += step) {
      const longitude = Math.round((((x + 540) % 360) - 180) * 100) / 100;
      if (seen.has(longitude)) continue;
      seen.add(longitude);
      for (let y = Math.ceil(south / step) * step; y <= north; y += step) points.push({ latitude: Math.round(y * 100) / 100, longitude });
    }
    if (points.length > MAX_GRID_POINTS) break;
    best = { step, points };
  }
  return best;
}

export class Intelligence {
  private gdacs = new GdacsProvider();
  private osrm: OsrmRoutingProvider;

  constructor(private d: { cfg: AppConfig; engine: WeatherGPTEngine; alerts: AlertService; cache: CacheService }) {
    this.osrm = new OsrmRoutingProvider({ baseUrl: d.cfg.osrmUrl });
  }

  private requireLive(what: string) {
    if (getRegistry().mode === "demo") throw new UnavailableError("unavailable_in_demo", `${what} needs live providers and is not invented in demo mode.`);
  }

  private async cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.d.cache.get<T>(key);
    if (hit) return hit;
    const value = await load();
    await this.d.cache.set(key, value, ttl);
    return value;
  }

  private at = (l: { latitude: number; longitude: number }) => `${l.latitude.toFixed(2)}:${l.longitude.toFixed(2)}`;

  // ── air quality ──────────────────────────────────────────────────────────
  async airQuality(location: ResolvedLocation) {
    const reg = getRegistry();
    const [model, stations] = await Promise.allSettled([
      this.d.engine.fetcher.getAqi(location),
      reg.mode === "live" && reg.airQuality.isConfigured()
        ? this.cached(`stations:${this.at(location)}`, 900, () => reg.airQuality.getStations(location, { limit: 6 }))
        : Promise.resolve(null),
    ]);
    const aqi = model.status === "fulfilled" ? model.value : undefined;
    const measured = stations.status === "fulfilled" ? stations.value : null;
    const stationStatus = !reg.airQuality.isConfigured() ? "NOT_CONFIGURED" : stations.status === "rejected" ? "UNAVAILABLE" : measured && measured.stations.length > 0 ? "LIVE" : "NONE_NEARBY";
    return {
      location,
      /** modelled values and indices */
      aqi: aqi ?? null,
      dataStatus: aqiStatus(reg.mode, aqi),
      /** measured concentrations; never called an index */
      stations: measured?.stations ?? [],
      stationStatus,
      stationProvenance: measured?.provenance,
      stationMessage:
        stationStatus === "NOT_CONFIGURED" ? "Station measurements need a free OpenAQ API key on the server."
        : stationStatus === "UNAVAILABLE" ? "Station measurements could not be loaded."
        : stationStatus === "NONE_NEARBY" ? "No monitoring station with a reading from the last 24 hours was found nearby." : undefined,
    };
  }

  // ── water ────────────────────────────────────────────────────────────────
  async marine(location: ResolvedLocation) {
    this.requireLive("The marine forecast");
    return this.cached(`marine:${this.at(location)}`, 1800, () => getRegistry().marine.getMarine(location, { timeoutMs: 10_000 }));
  }

  async flood(location: ResolvedLocation) {
    this.requireLive("River discharge");
    return this.cached(`flood:${this.at(location)}`, 6 * 3600, () => getRegistry().flood.getFloodData(location, { days: 7 }));
  }

  // ── disaster events ──────────────────────────────────────────────────────
  async hazards(near?: { latitude: number; longitude: number; radiusKm?: number }) {
    this.requireLive("Disaster events");
    if (!this.d.cfg.gdacsEnabled) throw new UnavailableError("hazards_disabled", "The disaster event feed is switched off on this server.");
    const { events, provenance } = await this.cached("gdacs:events", 600, () => this.gdacs.getEvents());
    const radius = near?.radiusKm ?? 1000;
    const list: (HazardEvent & { distanceKm?: number })[] = near
      ? events.map((e) => ({ ...e, distanceKm: Math.round(haversineKm(near.latitude, near.longitude, e.latitude, e.longitude)) }))
        .filter((e) => e.distanceKm <= radius).sort((a, b) => a.distanceKm - b.distanceKm)
      : events;
    return {
      events: list, provenance, radiusKm: near ? radius : undefined, dataStatus: "LIVE" as DataStatus,
      note: "Disaster events reported by GDACS. These are not local warnings. An empty list does not mean that an area is free of danger.",
    };
  }

  // ── history ──────────────────────────────────────────────────────────────
  async history(location: ResolvedLocation, range: HistoryRange, source: "auto" | "open-meteo" | "nasa-power" = "auto") {
    this.requireLive("Weather history");
    return this.cached(`history:v3:${source}:${this.at(location)}:${range}`, 3600, async () => {
      const reg = getRegistry();
      let fallbackReason: string | undefined;
      if (source !== "nasa-power") {
        try {
          const r = await reg.archive.getHistory(location, range, { timeoutMs: 12_000 });
          return { ...r, dataStatus: (r.points.length > 0 ? "LIVE" : "UNAVAILABLE") as DataStatus };
        } catch (err) {
          if (source === "open-meteo") throw err;
          fallbackReason = (err as Error).message;
        }
      }
      const r = await reg.historical.getRecentHistory(location.latitude, location.longitude, RANGE_DAYS[range], { timeoutMs: 20_000 });
      const points: HistoricalDailyPoint[] = r.daily
        .map((d) => ({ date: d.date, tempMaxC: d.temperatureMax, tempMinC: d.temperatureMin, precipitationMm: d.precipitation, windSpeedMaxKmh: d.windSpeedMaxKmh }))
        .filter((p) => p.tempMaxC !== undefined || p.precipitationMm !== undefined).slice(-RANGE_DAYS[range]);
      const provenance: Provenance = {
        provider: "nasa-power", sourceLabel: "NASA POWER (MERRA-2 reanalysis)", sourceUrl: "https://power.larc.nasa.gov/",
        retrievedAt: r.retrievedAt, validFrom: points[0]?.date ?? "", fallbackReason, isDemo: false,
      };
      return {
        location, range, startDate: points[0]?.date, endDate: points.at(-1)?.date, points, summary: summarizeHistory(points), provenance,
        dataStatus: (points.length > 0 ? "LIVE" : "UNAVAILABLE") as DataStatus,
      };
    });
  }

  // ── model comparison ─────────────────────────────────────────────────────
  async compareModels(location: ResolvedLocation) {
    this.requireLive("Model comparison");
    return this.cached(`models:${this.at(location)}`, 1800, async () => {
      const reg = getRegistry();
      const shape = (fc: WeatherForecast) => ({
        daily: fc.daily.filter((d) => !d.partialDay).slice(0, 5).map((d) => ({ date: d.date, tempMaxC: d.tempMaxC, tempMinC: d.tempMinC, precipitationSumMm: d.precipitationSumMm, windSpeedMaxKmh: d.windSpeedMaxKmh })),
        hourly: fc.hourly.filter((h) => h.time >= toLocalIso(Date.now() - 3_600_000, location.timezone)).slice(0, 72).map((h) => ({ time: h.time, temperatureC: h.temperatureC })),
      });
      const models: ModelForecast[] = await Promise.all([
        ...MODELS.map(async (m): Promise<ModelForecast> => {
          const { meta, ...info } = m;
          const [fc, run] = await Promise.allSettled([
            reg.weather.getForecast(location, { days: 5, model: m.id, timeoutMs: 12_000 }),
            this.cached(`run:${meta}`, 900, () => openMeteoModelRun(meta)),
          ]);
          const known = run.status === "fulfilled" ? run.value : {};
          return fc.status === "fulfilled"
            ? { ...info, run: known, dataStatus: "LIVE", ...shape(fc.value) }
            : { ...info, run: known, dataStatus: "UNAVAILABLE", error: (fc.reason as Error).message, daily: [], hourly: [] };
        }),
        ...reg.weatherFallbacks.map(async (p): Promise<ModelForecast> => {
          const info = { id: p.id, name: "MET Norway", organisation: "Norwegian Meteorological Institute (independent source)" };
          try {
            const fc = await p.getForecast(location, { days: 5 });
            return { ...info, run: { availableAt: fc.generatedAt }, dataStatus: "LIVE", ...shape(fc) };
          } catch (err) {
            return { ...info, run: {}, dataStatus: "UNAVAILABLE", error: (err as Error).message, daily: [], hourly: [] };
          }
        }),
      ]);
      const live = models.filter((m) => m.daily.length > 0);
      return {
        location, models, agreement: live.length >= 2 ? modelAgreement(live) : null, retrievedAt: new Date().toISOString(),
        dataStatus: (live.length === 0 ? "UNAVAILABLE" : live.length < models.length ? "PARTIAL" : "LIVE") as DataStatus,
        message: live.length >= 2
          ? "Models that agree make a forecast more trustworthy, but they can also be wrong together. This is not a probability."
          : "At least two models are needed to judge how certain the forecast is.",
      };
    });
  }

  // ── risk ─────────────────────────────────────────────────────────────────
  async risk(location: ResolvedLocation) {
    const data = await this.d.engine.gatherData(location, "precipitation");
    const [models, flood] = await Promise.all([this.ml(location), data.mode === "live" ? this.flood(location).catch(() => null) : null]);
    return {
      location, risk: data.risk,
      hazards: computeMultiHazardRisk({ weather: data.current, forecast: data.forecast, alerts: data.alerts, hazardType: "heavy_rain" }),
      models, modelStatus: models.some((m) => m.status === "ok") ? "LIVE" : this.d.cfg.mlInferenceUrl ? "UNAVAILABLE" : "NOT_CONFIGURED",
      river: flood?.floodRisk ?? null, alerts: data.alerts, warningsInfo: data.warningsInfo,
      dataStatus: data.dataStatus, componentStatus: data.componentStatus, sources: data.sources, mode: data.mode,
      note: "A computed assessment from forecasts. It is not an official warning or an official probability.",
    };
  }

  /** Trained models for one place. Only answers are cached, so a service that was asleep is asked again. */
  async ml(location: { latitude: number; longitude: number; elevationM?: number }, kinds: readonly MlKind[] = ML_KINDS): Promise<MlPrediction[]> {
    if (getRegistry().mode === "demo") return kinds.map((kind) => ({ kind, status: "unavailable", reason: "Models need live forecasts and are not invented in demo mode.", definition: "", generated_at: new Date().toISOString() }));
    const key = `ml:v4:${this.at(location)}`;
    const known = await this.d.cache.get<MlPrediction[]>(key);
    if (known) return kinds.map((k) => known.find((p) => p.kind === k)!).filter(Boolean);
    const all = await predict({ url: this.d.cfg.mlInferenceUrl, apiKey: this.d.cfg.mlApiKey, timeoutMs: 40_000 }, location);
    if (all.some((p) => p.status === "ok")) await this.d.cache.set(key, all, 1800);
    return all.filter((p) => kinds.includes(p.kind));
  }

  async outdoor(location: ResolvedLocation, activity: Activity) {
    const data = await this.d.engine.gatherData(location, "current_weather");
    return { location, assessment: assessOutdoor(activity, data.current, data.forecast, data.aqi), current: data.current ?? null, alerts: data.alerts, dataStatus: data.dataStatus, sources: data.sources };
  }

  async compareLocations(locations: ResolvedLocation[]) {
    const all = await Promise.all(locations.map((l) => this.d.engine.gatherData(l, "current_weather")));
    return {
      places: all.map((x) => ({ location: x.location, current: x.current ?? null, today: x.forecast?.daily[0] ?? null, aqi: x.aqi?.usAqi ?? null, alerts: x.alerts, warningsInfo: x.warningsInfo, dataStatus: x.dataStatus })),
      comparison: comparePlaces(all), sources: all.flatMap((x) => x.sources),
      dataStatus: combineStatus(all[0]?.mode ?? "live", all.map((x) => x.dataStatus)),
    };
  }

  // ── travel ───────────────────────────────────────────────────────────────
  async travel(from: ResolvedLocation, to: ResolvedLocation, mode: TravelMode, departure: Date) {
    this.requireLive("Trip weather");
    let line: RouteLine;
    if (mode === "driving") {
      try {
        line = roadRoute(await this.osrm.route(from, to, { timeoutMs: 12_000 }));
      } catch (err) {
        logger.warn("Road route unavailable", { error: (err as Error).message });
        throw new UnavailableError("route_unavailable", "No road route could be found between these places right now. Nothing was made up in its place.");
      }
    } else line = straightLine(from, to, mode);
    const stops = waypoints(line, departure.getTime());
    const points = await Promise.all(stops.map(async (p, i): Promise<WaypointWeather> => {
      const location = i === 0 ? from : i === stops.length - 1 ? to : await this.d.engine.locationService.describe(p.latitude, p.longitude);
      const [fc, alerts] = await Promise.all([this.d.engine.fetcher.getForecast(location).catch(() => null), this.d.alerts.getActiveForLocation(location)]);
      const h = fc ? stepAt(fc.hourly, fc.location.timezone, Date.parse(p.eta)) : null;
      const during = alerts.filter((a) => Date.parse(a.expiresAt) > Date.parse(p.eta));
      return {
        ...p, place: location.name, source: fc?.provenance.sourceLabel, hazards: [...warningHazard(during), ...hazardsOf(h)],
        weather: h && { time: h.time, temperatureC: h.temperatureC, precipitationMm: h.precipitationMm, precipitationProbability: h.precipitationProbability, windSpeedKmh: h.windSpeedKmh, windGustKmh: h.windGustKmh, visibilityKm: h.visibilityKm, weatherCode: h.weatherCode, weatherText: h.weatherText },
      };
    }));
    // The straight parts of the line need few points; a long road is thinned for the map.
    const every = Math.max(1, Math.ceil(line.coordinates.length / 600));
    return {
      from, to, mode, departure: departure.toISOString(), arrival: new Date(departure.getTime() + line.durationSeconds * 1000).toISOString(),
      route: { distanceKm: Math.round(line.distanceKm), durationSeconds: line.durationSeconds, basis: line.basis, coordinates: line.coordinates.filter((_, i) => i % every === 0 || i === line.coordinates.length - 1) },
      waypoints: points, summary: summarize(points),
      dataStatus: (points.every((p) => !p.weather) ? "UNAVAILABLE" : points.some((p) => !p.weather) ? "PARTIAL" : "LIVE") as DataStatus,
    };
  }

  // ── agriculture ──────────────────────────────────────────────────────────
  async agriculture(location: ResolvedLocation, input: { crop: string; stage?: string; soil?: string; irrigationAvailable: boolean }): Promise<{ advisory: ReturnType<typeof agricultureEngine.compute>; data: EngineData }> {
    const data = await this.d.engine.gatherData(location, "agriculture");
    return { data, advisory: agricultureEngine.compute({ ...input, stage: input.stage ?? "", location }, { observation: data.current, forecast: data.forecast }) };
  }

  // ── many points at once ──────────────────────────────────────────────────
  private async points(kind: "weather" | "air", wanted: { latitude: number; longitude: number }[]): Promise<PointConditions[]> {
    const cacheKey = (p: { latitude: number; longitude: number }) => `pt:${kind}:${this.at(p)}`;
    const hits = await Promise.all(wanted.map((p) => this.d.cache.get<PointConditions>(cacheKey(p))));
    const missing = wanted.filter((_, i) => !hits[i]);
    const known = hits.filter((h): h is PointConditions => !!h);
    if (missing.length === 0) return known;
    let fresh: PointConditions[] = [];
    const opts = { apiKey: this.d.cfg.openMeteoApiKey, timeoutMs: 12_000 };
    try {
      fresh = await (kind === "air" ? openMeteoAirPoints : openMeteoPoints)(missing, opts);
    } catch (err) {
      const backup = getRegistry().weatherFallbacks[0];
      if (kind === "air" || !backup) {
        if (known.length > 0) return known;
        throw err;
      }
      // One request per point here, so only a few and not all at once.
      const queue = missing.slice(0, 24);
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let p = queue.shift(); p; p = queue.shift()) {
          try {
            const o = await backup.getCurrent({ ...p, name: "", fullLabel: "", source: "grid", isDemo: false, timezone: "UTC" }, { timeoutMs: 8_000 });
            fresh.push({
              ...p, temperatureC: o.temperatureC, humidityPercent: o.humidityPercent, precipitationMm: o.precipitationMm, cloudCoverPercent: o.cloudCoverPercent,
              windSpeedKmh: o.windSpeedKmh, windDirectionDeg: o.windDirectionDeg, windGustKmh: o.windGustKmh, pressureHpa: o.pressureHpa,
              weatherCode: o.weatherCode, weatherText: o.weatherText, isDay: o.isDay, validTime: `${o.timestamp.slice(0, 16)}:00Z`, source: o.provenance.sourceLabel,
            });
          } catch { /* the point stays empty */ }
        }
      }));
      if (fresh.length === 0 && known.length === 0) throw err;
    }
    await Promise.all(fresh.map((p) => this.d.cache.set(cacheKey(p), p, 1800)));
    return [...known, ...fresh];
  }

  async mapGrid(bounds: { west: number; south: number; east: number; north: number }, layer: "weather" | "air") {
    this.requireLive("Map data");
    const { step, points } = gridPoints(bounds);
    const values = points.length > 0 ? await this.points(layer, points) : [];
    const times = values.map((v) => v.validTime).filter((t): t is string => !!t).sort();
    return {
      stepDegrees: step, points: values, requested: points.length, sources: [...new Set(values.map((v) => v.source))],
      validTime: times[0], retrievedAt: new Date().toISOString(),
      dataStatus: (values.length === 0 ? "UNAVAILABLE" : values.length < points.length ? "PARTIAL" : "LIVE") as DataStatus,
      note: "Model values at grid points, not station reports.",
    };
  }

  async global() {
    this.requireLive("The world overview");
    const values = await this.points("weather", CAPITALS);
    const cities = CAPITALS.flatMap((c) => {
      const v = values.find((x) => x.latitude === c.latitude && x.longitude === c.longitude);
      return v ? [{ ...c, ...v, localTime: toLocalIso(Date.now(), c.timezone) }] : [];
    });
    return { cities, requested: CAPITALS.length, dataStatus: (cities.length < CAPITALS.length ? "PARTIAL" : "LIVE") as DataStatus, sources: [...new Set(values.map((v) => v.source))] };
  }

  async nearby(location: ResolvedLocation, radiusKm: number) {
    this.requireLive("Nearby weather");
    const names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
    const ring = names.map((direction, i) => {
      const angle = (i * Math.PI) / 4;
      const latitude = Math.max(-89, Math.min(89, location.latitude + (radiusKm / 111) * Math.cos(angle)));
      const lon = location.longitude + (radiusKm / (111 * Math.max(0.05, Math.cos((location.latitude * Math.PI) / 180)))) * Math.sin(angle);
      return { direction, latitude: Math.round(latitude * 100) / 100, longitude: Math.round((((lon + 540) % 360) - 180) * 100) / 100 };
    });
    const values = await this.points("weather", ring);
    return {
      location, radiusKm, dataStatus: (values.length < ring.length ? "PARTIAL" : "LIVE") as DataStatus,
      points: ring.flatMap((r) => { const v = values.find((x) => x.latitude === r.latitude && x.longitude === r.longitude); return v ? [{ ...v, direction: r.direction, distanceKm: radiusKm }] : []; }),
    };
  }
}

