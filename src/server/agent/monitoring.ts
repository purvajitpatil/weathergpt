/**
 * WeatherGPT — what a monitoring task is, and when it has something to say.
 *
 * No language model is involved in a check. A person approves a task written in these terms, and the
 * worker compares it with fresh forecasts.
 */
import { z } from "zod";
import type { Alert, AirQualityObservation, ResolvedLocation, WeatherForecast } from "../core/models";
import { localIsoToEpoch, toLocalIso } from "../utils/localTime";

export const METRICS = {
  rain_probability: { unit: "%", min: 1, max: 100, label: "chance of rain" },
  rain_mm_per_hour: { unit: "mm/h", min: 0.1, max: 200, label: "rain" },
  temperature: { unit: "°C", min: -80, max: 60, label: "temperature" },
  feels_like: { unit: "°C", min: -80, max: 70, label: "feels-like temperature" },
  wind_speed: { unit: "km/h", min: 1, max: 300, label: "wind" },
  wind_gust: { unit: "km/h", min: 1, max: 400, label: "wind gusts" },
  us_aqi: { unit: "US AQI", min: 1, max: 500, label: "air quality index" },
  /** 1 = yellow, 2 = orange, 3 = red */
  official_warning: { unit: "level", min: 1, max: 3, label: "official warning" },
} as const;
export type Metric = keyof typeof METRICS;
const SEVERITY = ["green", "yellow", "orange", "red"];

export const placeSchema = z.object({
  name: z.string().min(1).max(120), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
  timezone: z.string().max(60).optional(), countryCode: z.string().length(2).optional(), state: z.string().max(120).optional(), district: z.string().max(120).optional(),
});

export const conditionSchema = z.object({
  metric: z.enum(Object.keys(METRICS) as [Metric, ...Metric[]]),
  comparison: z.enum(["at_least", "at_most"]).default("at_least"),
  value: z.number(),
}).refine((c) => c.value >= METRICS[c.metric].min && c.value <= METRICS[c.metric].max, "The value is outside the possible range")
  .refine((c) => c.metric !== "official_warning" || (c.comparison === "at_least" && Number.isInteger(c.value)), "A warning level is 1 (yellow), 2 (orange) or 3 (red)");

const localTime = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/, "Use YYYY-MM-DDTHH:mm in the place's own time");
export const windowSchema = z.discriminatedUnion("type", [
  /** always the coming hours */
  z.object({ type: z.literal("next_hours"), hours: z.number().int().min(1).max(72) }),
  /** one stretch of time; the task ends with it */
  z.object({ type: z.literal("between"), from: localTime, to: localTime }).refine((w) => w.from < w.to, "The window must end after it starts"),
  /** the same hours every day, looked at up to 24 hours ahead */
  z.object({ type: z.literal("daily"), startHour: z.number().int().min(0).max(23), endHour: z.number().int().min(1).max(24) }).refine((w) => w.startHour < w.endHour, "The window must end after it starts"),
]);

const DAY = 86_400_000;
export const MAX_DAYS = 90;
export const taskSpecSchema = z.object({
  place: placeSchema,
  conditions: z.array(conditionSchema).min(1).max(4),
  match: z.enum(["any", "all"]).default("any"),
  window: windowSchema,
  intervalMinutes: z.number().int().min(30).max(1440).default(60),
  cooldownMinutes: z.number().int().min(30).max(2880).default(360),
  /** also say when a danger that was announced has gone from the forecast */
  notifyWhenCleared: z.boolean().default(true),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type TaskSpec = z.infer<typeof taskSpecSchema>;

/** Reads a spec that comes from outside, and settles when it ends. */
export function readSpec(input: unknown, now = Date.now()): TaskSpec {
  const raw = (input ?? {}) as Record<string, any>;
  const spec = taskSpecSchema.parse({ ...raw, expiresAt: raw.expiresAt ?? new Date(now + 7 * DAY).toISOString() });
  const tz = spec.place.timezone;
  let end = Math.min(Date.parse(spec.expiresAt), now + MAX_DAYS * DAY);
  if (spec.window.type === "between") {
    const last = localIsoToEpoch(spec.window.to, tz);
    if (last <= now) throw new z.ZodError([{ code: "custom", path: ["window", "to"], message: "This time has already passed", input: spec.window.to }]);
    end = last;
  }
  if (end <= now) throw new z.ZodError([{ code: "custom", path: ["expiresAt"], message: "The end has already passed", input: spec.expiresAt }]);
  return { ...spec, expiresAt: new Date(end).toISOString() };
}

export function describeSpec(s: TaskSpec): string {
  const cond = s.conditions.map((c) => c.metric === "official_warning"
    ? `an official warning of level ${SEVERITY[c.value]} or higher is active`
    : `the ${METRICS[c.metric].label} is ${c.comparison === "at_least" ? "at least" : "at most"} ${c.value} ${METRICS[c.metric].unit}`).join(s.match === "all" ? " and " : " or ");
  const w = s.window;
  const when = w.type === "next_hours" ? `in the next ${w.hours} hours` : w.type === "between" ? `between ${w.from.replace("T", " ")} and ${w.to.replace("T", " ")}`
    : `each day from ${w.startHour}:00 to ${w.endHour}:00`;
  return `Tell me when ${cond} in ${s.place.name}, ${when}.`;
}

export interface CheckInput {
  forecast?: WeatherForecast;
  aqi?: AirQualityObservation;
  alerts?: Alert[];
}
export interface Match { metric: Metric; value: number; unit: string; time?: string; text: string; warningId?: string; urgent?: boolean; note?: string }
export interface CheckResult {
  matched: boolean;
  matches: Match[];
  /** conditions that could not be looked at, with the reason */
  unknown: { metric: Metric; reason: string }[];
  /** the most extreme value seen for each condition, also when nothing matched */
  seen: { metric: Metric; value: number; time?: string }[];
}

type Hour = WeatherForecast["hourly"][number];
const HOURLY: Partial<Record<Metric, (h: Hour) => number | undefined>> = {
  rain_probability: (h) => h.precipitationProbability,
  rain_mm_per_hour: (h) => (h.precipitationMm === undefined ? undefined : h.precipitationMm / (h.stepHours ?? 1)),
  temperature: (h) => h.temperatureC,
  feels_like: (h) => h.feelsLikeC,
  wind_speed: (h) => h.windSpeedKmh,
  wind_gust: (h) => h.windGustKmh,
};

/** Is this local time inside the window, seen from now? */
export function inWindow(spec: TaskSpec, local: string, now: number): boolean {
  const tz = spec.place.timezone;
  const t = localIsoToEpoch(local, tz);
  if (t < now - 3_600_000) return false;
  const w = spec.window;
  if (w.type === "next_hours") return t <= now + w.hours * 3_600_000;
  if (w.type === "between") return local >= w.from && local <= w.to;
  const hour = Number(local.slice(11, 13));
  return t <= now + DAY && hour >= w.startHour && hour < w.endHour;
}

export function evaluate(spec: TaskSpec, input: CheckInput, now = Date.now()): CheckResult {
  const matches: Match[] = [];
  const unknown: CheckResult["unknown"] = [];
  const seen: CheckResult["seen"] = [];
  const met = spec.conditions.map((c) => {
    const { unit, label } = METRICS[c.metric];
    if (c.metric === "official_warning") {
      if (!input.alerts) { unknown.push({ metric: c.metric, reason: "Official warnings could not be checked" }); return false; }
      const hits = input.alerts.filter((a) => !a.provenance.isDemo && SEVERITY.indexOf(a.severity) >= c.value);
      for (const a of hits) matches.push({ metric: c.metric, value: SEVERITY.indexOf(a.severity), unit, warningId: a.id, urgent: a.severity === "red", text: `${a.title} (${a.authority ?? a.source})` });
      return hits.length > 0;
    }
    let values: { time: string; value: number }[] = [];
    let note: string | undefined;
    let threshold = c.value;
    const better = (a: number, b: number) => (c.comparison === "at_least" ? a >= b : a <= b);
    if (c.metric === "us_aqi") values = (input.aqi?.hourly ?? []).flatMap((h) => (h.usAqi !== undefined && inWindow(spec, h.time, now) ? [{ time: h.time, value: h.usAqi }] : []));
    else {
      const hours = (input.forecast?.hourly ?? []).filter((h) => inWindow(spec, h.time, now));
      const read = (get: (h: Hour) => number | undefined) => hours.flatMap((h) => { const v = get(h); return v === undefined ? [] : [{ time: h.time, value: v }]; });
      values = read(HOURLY[c.metric]!);
      // MET Norway gives amounts without a probability. Rain of half a millimetre an hour is then reported as what it is.
      if (values.length === 0 && c.metric === "rain_probability" && c.comparison === "at_least") {
        values = read(HOURLY.rain_mm_per_hour!);
        threshold = 0.5;
        note = "The forecast source in use gives no probability, so this is based on the forecast amount.";
      }
    }
    if (values.length === 0) { unknown.push({ metric: c.metric, reason: `No ${label} forecast is available for this time` }); return false; }
    const top = values.reduce((a, b) => (better(b.value, a.value) && b.value !== a.value ? b : a));
    // An amount must not be shown later as "0 %".
    seen.push({ metric: note ? "rain_mm_per_hour" : c.metric, value: round(top.value), time: top.time });
    if (!better(top.value, threshold)) return false;
    const first = values.find((v) => better(v.value, threshold))!;
    const u = note ? "mm/h" : unit;
    matches.push({ metric: c.metric, value: round(top.value), unit: u, time: first.time, note, text: `${note ? "rain" : label} ${c.comparison === "at_least" ? "up to" : "down to"} ${round(top.value)} ${u}, from ${first.time.replace("T", " ")}` });
    return true;
  });
  const matched = spec.match === "all" ? met.every(Boolean) : met.some(Boolean);
  return { matched, matches: matched ? matches : [], unknown, seen };
}
const round = (v: number) => Math.round(v * 10) / 10;

/** What was last told to the person. Kept with the task. */
export interface TaskState {
  told?: { at: string; matches: { metric: Metric; value: number; time?: string; warningId?: string }[] };
  /** counts the times the condition began, so that a second storm is not taken for the first */
  episode?: number;
  last?: CheckResult & { at: string; sources: string[] };
  lastError?: string;
}
export interface Finding { key: string; title: string; body: string; urgent: boolean; kind: "start" | "change" | "warning" | "cleared" }

/** How much a value must move before it is worth a second message. */
const STEP: Record<Metric, number> = { rain_probability: 20, rain_mm_per_hour: 4, temperature: 3, feels_like: 3, wind_speed: 15, wind_gust: 20, us_aqi: 50, official_warning: 1 };

/** Decides whether a result is news. Pure: the same input always gives the same key, so a repeated run cannot tell twice. */
export function news(spec: TaskSpec, state: TaskState, r: CheckResult, now = Date.now()): Finding | null {
  const body = (m: Match[]) => [...new Set([...m.map((x) => x.text), ...m.flatMap((x) => (x.note ? [x.note] : []))])].join(". ");
  const episode = state.episode ?? 0;
  const told = state.told;
  if (!r.matched) {
    // "Cleared" needs a full look at the forecast. A missing answer is not good news.
    if (told && spec.notifyWhenCleared && r.unknown.length === 0) return { key: `${episode}:cleared`, kind: "cleared", urgent: false, title: `${spec.place.name}: no longer in the forecast`, body: "The condition you asked about is not in the latest forecast. This is not an all-clear from an authority." };
    return null;
  }
  const newWarnings = r.matches.filter((m) => m.warningId && !told?.matches.some((t) => t.warningId === m.warningId && t.value >= m.value));
  if (newWarnings.length > 0) return { key: `warning:${newWarnings.map((m) => `${m.warningId}:${m.value}`).sort().join("|")}`, kind: "warning", urgent: newWarnings.some((m) => m.urgent), title: `Official warning: ${spec.place.name}`, body: body(newWarnings) };
  if (!told) return { key: `${episode}:start`, kind: "start", urgent: false, title: `${spec.place.name}: what you asked about is in the forecast`, body: body(r.matches) };
  if (now - Date.parse(told.at) < spec.cooldownMinutes * 60_000) return null;
  const changed = r.matches.filter((m) => {
    if (m.warningId) return false;
    const before = told.matches.find((t) => t.metric === m.metric);
    if (!before) return true;
    const down = spec.conditions.find((c) => c.metric === m.metric)?.comparison === "at_most";
    const worse = down ? before.value - m.value : m.value - before.value;
    const earlier = m.time && before.time ? localIsoToEpoch(before.time, spec.place.timezone) - localIsoToEpoch(m.time, spec.place.timezone) : 0;
    return worse >= STEP[m.metric] || earlier >= 3 * 3_600_000;
  });
  if (changed.length === 0) return null;
  return { key: `${episode}:change:${changed.map((m) => `${m.metric}=${m.value}@${m.time}`).join("|")}`, kind: "change", urgent: false, title: `${spec.place.name}: the forecast has become worse`, body: body(changed) };
}

export function nextState(state: TaskState, r: CheckResult, found: Finding | null, sources: string[], now = Date.now()): TaskState {
  const at = new Date(now).toISOString();
  const next: TaskState = { ...state, last: { ...r, at, sources }, lastError: undefined };
  if (found?.kind === "cleared" || (!r.matched && r.unknown.length === 0 && state.told)) return { ...next, told: undefined, episode: (state.episode ?? 0) + 1 };
  if (found) next.told = { at, matches: [...r.matches.map(({ metric, value, time, warningId }) => ({ metric, value, time, warningId })), ...(state.told?.matches.filter((t) => t.warningId && !r.matches.some((m) => m.warningId === t.warningId)) ?? [])].slice(0, 50) };
  return next;
}

// ── from words to a task ─────────────────────────────────────────────────────

export interface Draft { conditions: z.infer<typeof conditionSchema>[]; window?: z.infer<typeof windowSchema>; missing: ("condition" | "time")[] }

const ASKS = /\b(?:notify|alert|warn|tell|remind|inform|message|ping|let)\s+(?:me|us)\b|\b(?:monitor|watch|keep an eye on|track)\b|(?:मला|मुझे)\s.*(?:कळव|सांग|बता|सूचित)|(?:लक्ष ठेव|नज़र रख|नजर रख)/i;
export const wantsMonitoring = (q: string) => ASKS.test(q) && !/\b(?:tell|let) me (?:about|what|how|the|know (?:what|how))\b/i.test(q);

/**
 * Reads the common English forms ("if the chance of rain is above 60% tomorrow evening"). Whatever it is not sure
 * about is left out and asked for, or left to the language model. The person sees and approves the result either way.
 */
export function draftFrom(q: string, tz = "UTC", now = Date.now()): Draft {
  const s = q.toLowerCase();
  const number = (after: RegExp) => { const m = s.match(after); return m ? Number(m[1]) : undefined; };
  const below = /\b(?:below|under|less than|drops?|falls?|at most)\b/.test(s);
  const conditions: Draft["conditions"] = [];
  const add = (metric: Metric, value: number, comparison: "at_least" | "at_most" = "at_least") => { const c = conditionSchema.safeParse({ metric, value, comparison }); if (c.success) conditions.push(c.data); };
  if (/\b(?:rain|raining|shower|umbrella|drizzle)/.test(s)) {
    const mm = number(/(\d+(?:\.\d+)?)\s*mm/);
    if (mm !== undefined) add("rain_mm_per_hour", mm);
    else add("rain_probability", number(/(\d+)\s*(?:%|percent)/) ?? (/\bheavy\b/.test(s) ? 80 : 60));
  }
  const degrees = number(/(-?\d+(?:\.\d+)?)\s*(?:°|degrees?|deg|c\b|celsius)/);
  if (/\b(?:temperature|hot|heat|cold|degrees?|°)/.test(s) && degrees !== undefined) add(/feels/.test(s) ? "feels_like" : "temperature", degrees, below ? "at_most" : "at_least");
  const speed = number(/(\d+(?:\.\d+)?)\s*(?:km\/?h|kmph|kph)/);
  if (/\b(?:wind|gust)/.test(s) && speed !== undefined) add(/gust/.test(s) ? "wind_gust" : "wind_speed", speed);
  if (/\b(?:aqi|air quality|pollution)\b/.test(s)) { const v = number(/(?:above|over|exceeds?|than|reaches|crosses|>|aqi)\D{0,12}(\d{2,3})/); if (v !== undefined) add("us_aqi", v); }
  if (/\bofficial\b|\b(?:weather|imd|red|orange|yellow)\s+(?:warnings?|alerts?)\b|\bwarnings? (?:is|are|gets?) issued/.test(s)) add("official_warning", /\bred\b/.test(s) ? 3 : /\borange\b/.test(s) ? 2 : 1);

  const today = toLocalIso(now, tz).slice(0, 10);
  const dayAfter = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const part: [number, number] | undefined = /\bmorning\b/.test(s) ? [6, 12] : /\bafternoon\b/.test(s) ? [12, 17] : /\bevening\b/.test(s) ? [17, 21] : /\b(?:night|tonight)\b/.test(s) ? [20, 23] : undefined;
  const hh = (n: number) => String(n).padStart(2, "0");
  let window: Draft["window"];
  const hours = number(/next (\d+) hours?/);
  if (hours !== undefined) window = { type: "next_hours", hours: Math.min(72, Math.max(1, hours)) };
  else if (/\b(?:every|each) (?:day|morning|afternoon|evening|night)\b|\bdaily\b/.test(s)) window = { type: "daily", startHour: part?.[0] ?? 6, endHour: part?.[1] ?? 22 };
  else if (/\btomorrow\b/.test(s)) window = { type: "between", from: `${dayAfter(1)}T${hh(part?.[0] ?? 0)}:00`, to: `${dayAfter(1)}T${part ? `${hh(part[1])}:00` : "23:59"}` };
  else if (/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/.test(s)) {
    const to = `${today}T${part ? `${hh(part[1])}:00` : "23:59"}`;
    if (localIsoToEpoch(to, tz) > now) window = { type: "between", from: `${today}T${hh(part?.[0] ?? 0)}:00`, to };
  } else if (/\b(?:whenever|any ?time|always|this week|next week|next few days|coming days)\b/.test(s) || conditions.some((c) => c.metric === "official_warning")) window = { type: "next_hours", hours: 24 };
  return { conditions, window, missing: [...(conditions.length ? [] : ["condition" as const]), ...(window ? [] : ["time" as const])] };
}

export const asLocation = (p: TaskSpec["place"]): ResolvedLocation => ({ ...p, fullLabel: p.name, source: "user-supplied", isDemo: false });
