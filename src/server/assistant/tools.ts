/**
 * WeatherGPT — the assistant's tools.
 *
 * Each tool calls the same service the HTTP API uses. A language model may choose tools
 * and arguments, but only values returned here can appear in an answer. A tool that fails
 * says so; it never returns a stand-in value.
 */
import { z } from "zod";
import type { Intelligence } from "../services/intelligence";
import type { WeatherGPTEngine } from "../engine";
import type { AlertService } from "../services/alertsService";
import type { ResolvedLocation } from "../core/models";
import { ACTIVITIES } from "../services/activity";
import { agricultureEngine } from "../services/agricultureEngine";
import { departureTime } from "../services/travel";
import { getMapLayers } from "../services/mapLayers";
import type { CacheService } from "../cache";
import { searchHybrid, type Embed } from "../rag/verifiedCorpus";
import type { LLMToolDef } from "../gateway/llmGateway";

export type DataKind = "model_estimate_now" | "forecast" | "reanalysis_history" | "station_measurement" | "official_warning" | "disaster_event" | "computed_assessment" | "reference" | "place";

export interface Citation {
  label: string;
  url?: string;
  retrievedAt?: string;
  publishedAt?: string;
  kind: DataKind;
}

export interface ToolRun {
  tool: ToolName;
  args: Record<string, unknown>;
  status: "ok" | "unavailable" | "needs_clarification" | "invalid";
  message?: string;
  data?: any;
  citations: Citation[];
  durationMs: number;
}

export interface ToolContext {
  engine: WeatherGPTEngine;
  intel: Intelligence;
  alerts: AlertService;
  cache: CacheService;
  /** optional meaning-based search in the reference library */
  embed?: Embed | null;
  /** the place the person has selected; undefined when none was shared */
  current?: ResolvedLocation;
}

export class NeedsClarification extends Error {
  constructor(public place: string, public candidates: ResolvedLocation[]) {
    super(`"${place}" fits several places`);
  }
}
export class PlaceNotFound extends Error {
  constructor(public place: string, public down: boolean) {
    super(down ? "Place search is not available" : `No place called "${place}" was found`);
  }
}

const where = z.object({ location: z.string().max(200).optional().describe("Place name or \"lat,lon\". Leave out for the person's selected place.") });
const cropIds = agricultureEngine.listCrops().map((c) => c.id) as [string, ...string[]];

export async function resolvePlace(ctx: ToolContext, text?: string): Promise<ResolvedLocation> {
  if (!text?.trim()) {
    if (ctx.current) return ctx.current;
    throw new PlaceNotFound("", false);
  }
  if (ctx.current && [ctx.current.name, ctx.current.fullLabel].some((n) => n.toLowerCase() === text.trim().toLowerCase())) return ctx.current;
  const r = await ctx.engine.locationService.resolveDetailed(text);
  if (r.status === "resolved") return r.location;
  if (r.status === "ambiguous") throw new NeedsClarification(text, r.candidates);
  throw new PlaceNotFound(text, r.status === "unavailable");
}

const cite = (kind: DataKind, p?: { sourceLabel: string; sourceUrl?: string; retrievedAt?: string }): Citation[] =>
  p ? [{ kind, label: p.sourceLabel, url: p.sourceUrl, retrievedAt: p.retrievedAt }] : [];
const placeOut = (l: ResolvedLocation) => ({ name: l.name, state: l.state, country: l.country, latitude: l.latitude, longitude: l.longitude, timezone: l.timezone, fullLabel: l.fullLabel });

type Out = { data: unknown; citations?: Citation[]; unavailable?: string };
const tool = <S extends z.ZodType>(description: string, schema: S, run: (args: z.infer<S>, ctx: ToolContext) => Promise<Out>) => ({ description, schema, run: run as (args: any, ctx: ToolContext) => Promise<Out> });

export const TOOLS = {
  getCurrentLocation: tool("The place the person has selected or shared. Never guess one.", z.object({}), async (_a, ctx) =>
    ctx.current ? { data: placeOut(ctx.current) } : { data: null, unavailable: "No location was shared or selected." }),

  searchLocations: tool("Find places by name, worldwide.", z.object({ query: z.string().min(1).max(200) }), async ({ query }, ctx) => ({
    data: (await ctx.engine.locationService.searchMany(query)).map(placeOut),
  })),

  getWeather: tool("Current conditions from a weather model (not a station reading), plus active official warnings.", where, async ({ location }, ctx) => {
    const l = await resolvePlace(ctx, location);
    const d = await ctx.engine.gatherData(l, "current_weather");
    return { data: d, citations: [...cite("model_estimate_now", d.current?.provenance), ...warningCitations(d.alerts)], unavailable: d.current ? undefined : "current weather" };
  }),

  getHourlyForecast: tool("Hour-by-hour forecast, up to 72 hours.", where.extend({ hours: z.number().int().min(1).max(72).default(24) }), async ({ location, hours }, ctx) => {
    const l = await resolvePlace(ctx, location);
    const fc = await ctx.engine.fetcher.getForecast(l);
    const { next24h } = await import("../services/riskEngine");
    return { data: { location: placeOut(l), hourly: next24h(fc, hours) }, citations: cite("forecast", fc.provenance) };
  }),

  getDailyForecast: tool("Daily forecast, up to 7 days.", where.extend({ days: z.number().int().min(1).max(7).default(7) }), async ({ location, days }, ctx) => {
    const l = await resolvePlace(ctx, location);
    const fc = await ctx.engine.fetcher.getForecast(l);
    return { data: { location: placeOut(l), daily: fc.daily.slice(0, days) }, citations: cite("forecast", fc.provenance) };
  }),

  getHistoricalWeather: tool("Past daily weather from reanalysis.", where.extend({ range: z.enum(["yesterday", "7d", "30d", "90d", "1y"]).default("7d") }), async ({ location, range }, ctx) => {
    const h = await ctx.intel.history(await resolvePlace(ctx, location), range);
    return { data: { ...h, location: placeOut(h.location) }, citations: cite("reanalysis_history", h.provenance) };
  }),

  getAirQuality: tool("Modelled air quality index and, where configured, measured station concentrations.", where, async ({ location }, ctx) => {
    const a = await ctx.intel.airQuality(await resolvePlace(ctx, location));
    return { data: a, citations: [...cite("model_estimate_now", a.aqi?.provenance), ...cite("station_measurement", a.stations.length > 0 ? a.stationProvenance : undefined)], unavailable: a.aqi || a.stations.length > 0 ? undefined : "air quality" };
  }),

  getOfficialAlerts: tool("Active official warnings for a place, how complete the check was, and disaster events nearby (which are not local warnings).", where, async ({ location }, ctx) => {
    const l = await resolvePlace(ctx, location);
    const [alerts, events] = await Promise.all([ctx.alerts.getActiveForLocation(l), ctx.intel.hazards({ latitude: l.latitude, longitude: l.longitude, radiusKm: 500 }).catch(() => null)]);
    return { data: { location: placeOut(l), alerts, warningsInfo: ctx.alerts.getWarningsInfo(l), events: events?.events ?? null, radiusKm: 500 }, citations: [...warningCitations(alerts), ...cite("disaster_event", events?.provenance)] };
  }),

  getWeatherMapData: tool("Which map layers are available now (radar, satellite) and how old they are.", z.object({}), async (_a, ctx) => {
    const m = await getMapLayers(ctx.cache);
    return { data: { radar: { available: m.radar.available, latestFrameTime: m.radar.latestFrameTime }, satellite: m.satellite.map((s) => ({ label: s.label, available: s.available, imageTime: s.imageTime })) } };
  }),

  getMarineForecast: tool("Sea state from a wave model. Not for navigation.", where, async ({ location }, ctx) => {
    const m = await ctx.intel.marine(await resolvePlace(ctx, location));
    return { data: { ...m, location: placeOut(m.location) }, citations: cite("forecast", m.provenance), unavailable: m.isAvailable ? undefined : "sea state (the place may be inland)" };
  }),

  getFloodForecast: tool("River discharge forecast compared with the past month.", where, async ({ location }, ctx) => {
    const f = await ctx.intel.flood(await resolvePlace(ctx, location));
    if (!f) return { data: null, citations: [], unavailable: "river discharge" };
    return { data: { ...f, location: placeOut(f.location) }, citations: cite("forecast", f.provenance) };
  }),

  compareLocations: tool("Compare weather in 2 to 4 places.", z.object({ locations: z.array(z.string().max(200)).min(2).max(4) }), async ({ locations }, ctx) => {
    const c = await ctx.intel.compareLocations(await Promise.all(locations.map((x: string) => resolvePlace(ctx, x))));
    return { data: c, citations: uniq(c.sources.map((s) => ({ kind: "model_estimate_now" as const, label: s.label, retrievedAt: s.retrievedAt }))) };
  }),

  analyzeTravelRoute: tool("Weather along a trip at the time of passing. It knows nothing about road closures.", z.object({
    from: z.string().max(200).optional(), to: z.string().min(1).max(200), mode: z.enum(["driving", "train", "flight"]).default("driving"), departure: z.string().max(40).optional().describe("Local time at the start, YYYY-MM-DDTHH:mm, or tomorrow. Leave out for now"),
  }), async ({ from, to, mode, departure }, ctx) => {
    const [a, b] = await Promise.all([resolvePlace(ctx, from), resolvePlace(ctx, to)]);
    const t = await ctx.intel.travel(a, b, mode, departureTime(departure, a.timezone));
    const { route: { coordinates: _c, ...route }, ...rest } = t;
    return { data: { ...rest, route }, citations: uniq(t.waypoints.filter((w) => w.source).map((w) => ({ kind: "forecast" as const, label: w.source! }))) };
  }),

  analyzeAgricultureRisk: tool("Weather-based field advice for a crop and stage. It never names products or doses.", where.extend({ crop: z.enum(cropIds), stage: z.string().max(40).optional() }), async ({ location, crop, stage }, ctx) => {
    const r = await ctx.intel.agriculture(await resolvePlace(ctx, location), { crop, stage, irrigationAvailable: true });
    return { data: { location: placeOut(r.data.location), advisory: r.advisory }, citations: [{ kind: "computed_assessment", label: "WeatherGPT crop rules" }, ...cite("forecast", r.data.forecast?.provenance)] };
  }),

  analyzeOutdoorRisk: tool("How suitable the weather is for an outdoor activity, and the best time today.", where.extend({ activity: z.enum(ACTIVITIES).default("general") }), async ({ location, activity }, ctx) => {
    const o = await ctx.intel.outdoor(await resolvePlace(ctx, location), activity);
    return { data: { ...o, location: placeOut(o.location), current: undefined }, citations: [{ kind: "computed_assessment", label: "WeatherGPT outdoor rules" }, ...uniq(o.sources.map((s) => ({ kind: "forecast" as const, label: s.label, retrievedAt: s.retrievedAt })))] };
  }),

  getForecastConfidence: tool("How far independent forecast models agree for the coming days.", where, async ({ location }, ctx) => {
    const m = await ctx.intel.compareModels(await resolvePlace(ctx, location));
    return {
      data: { location: placeOut(m.location), models: m.models.map((x) => ({ name: x.name, status: x.dataStatus, initializedAt: x.run.initializedAt, daily: x.daily.slice(0, 5) })), agreement: m.agreement, message: m.message },
      citations: m.models.filter((x) => x.daily.length > 0).map((x) => ({ kind: "forecast" as const, label: x.name, retrievedAt: m.retrievedAt })), unavailable: m.agreement ? undefined : "model comparison",
    };
  }),

  searchKnowledge: tool("Look up definitions, thresholds and safety guidance in a small library of official publications.", z.object({ query: z.string().min(2).max(300) }), async ({ query }, ctx) => {
    const { hits } = await searchHybrid(query, ctx.embed ?? null);
    return { data: hits, citations: hits.map((h) => ({ kind: "reference" as const, label: `${h.publisher}: ${h.title}`, url: h.url, publishedAt: h.publishedAt, retrievedAt: h.retrievedAt })), unavailable: hits.length ? undefined : "reference" };
  }),
};
export type ToolName = keyof typeof TOOLS;

function uniq(list: Citation[]): Citation[] {
  return [...new Map(list.map((c) => [`${c.kind}|${c.label}`, c])).values()];
}
function warningCitations(alerts: { source: string; originalUrl?: string; issuedAt: string; authority?: string }[]): Citation[] {
  return uniq(alerts.map((a) => ({ kind: "official_warning" as const, label: a.authority ? `${a.authority} via ${a.source}` : a.source, url: a.originalUrl, publishedAt: a.issuedAt })));
}

export const toolDefinitions = (): LLMToolDef[] =>
  Object.entries(TOOLS).map(([name, t]) => {
    const { $schema: _s, ...parameters } = z.toJSONSchema(t.schema, { io: "input" }) as Record<string, unknown>;
    return { name, description: t.description, parameters };
  });

/** Runs one tool. Place problems are thrown when `strict`, so the caller can ask the person. */
export async function runTool(name: string, args: unknown, ctx: ToolContext, strict = false): Promise<ToolRun> {
  const started = Date.now();
  const base = { tool: name as ToolName, args: (args ?? {}) as Record<string, unknown>, citations: [] as Citation[] };
  const done = (r: Pick<ToolRun, "status"> & Partial<ToolRun>): ToolRun => ({ ...base, ...r, durationMs: Date.now() - started });
  if (!Object.hasOwn(TOOLS, name)) return done({ status: "invalid", message: `Unknown tool ${name}` });
  const t = TOOLS[name as ToolName];
  const parsed = t.schema.safeParse(args ?? {});
  if (!parsed.success) return done({ status: "invalid", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  try {
    const out = await t.run(parsed.data, ctx);
    return done({ status: out.unavailable ? "unavailable" : "ok", message: out.unavailable && `Not available: ${out.unavailable}`, data: out.data, citations: out.citations ?? [], args: parsed.data as Record<string, unknown> });
  } catch (err) {
    if (err instanceof NeedsClarification) {
      if (strict) throw err;
      return done({ status: "needs_clarification", message: err.message, data: err.candidates.map(placeOut) });
    }
    if (err instanceof PlaceNotFound && strict) throw err;
    return done({ status: "unavailable", message: (err as Error).message });
  }
}
