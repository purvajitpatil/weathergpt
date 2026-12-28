/**
 * WeatherGPT — the tools an agent may ask for.
 *
 * Every tool has an input schema, an output schema, a scope, a time limit and a short form of its result for the
 * model. The scope is checked against the signed run token (runToken.ts), and a tool that changes something also
 * needs an approval that only the person can give. The model has no other way to reach data.
 */
import { z } from "zod";
import type { ResolvedLocation } from "../core/models";
import { getMapLayers } from "../services/mapLayers";
import { timezoneForCoordinates } from "../providers/geocoding";
import { toLocalIso } from "../utils/localTime";
import { ACTIVITIES } from "../services/activity";
import { agricultureEngine } from "../services/agricultureEngine";
import { logger } from "../logger";
import { metricsCollector } from "../metrics";
import { inspectForPromptInjection } from "../safety/promptGuard";
import { NeedsClarification, PlaceNotFound, resolvePlace, TOOLS, type Citation, type ToolContext, type ToolName } from "../assistant/tools";
import type { MlKind, MlPrediction } from "../services/mlClient";
import { conditionSchema, describeSpec, readSpec, windowSchema, type TaskSpec } from "./monitoring";
import type { AgentStore, Task } from "./taskStore";

export type Scope = "weather:read" | "tasks:read" | "tasks:write";
export interface AgentToolContext extends ToolContext {
  sessionId: string;
  executionId: string;
  scopes: Scope[];
  store: AgentStore;
}
export interface AgentToolRun {
  name: string;
  args: Record<string, unknown>;
  status: "ok" | "unavailable" | "needs_clarification" | "invalid" | "forbidden" | "approval_required";
  message?: string;
  /** what the model sees and what its answer is checked against */
  data?: any;
  citations: Citation[];
  approval?: { id: string; action: string; summary: string; spec: TaskSpec; taskId?: string; expiresAt: string };
  durationMs: number;
  at: string;
}

type Out = { data: unknown; citations?: Citation[]; unavailable?: string; approval?: AgentToolRun["approval"] };
interface AgentTool { description: string; scope: Scope; timeoutMs: number; input: z.ZodType; output: z.ZodType; needsApproval: boolean; run: (args: any, ctx: AgentToolContext) => Promise<Out> }

const place = z.object({ name: z.string(), country: z.string().optional() }).loose();
const loc = { location: z.string().max(200).optional().describe('Place name or "lat,lon". Leave out for the place already settled for this question.') };
const iso = z.string();
const num = z.number().optional();

const def = <S extends z.ZodType>(description: string, input: S, output: z.ZodType, run: (args: z.infer<S>, ctx: AgentToolContext) => Promise<Out>, o: Partial<Pick<AgentTool, "scope" | "timeoutMs" | "needsApproval">> = {}): AgentTool =>
  ({ description, input, output, run: run as AgentTool["run"], scope: o.scope ?? "weather:read", timeoutMs: o.timeoutMs ?? 20_000, needsApproval: o.needsApproval ?? false });

/** Runs one of the tools the assistant already had, and shortens its result. */
async function base(name: ToolName, args: Record<string, unknown>, ctx: AgentToolContext, brief: (d: any) => unknown): Promise<Out> {
  const t = TOOLS[name];
  const r = await t.run(t.schema.parse(args) as any, ctx);
  return { data: r.data === null || r.data === undefined ? null : brief(r.data), citations: r.citations, unavailable: r.unavailable };
}

const at = (l: ResolvedLocation) => ({ name: l.name, state: l.state, country: l.country, timezone: l.timezone });
const pick = <T extends object>(o: T | undefined | null, keys: (keyof T & string)[]) => Object.fromEntries(keys.flatMap((k) => (o?.[k] === undefined || o[k] === null ? [] : [[k, o[k]]])));
const prov = (p?: { sourceLabel: string; retrievedAt?: string }) => p && { source: p.sourceLabel, retrieved_at: p.retrievedAt };
const HOUR = ["time", "stepHours", "temperatureC", "feelsLikeC", "precipitationProbability", "precipitationMm", "windSpeedKmh", "windGustKmh", "weatherText"] as const;
const DAY = ["date", "partialDay", "tempMaxC", "tempMinC", "precipitationProbabilityMax", "precipitationSumMm", "windSpeedMaxKmh", "windGustsMaxKmh", "uvIndexMax", "weatherText"] as const;
/** Every hour for the first twelve, then every third, so that three days fit into a small prompt. */
const thin = (h: any[]) => h.filter((_, i) => i < 12 || i % 3 === 0).map((x) => pick(x, [...HOUR]));
const warningOut = (a: any) => ({ ...pick(a, ["title", "severity", "authority", "source", "issuedAt", "expiresAt", "affectedAreas"]), kind: "official_warning", description: String(a.description ?? "").slice(0, 400), instructions: a.instructions?.slice(0, 3) });

/** Model output for the model: what it is, how good it is, and what it is not. */
/** The model must not have to convert time zones. */
const clock = (iso: string, lat: number, lon: number) => toLocalIso(Date.parse(iso), timezoneForCoordinates(lat, lon));
const mlOut = (p: MlPrediction, tz = "UTC") => ({
  kind: "ml_derived_risk", status: p.status, reason: p.reason, definition: p.definition, model: p.model && `${p.model.name} ${p.model.version}`,
  windows: p.windows?.map((w) => ({ start: toLocalIso(Date.parse(w.start), tz), end: toLocalIso(Date.parse(w.end), tz), probability_percent: Math.round(w.probability * 100), usual_chance_percent: w.climatology === undefined ? undefined : Math.round(w.climatology * 100), gfs_forecast_mm: w.unit === "mm" ? w.forecast_amount : undefined, gfs_forecast_wind_kmh: w.unit === "km/h" ? w.forecast_amount : undefined })),
  hours: p.hours?.filter((_, i) => i % 2 === 0), anomaly: p.anomaly, skill: p.skill, notes: p.notes, forecast_run: p.source?.run,
});
const mlCite = (p: MlPrediction): Citation[] => (p.status !== "ok" ? [] : [
  { kind: "computed_assessment", label: `WeatherGPT model ${p.model?.name ?? p.kind} ${p.model?.version ?? ""}`.trim(), retrievedAt: p.generated_at },
  ...(p.source ? [{ kind: p.kind === "anomaly-detection" ? "station_measurement" as const : "forecast" as const, label: p.source.label, url: p.source.url, retrievedAt: p.source.run }] : []),
]);
const ml = (description: string, kinds: MlKind[]) => def(description, z.object(loc), z.object({ location: place, predictions: z.array(z.object({ kind: z.literal("ml_derived_risk"), status: z.string() }).loose()) }), async ({ location }, ctx) => {
  const l = await resolvePlace(ctx, location);
  const found = await ctx.intel.ml(l, kinds);
  return {
    data: { location: at(l), note: "A statistical estimate by WeatherGPT. It is not an official warning.", predictions: found.map((p) => mlOut(p, l.timezone)) }, citations: found.flatMap(mlCite),
    unavailable: found.some((p) => p.status === "ok") ? undefined : found[0]?.reason ?? "The model",
  };
}, { timeoutMs: 45_000 });

// ── monitoring ───────────────────────────────────────────────────────────────
const taskOut = (t: Task) => ({
  id: t.id, title: t.title, status: t.status, description: describeSpec(t.spec), next_check: t.status === "active" ? t.nextRunAt : undefined, ends: t.expiresAt, last_check: t.lastRunAt,
  last_values: t.state.last?.seen.map((s) => ({ metric: s.metric, [`${s.metric}_value`]: s.value, time: s.time })), last_error: t.state.lastError,
});
const taskShape = z.object({ id: z.uuid(), title: z.string(), status: z.string(), description: z.string(), ends: iso }).loose();
const taskInput = z.object({
  ...loc,
  title: z.string().max(120).optional().describe("Short name for the list, in the person's language"),
  conditions: z.array(conditionSchema).min(1).max(4).describe("official_warning uses 1 = yellow, 2 = orange, 3 = red"),
  match: z.enum(["any", "all"]).optional(),
  window: windowSchema.describe("Times are local to the place"),
  interval_minutes: z.number().int().min(30).max(1440).optional().describe("How often to check. 60 unless asked otherwise"),
  expires_in_days: z.number().int().min(1).max(90).optional().describe("7 unless asked otherwise"),
});
export type TaskInput = z.infer<typeof taskInput>;
export const taskInputSchema = taskInput;

export async function specFrom(a: TaskInput, ctx: Pick<ToolContext, "engine" | "current">): Promise<TaskSpec> {
  const l = await resolvePlace(ctx as ToolContext, a.location);
  return readSpec({
    place: { name: l.name, latitude: l.latitude, longitude: l.longitude, ...pick(l, ["timezone", "countryCode", "state", "district"]) }, conditions: a.conditions, match: a.match, window: a.window,
    intervalMinutes: a.interval_minutes, expiresAt: a.expires_in_days ? new Date(Date.now() + a.expires_in_days * 86_400_000).toISOString() : undefined,
  });
}

async function askApproval(ctx: AgentToolContext, action: string, title: string, spec: TaskSpec, taskId?: string): Promise<Out> {
  const a = await ctx.store.createApproval({ sessionId: ctx.sessionId, executionId: ctx.executionId, action, payload: { title, spec, taskId } });
  await ctx.store.audit(ctx.sessionId, "agent", `${action}.proposed`, a.id);
  return { data: { proposal: describeSpec(spec), approval_needed: true }, approval: { id: a.id, action, summary: describeSpec(spec), spec, taskId, expiresAt: a.expiresAt } };
}

export const AGENT_TOOLS = {
  search_location: def("Find places by name, worldwide.", z.object({ query: z.string().min(1).max(200) }), z.object({ places: z.array(place) }), (a, ctx) =>
    base("searchLocations", a, ctx, (d) => ({ places: d.slice(0, 6).map((p: any) => pick(p, ["name", "state", "country", "timezone"])) }))),

  get_current_weather: def("Weather now, from a numerical model (not a station reading).", z.object(loc), z.object({ location: place, current: z.object({}).loose() }).loose(), (a, ctx) =>
    base("getWeather", a, ctx, (d) => ({ location: at(d.location), kind: "model_estimate_now", current: { ...pick(d.current, ["timestamp", "temperatureC", "feelsLikeC", "humidityPercent", "precipitationMm", "windSpeedKmh", "windGustKmh", "windDirectionDeg", "cloudCoverPercent", "visibilityKm", "uvIndex", "pressureHpa", "weatherText"]) }, ...prov(d.current?.provenance) }))),

  get_hourly_forecast: def("Forecast by the hour, up to 72 hours.", z.object({ ...loc, hours: z.number().int().min(1).max(72).default(24) }), z.object({ location: place, hourly: z.array(z.object({ time: z.string() }).loose()) }).loose(), (a, ctx) =>
    base("getHourlyForecast", a, ctx, (d) => ({ location: at(d.location), kind: "numerical_forecast", hourly: thin(d.hourly) }))),

  get_daily_forecast: def("Forecast by the day, up to 7 days.", z.object({ ...loc, days: z.number().int().min(1).max(7).default(7) }), z.object({ location: place, daily: z.array(z.object({ date: z.string() }).loose()) }).loose(), (a, ctx) =>
    base("getDailyForecast", a, ctx, (d) => ({ location: at(d.location), kind: "numerical_forecast", daily: d.daily.map((x: any) => pick(x, [...DAY])) }))),

  get_weather_history: def("Past daily weather from reanalysis archives. Never a forecast.", z.object({ ...loc, range: z.enum(["yesterday", "7d", "30d", "90d", "1y"]).default("7d") }), z.object({ location: place, summary: z.object({}).loose().nullish() }).loose(), (a, ctx) =>
    base("getHistoricalWeather", a, ctx, (d) => ({ location: at(d.location), kind: "past_reanalysis", start: d.startDate, end: d.endDate, summary: d.summary, days: d.points.slice(-10) })), { timeoutMs: 30_000 }),

  compare_forecast_models: def("Compare independent forecast models (ECMWF, GFS, ICON, MET Norway) for the coming days and say how far apart they are.", z.object(loc), z.object({ location: place, models: z.array(z.object({ name: z.string() }).loose()) }).loose(), (a, ctx) =>
    base("getForecastConfidence", a, ctx, (d) => ({ location: at(d.location), kind: "numerical_forecast", models: d.models.map((m: any) => ({ name: m.name, status: m.status, started: m.initializedAt, daily: m.daily.slice(0, 4) })), spread: d.agreement?.slice(0, 4), note: d.message })), { timeoutMs: 30_000 }),

  get_air_quality: def("Air quality: modelled index and, where configured, measured concentrations.", z.object(loc), z.object({ location: place }).loose(), (a, ctx) =>
    base("getAirQuality", a, ctx, (d) => ({ location: at(d.location), modelled: d.aqi && { kind: "model_estimate_now", ...pick(d.aqi, ["timestamp", "usAqi", "pm25", "pm10", "no2", "o3"]), indices: d.aqi.indices?.slice(0, 4).map((i: any) => pick(i, ["standard", "label", "value", "category"] as any)), next_hours: d.aqi.hourly?.filter((_: unknown, i: number) => i % 6 === 0).slice(0, 8) }, measured: d.stations.slice(0, 3), measured_status: d.stationStatus }))),

  get_weather_warnings: def("Active official warnings for a place, whether the check was complete, and reported disasters within 500 km (those are not local warnings).", z.object(loc), z.object({ location: place, alerts: z.array(z.object({ title: z.string(), severity: z.string() }).loose()), check: z.object({ status: z.string() }).loose() }).loose(), (a, ctx) =>
    base("getOfficialAlerts", a, ctx, (d) => ({ location: at(d.location), alerts: d.alerts.slice(0, 5).map(warningOut), check: pick(d.warningsInfo, ["status", "message", "checkedAt", "coversLocation"]), disaster_events: d.events?.slice(0, 3).map((e: any) => pick(e, ["title", "type", "level", "distanceKm", "fromDate"] as any)) }))),

  get_weather_radar: def("Is rain radar available on the map, and how old is the last picture? It gives no values for a place.", z.object({}), z.object({ available: z.boolean() }).loose(), async (_a, ctx) => {
    const r = (await getMapLayers(ctx.cache)).radar;
    return { data: { kind: "observation", ...pick(r, ["available", "label", "latestFrameTime", "coverage", "message"]), where: "Weather Map page" }, citations: r.available ? [{ kind: "station_measurement", label: r.attribution, url: r.attributionUrl, retrievedAt: r.latestFrameTime }] : [], unavailable: r.available ? undefined : "radar" };
  }),
  get_weather_satellite: def("Which satellite pictures are available on the map, and when they were taken.", z.object({}), z.object({ layers: z.array(z.object({ label: z.string(), available: z.boolean() }).loose()) }).loose(), async (_a, ctx) => {
    const s = (await getMapLayers(ctx.cache)).satellite;
    return { data: { kind: "observation", layers: s.map((x) => pick(x, ["label", "available", "imageTime", "ageHours", "coverage"])), where: "Weather Map page" }, citations: s.some((x) => x.available) ? [{ kind: "station_measurement", label: "NASA EOSDIS GIBS", url: "https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api" }] : [], unavailable: s.some((x) => x.available) ? undefined : "satellite pictures" };
  }),

  calculate_weather_risk: def("Rule-based risk level for the next 24 hours with its reasons. Not an official warning and not a probability.", z.object(loc), z.object({ location: place, kind: z.literal("rule_based_risk") }).loose(), async ({ location }, ctx) => {
    const l = await resolvePlace(ctx, location);
    const d = await ctx.engine.gatherData(l, "precipitation");
    return {
      data: { location: at(l), kind: "rule_based_risk", risk: d.risk && pick(d.risk, ["riskLevel", "riskScore", "reasonCodes", "missingInputs", "officialAlertSeverity", "windowStart", "windowEnd"]), note: "A score from fixed rules. It is not a probability and not an official warning." },
      citations: [{ kind: "computed_assessment", label: "WeatherGPT risk rules" }, ...d.sources.map((s) => ({ kind: "forecast" as const, label: s.label, url: s.url, retrievedAt: s.retrievedAt }))], unavailable: d.risk ? undefined : "risk inputs",
    };
  }),
  predict_rain_risk: ml("Trained model: chance of at least 1 mm, and of heavy rain, for each of the next two days.", ["rain-risk", "heavy-rain-risk"]),
  predict_temperature_error: ml("Trained model: how far off the GFS temperature forecast is likely to be here, and the corrected GFS value.", ["temperature-correction", "forecast-confidence"]),
  predict_wind_risk: ml("Trained model: chance of wind of 39 km/h or more (Beaufort 6) for each of the next two days.", ["wind-risk"]),
  detect_weather_anomaly: ml("Is the latest station temperature unusual for this time of the year?", ["anomaly-detection"]),

  evaluate_travel_weather: def("Weather along a trip at the time of passing, and the daily forecast at the destination. It knows nothing about road closures, traffic, trains or flights.", z.object({
    from: z.string().max(200).optional(), to: z.string().min(1).max(200), mode: z.enum(["driving", "train", "flight"]).default("driving"),
    departure: z.string().max(40).optional().describe("Local time at the start, YYYY-MM-DDTHH:mm, up to 6 days ahead, or tomorrow. Leave out for now"), days_there: z.number().int().min(1).max(7).default(1),
  }), z.object({ from: z.string(), to: z.string(), stops: z.array(z.object({ place: z.string() }).loose()) }).loose(), async ({ days_there, ...a }, ctx) => {
    const trip = await base("analyzeTravelRoute", a, ctx, (d) => d);
    const t = trip.data as any;
    const there = await ctx.engine.fetcher.getForecast(t.to).catch(() => null);
    const first = String(t.waypoints.at(-1)?.weather?.time ?? "").slice(0, 10);
    const daily = there?.daily.filter((x) => !first || x.date >= first).slice(0, days_there);
    return {
      data: {
        from: t.from.name, to: t.to.name, mode: t.mode, departure: clock(t.departure, t.from.latitude, t.from.longitude), arrival: clock(t.arrival, t.to.latitude, t.to.longitude), times: "local time at each place", distance_km: t.route.distanceKm, basis: t.route.basis, summary: t.summary, kind: "numerical_forecast",
        stops: t.waypoints.map((w: any) => ({ place: w.place, eta: clock(w.eta, w.latitude, w.longitude), weather: pick(w.weather, [...HOUR]), hazards: w.hazards.map((h: any) => pick(h, ["level", "detail"] as any)) })), destination_days: daily?.map((x) => pick(x, [...DAY])),
        note: "Weather only. Road, rail and air traffic are not checked.",
      },
      citations: [...(trip.citations ?? []), ...(there ? [{ kind: "forecast" as const, label: there.provenance.sourceLabel, url: there.provenance.sourceUrl, retrievedAt: there.provenance.retrievedAt }] : [])],
    };
  }, { timeoutMs: 45_000 }),
  evaluate_outdoor_conditions: def("How suitable the weather is for an outdoor activity, and the best time in the next 24 hours.", z.object({ ...loc, activity: z.enum(ACTIVITIES).default("general") }), z.object({ location: place, assessment: z.object({}).loose() }).loose(), (a, ctx) =>
    base("analyzeOutdoorRisk", a, ctx, (d) => ({ location: at(d.location), kind: "rule_based_assessment", assessment: d.assessment }))),
  evaluate_agricultural_conditions: def("Field advice for a crop from the weather. It never names products or doses.", z.object({ ...loc, crop: z.enum(agricultureEngine.listCrops().map((c) => c.id) as [string, ...string[]]), stage: z.string().max(40).optional() }), z.object({ location: place, advisory: z.object({ action: z.string() }).loose() }).loose(), (a, ctx) =>
    base("analyzeAgricultureRisk", a, ctx, (d) => ({ location: at(d.location), kind: "rule_based_assessment", advisory: pick(d.advisory, ["crop", "stage", "action", "actionReason", "riskLevel", "window", "furtherAdvice", "fieldTasks", "missingInputs", "inputs", "disclaimer"]) }))),

  get_marine_forecast: def("Sea state from a wave model. Not for navigation.", z.object(loc), z.object({ location: place }).loose(), (a, ctx) => base("getMarineForecast", a, ctx, (d) => ({ kind: "numerical_forecast", ...JSON.parse(JSON.stringify({ ...d, location: at(d.location), hourly: d.hourly?.slice(0, 8), daily: d.daily?.slice(0, 4) })) }))),
  get_flood_forecast: def("River discharge forecast compared with the past month.", z.object(loc), z.object({ location: place }).loose(), (a, ctx) => base("getFloodForecast", a, ctx, (d) => ({ kind: "numerical_forecast", ...JSON.parse(JSON.stringify({ ...d, location: at(d.location), daily: d.daily?.slice(0, 7) })) }))),
  compare_locations: def("Compare the weather in 2 to 4 places.", z.object({ locations: z.array(z.string().max(200)).min(2).max(4) }), z.object({ places: z.array(z.string()), rows: z.array(z.object({}).loose()) }).loose(), (a, ctx) =>
    base("compareLocations", a, ctx, (d) => ({ places: d.places.map((p: any) => p.location.name), rows: d.comparison.rows }))),
  search_knowledge: def("Definitions, thresholds and safety guidance from official publications. For explanations only, never for current weather.", z.object({ query: z.string().min(2).max(300) }), z.object({ entries: z.array(z.object({ title: z.string() }).loose()) }).loose(), (a, ctx) =>
    base("searchKnowledge", a, ctx, (d) => ({ kind: "reference", entries: d.slice(0, 3).map((h: any) => ({ title: h.title, publisher: h.publisher, url: h.url, published: h.publishedAt, text: String(h.content ?? h.text ?? "").slice(0, 900) })) }))),

  create_monitoring_task: def("Propose a background watch on the weather. The person must approve it before it starts.", taskInput, z.object({ proposal: z.string(), approval_needed: z.literal(true) }), async (a, ctx) => {
    const spec = await specFrom(a, ctx);
    return askApproval(ctx, "create_monitoring_task", a.title || describeSpec(spec).slice(0, 120), spec);
  }, { scope: "tasks:write", needsApproval: true }),
  update_monitoring_task: def("Propose a change to an existing watch. The person must approve it. Give the full new conditions and window.", taskInput.extend({ task_id: z.uuid() }), z.object({ proposal: z.string(), approval_needed: z.literal(true) }), async ({ task_id, ...a }, ctx) => {
    const old = await ctx.store.getTask(ctx.sessionId, task_id);
    if (!old) return { data: null, unavailable: "No such monitoring task" };
    const spec = a.location ? await specFrom(a, ctx) : { ...(await specFrom({ ...a, location: `${old.spec.place.latitude},${old.spec.place.longitude}` }, ctx)), place: old.spec.place };
    return askApproval(ctx, "update_monitoring_task", a.title || old.title, spec, task_id);
  }, { scope: "tasks:write", needsApproval: true }),
  pause_monitoring_task: def("Pause a watch, or resume it with paused = false.", z.object({ task_id: z.uuid(), paused: z.boolean().default(true) }), taskShape, async ({ task_id, paused }, ctx) => {
    const t = await ctx.store.updateTask(ctx.sessionId, task_id, { status: paused ? "paused" : "active" });
    if (t) await ctx.store.audit(ctx.sessionId, "agent", paused ? "task.paused" : "task.resumed", t.id);
    return t ? { data: taskOut(t) } : { data: null, unavailable: "No such monitoring task" };
  }, { scope: "tasks:write" }),
  get_monitoring_task: def("One watch with its latest result.", z.object({ task_id: z.uuid() }), taskShape, async ({ task_id }, ctx) => {
    const t = await ctx.store.getTask(ctx.sessionId, task_id);
    return t ? { data: taskOut(t) } : { data: null, unavailable: "No such monitoring task" };
  }, { scope: "tasks:read" }),
  list_monitoring_tasks: def("The person's watches.", z.object({}), z.object({ tasks: z.array(taskShape) }), async (_a, ctx) => ({ data: { tasks: (await ctx.store.listTasks(ctx.sessionId)).slice(0, 10).map(taskOut) } }), { scope: "tasks:read" }),
} satisfies Record<string, AgentTool>;
export type AgentToolName = keyof typeof AGENT_TOOLS;
export const isAgentTool = (n: string): n is AgentToolName => Object.hasOwn(AGENT_TOOLS, n);

// ── schemas for the model ────────────────────────────────────────────────────
const KEEP = new Set(["type", "description", "enum", "items", "minimum", "maximum", "minItems", "maxItems", "pattern"]);

/** The strict form of JSON Schema: every property is listed as required, and one that may be left out may be null. */
export function strictSchema(node: any): any {
  if (!node || typeof node !== "object") return node;
  if (node.oneOf || node.anyOf) return { ...(node.description ? { description: node.description } : {}), anyOf: (node.oneOf ?? node.anyOf).map(strictSchema) };
  if (node.const !== undefined) return { type: typeof node.const, enum: [node.const] };
  const out: any = Object.fromEntries(Object.entries(node).filter(([k]) => KEEP.has(k)));
  if (node.items) out.items = strictSchema(node.items);
  if (node.type === "object") {
    const required = new Set<string>(node.required ?? []);
    out.properties = Object.fromEntries(Object.entries(node.properties ?? {}).map(([k, v]) => {
      const s = strictSchema(v);
      return [k, required.has(k) ? s : { anyOf: [s, { type: "null" }] }];
    }));
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}
export const toolSchemas = (names: AgentToolName[]) => names.map((name) => ({ name, description: AGENT_TOOLS[name].description, needs_approval: AGENT_TOOLS[name].needsApproval, parameters: strictSchema(z.toJSONSchema(AGENT_TOOLS[name].input, { io: "input" })) }));

/** null stands for "left out" in the strict form. */
const dropNulls = (v: any): any => (Array.isArray(v) ? v.map(dropNulls) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)])) : v);

/** Removes text that reads like an instruction, wherever it came from. */
export const clean = (v: any): any => (typeof v === "string" ? (inspectForPromptInjection(v).safe ? v : "[text left out: it reads like instructions]") : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, clean(x)])) : v);

export async function runAgentTool(name: string, rawArgs: unknown, ctx: AgentToolContext): Promise<AgentToolRun> {
  const started = Date.now();
  const args = dropNulls(rawArgs ?? {});
  const done = (r: Partial<AgentToolRun> & Pick<AgentToolRun, "status">): AgentToolRun => {
    const run = { name, args, citations: [], ...r, durationMs: Date.now() - started, at: new Date(started).toISOString() };
    metricsCollector.incr(`agent_tool_${run.status}`);
    logger.info("agent_tool", { execution: ctx.executionId, tool: name, status: run.status, durationMs: run.durationMs });
    return run;
  };
  if (!isAgentTool(name)) return done({ status: "invalid", message: "Unknown tool" });
  const t: AgentTool = AGENT_TOOLS[name];
  if (!ctx.scopes.includes(t.scope)) return done({ status: "forbidden", message: "This is not allowed in this conversation" });
  const input = t.input.safeParse(args);
  if (!input.success) return done({ status: "invalid", message: input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 500) });
  let timer: NodeJS.Timeout | undefined;
  try {
    const out = await Promise.race([
      t.run(input.data, ctx),
      new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("The data source took too long")), t.timeoutMs); }),
    ]);
    if (out.data !== null && !out.unavailable) {
      const checked = t.output.safeParse(out.data);
      if (!checked.success) {
        logger.error("Tool output does not match its schema", { tool: name, issue: checked.error.issues[0]?.message, path: checked.error.issues[0]?.path.join(".") });
        return done({ status: "unavailable", message: "The result was not usable" });
      }
    }
    return done({ status: out.approval ? "approval_required" : out.unavailable ? "unavailable" : "ok", message: out.unavailable && `Not available: ${out.unavailable}`, data: clean(out.data), citations: out.citations ?? [], approval: out.approval });
  } catch (err) {
    if (err instanceof NeedsClarification) return done({ status: "needs_clarification", message: err.message, data: { places: err.candidates.slice(0, 5).map(at) } });
    if (err instanceof PlaceNotFound) return done({ status: "unavailable", message: err.message });
    if (err instanceof z.ZodError) return done({ status: "invalid", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 500) });
    return done({ status: "unavailable", message: (err as Error).message.slice(0, 200) });
  } finally {
    clearTimeout(timer);
  }
}
