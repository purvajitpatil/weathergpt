/**
 * WeatherGPT — turns tool results into an answer without a language model.
 *
 * Rules: official warnings come first; a missing value is named, never replaced; a forecast
 * is called a forecast; the absence of a warning is only reported when it was really checked.
 */
import type { Alert, HourlyForecastPoint, DailyForecastPoint, QueryUnderstanding, Severity, TimeBucket } from "../core/models";
import type { EngineData } from "../engine";
import type { ToolName, ToolRun } from "./tools";
import { conditionText, LANGS, type Lang } from "../../../shared/i18n/conditions";
import { localIsoToEpoch, toLocalIso } from "../utils/localTime";
import { say, type Phrase } from "./phrases";

export interface ChatAnswerData {
  answer: string;
  language: string;
  severity: Severity | "info";
  recommendation: string;
  disclaimer?: string;
  followUpSuggestions: string[];
  statistics: { rainChance?: number; rainAmountMm?: number; tempMax?: number; tempMin?: number; temperature?: number; wind?: number; humidity?: number; cloudCover?: number; pressure?: number; uvIndex?: number; usAqi?: number };
}

export interface Units { temperature: "C" | "F"; wind: "kmh" | "mph" | "ms" }

export interface ComposeInput {
  u: QueryUnderstanding;
  data?: EngineData;
  runs: ToolRun[];
  units?: Partial<Units>;
}

const RANK: Severity[] = ["green", "yellow", "orange", "red"];
export const topAlert = (alerts: Alert[]) => [...alerts].sort((a, b) => RANK.indexOf(b.severity) - RANK.indexOf(a.severity))[0];

const nums = (v: (number | undefined)[]) => v.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
const max = (v: (number | undefined)[]) => (nums(v).length ? Math.max(...nums(v)) : undefined);
const min = (v: (number | undefined)[]) => (nums(v).length ? Math.min(...nums(v)) : undefined);
const sum = (v: (number | undefined)[]) => (nums(v).length ? Math.round(nums(v).reduce((a, b) => a + b, 0) * 10) / 10 : undefined);

export interface Window { hourly: HourlyForecastPoint[]; days: DailyForecastPoint[]; pop?: number; mm?: number; high?: number; low?: number; wind?: number; code?: number }

/** The part of the forecast a question is about, in the clock of the place itself. */
export function forecastWindow(data: Pick<EngineData, "forecast" | "location">, bucket: TimeBucket, now = Date.now()): Window {
  const fc = data.forecast;
  if (!fc) return { hourly: [], days: [] };
  const tz = fc.location.timezone ?? data.location.timezone;
  const today = toLocalIso(now, tz).slice(0, 10);
  const day = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const hour = (h: HourlyForecastPoint) => Number(h.time.slice(11, 13));
  const from = (t: number) => (h: HourlyForecastPoint) => localIsoToEpoch(h.time, tz) > t - 3_600_000;
  const upcoming = fc.hourly.filter(from(now));
  let hourly: HourlyForecastPoint[] = [];
  let days: DailyForecastPoint[] = [];
  const isWeekend = (d: string) => [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
  switch (bucket) {
    case "tomorrow": days = fc.daily.filter((d) => d.date === day(1)); hourly = fc.hourly.filter((h) => h.time.startsWith(day(1))); break;
    case "tomorrow_evening": hourly = fc.hourly.filter((h) => h.time.startsWith(day(1)) && hour(h) >= 16 && hour(h) <= 22); break;
    case "evening": hourly = upcoming.filter((h) => h.time.startsWith(today) && hour(h) >= 16 && hour(h) <= 22); break;
    case "tonight": hourly = upcoming.filter((h) => (h.time.startsWith(today) && hour(h) >= 18) || (h.time.startsWith(day(1)) && hour(h) < 6)); break;
    case "weekend": { days = fc.daily.filter((d) => d.date >= today && isWeekend(d.date)).slice(0, 2); hourly = upcoming.filter((h) => days.some((d) => h.time.startsWith(d.date))); break; }
    case "week": days = fc.daily.filter((d) => d.date >= today).slice(0, 7); hourly = upcoming; break;
    case "today": days = fc.daily.filter((d) => d.date === today); hourly = upcoming.filter((h) => h.time.startsWith(today)); break;
    default: hourly = upcoming.filter((h) => localIsoToEpoch(h.time, tz) <= now + (bucket === "next_day" ? 24 : 12) * 3_600_000);
  }
  const wet = hourly.reduce<HourlyForecastPoint | undefined>((a, h) => ((h.precipitationMm ?? 0) > (a?.precipitationMm ?? 0) ? h : a), undefined);
  return {
    hourly, days,
    pop: max(hourly.map((h) => h.precipitationProbability)) ?? max(days.map((d) => d.precipitationProbabilityMax)),
    mm: days.length > 0 && bucket !== "today" ? sum(days.map((d) => d.precipitationSumMm)) : sum(hourly.map((h) => h.precipitationMm)),
    high: max(days.map((d) => d.tempMaxC)) ?? max(hourly.map((h) => h.temperatureC)),
    low: min(days.map((d) => d.tempMinC)) ?? min(hourly.map((h) => h.temperatureC)),
    wind: max([...hourly.map((h) => h.windSpeedKmh), ...days.map((d) => d.windSpeedMaxKmh)]),
    code: days.length === 1 ? days[0].weatherCode : wet?.weatherCode ?? hourly[0]?.weatherCode,
  };
}

const FAST_CHECKS: Record<string, Phrase> = { now: "next_hours", next_hours: "next_hours" };

export function composeAnswer({ u, data, runs, units }: ComposeInput): ChatAnswerData {
  const lang = (LANGS.includes(u.language as Lang) ? u.language : "en") as Lang;
  const t = (k: Phrase, v?: Record<string, string | number>) => say(lang, k, v);
  const temp = (c?: number) => (c === undefined ? undefined : units?.temperature === "F" ? `**${Math.round(c * 1.8 + 32)}°F**` : `**${Math.round(c)}°C**`);
  const speed = (k?: number) => (k === undefined ? undefined : units?.wind === "mph" ? `**${Math.round(k / 1.609)} mph**` : units?.wind === "ms" ? `**${Math.round(k / 3.6)} m/s**` : `**${Math.round(k)} km/h**`);
  const pct = (v?: number) => (v === undefined ? undefined : `**${Math.round(v)}%**`);
  const mm = (v?: number) => (v === undefined ? undefined : `**${v} mm**`);
  /** "label value" pairs; pairs without a value are dropped */
  const pairs = (...list: [Phrase, string | undefined][]) => list.filter(([, v]) => v !== undefined).map(([k, v]) => `${t(k)} ${v}`).join(", ");
  const sky = (code?: number, fallback?: string) => conditionText(code, lang, lang === "en" ? fallback ?? "" : "");
  const run = (name: ToolName) => runs.find((r) => r.tool === name);
  const ok = (name: ToolName) => { const r = run(name); return r?.status === "ok" ? r.data : undefined; };

  const place = data?.location.name ?? "";
  const lines: string[] = [];
  const advice: string[] = [];
  const bucket = u.timeRange?.bucket ?? "now";
  const c = data?.current;
  const w = data ? forecastWindow(data, bucket) : undefined;
  let usedForecast = false;
  let disclaimer: string | undefined;

  const alert = data ? topAlert(data.alerts) : undefined;
  const warningLines = () => (data?.alerts ?? []).slice(0, 3).map((a) =>
    `**${t(a.provenance.isDemo ? "demoWarning" : "officialWarning")}** (${a.severity}, ${a.authority ?? a.source}): ${a.title.replace(/\.\s*$/, "")}, ${t("until")} ${toLocalIso(Date.parse(a.expiresAt), data?.location.timezone).replace("T", " ")}.`);
  if (alert && u.intent !== "greeting") {
    lines.push(...warningLines());
    advice.push(t("adviceWarning"));
  }

  const rain = (win: Window, label: string) => {
    if (win.pop === undefined && win.mm === undefined) { lines.push(`${place}, ${label}: ${t("noRainData")}`); return; }
    const chance = win.pop ?? (win.mm! >= 1 ? 60 : win.mm! >= 0.2 ? 30 : 0);
    lines.push(`${place}, ${label}: ${t(chance >= 60 ? "rainLikely" : chance >= 30 ? "rainPossible" : "rainUnlikely")}. ${cap(pairs(["rainChance", pct(win.pop)], ["rainAmount", mm(win.mm)]))}.`);
    if (chance >= 50) advice.push(t("adviceUmbrella"));
    usedForecast = true;
  };
  const outlook = () => {
    if (!w || (w.hourly.length === 0 && w.days.length === 0)) { lines.push(t("noWeather", { place })); return; }
    const label = t(FAST_CHECKS[bucket] ?? (bucket as Phrase));
    if (w.days.length > 1) {
      lines.push(`${place}, ${label}:`);
      for (const d of w.days) lines.push(`- ${new Intl.DateTimeFormat(lang === "en" ? "en-GB" : `${lang}-IN`, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC", numberingSystem: "latn" }).format(new Date(`${d.date}T12:00:00Z`))}: ${[sky(d.weatherCode, d.weatherText), pairs(["high", temp(d.tempMaxC)], ["low", temp(d.tempMinC)], ["rainChance", pct(d.precipitationProbabilityMax)], ["rainAmount", d.precipitationProbabilityMax === undefined ? mm(d.precipitationSumMm) : undefined])].filter(Boolean).join(", ")}`);
    } else {
      lines.push(`${place}, ${label}: ${[sky(w.code), pairs(["high", temp(w.high)], ["low", temp(w.low)], ["rainChance", pct(w.pop)], ["rainAmount", w.pop === undefined ? mm(w.mm) : undefined], ["wind", speed(w.wind)])].filter(Boolean).join(", ")}.`);
    }
    usedForecast = true;
    if ((w.pop ?? 0) >= 50) advice.push(t("adviceUmbrella"));
  };
  const nowLine = () => {
    if (!c) { lines.push(t("noWeather", { place })); return; }
    lines.push(`${place}, ${t("now")}: ${[temp(c.temperatureC), sky(c.weatherCode, c.weatherText), pairs(["feels", c.feelsLikeC !== undefined && c.temperatureC !== undefined && Math.abs(c.feelsLikeC - c.temperatureC) >= 1 ? temp(c.feelsLikeC) : undefined], ["humidity", pct(c.humidityPercent)], ["wind", speed(c.windSpeedKmh)], ["uv", u.variables.includes("uv") && c.uvIndex !== undefined ? `**${Math.round(c.uvIndex)}**` : undefined])].filter(Boolean).join(", ")}.`);
    if ((c.feelsLikeC ?? c.temperatureC ?? 0) >= 38) advice.push(t("adviceHeat"));
    if ((c.windGustKmh ?? c.windSpeedKmh ?? 0) >= 60) advice.push(t("adviceWind"));
  };
  const unavailable = (r?: ToolRun) => lines.push(t("partUnavailable", { what: (r?.message ?? "").replace(/^Not available: /, "") }));

  switch (u.intent) {
    case "greeting":
      lines.push(place ? t("hello", { place }) : t("helloNoPlace"));
      break;

    case "precipitation": case "event_weather":
      if (data) rain(w!, t(FAST_CHECKS[bucket] ?? (bucket as Phrase)));
      break;

    case "forecast": outlook(); break;

    case "wind": {
      if (bucket !== "now") { outlook(); break; }
      if (c?.windSpeedKmh === undefined) lines.push(t("noWeather", { place }));
      else lines.push(`${place}, ${t("now")}: ${pairs(["wind", speed(c.windSpeedKmh)], ["gusts", speed(c.windGustKmh)])}.`);
      if ((c?.windGustKmh ?? c?.windSpeedKmh ?? 0) >= 60) advice.push(t("adviceWind"));
      break;
    }

    case "aqi": {
      const a = ok("getAirQuality");
      const model = a ? a.aqi : data?.aqi;
      const station = a?.stations?.[0];
      if (!model && !station) { lines.push(t("noAir", { place })); break; }
      if (model) {
        const us = model.indices?.find((i: any) => i.standard === "us_epa");
        const india = data?.location.countryCode === "IN" ? model.indices?.find((i: any) => i.standard === "in_cpcb") : undefined;
        const value = model.usAqi ?? us?.value;
        lines.push(`${t("airQuality")}, ${place}: ${[
          value !== undefined ? `US AQI **${Math.round(value)}**${us?.category && lang === "en" ? ` (${us.category})` : ""}` : undefined,
          india ? `CPCB AQI **${india.value}**${lang === "en" ? ` (${india.category})` : ""}` : undefined,
          model.pm25 !== undefined ? `PM2.5 **${model.pm25} µg/m³**` : undefined, model.pm10 !== undefined ? `PM10 **${model.pm10} µg/m³**` : undefined,
        ].filter(Boolean).join(", ")}.`);
        if ((value ?? 0) > 100) advice.push(t("adviceAir"));
      }
      if (station) lines.push(`${t("station", { name: station.name, km: station.distanceKm })}: ${station.readings.slice(0, 4).map((r: any) => `${r.pollutant.toUpperCase()} **${r.value} ${r.unit}**`).join(", ")}.`);
      break;
    }

    case "warning": case "disaster": {
      const a = ok("getOfficialAlerts");
      const info = data?.warningsInfo;
      if (data && data.alerts.length === 0) {
        lines.push(info?.status === "checked" ? t("noWarnings", { place, minutes: info.freshnessMinutes }) : t("warningsUnknown", { place }));
      }
      if (a?.events) {
        const near = a.events.filter((e: any) => e.isCurrent !== false).slice(0, 4);
        lines.push(near.length > 0
          ? `${t("eventsNear", { km: a.radiusKm })}: ${near.map((e: any) => `${e.title}${e.distanceKm !== undefined ? ` (${e.distanceKm} km)` : ""}`).join("; ")}.`
          : t("noEvents", { km: a.radiusKm }));
      }
      break;
    }

    case "historical": {
      const h = ok("getHistoricalWeather");
      if (!h) { unavailable(run("getHistoricalWeather")); break; }
      const s = h.summary;
      lines.push(`${place}. ${t("history", { from: h.startDate, to: h.endDate })}: ${pairs(["high", s.avgTempMaxC === undefined ? undefined : `${temp(s.avgTempMaxC)} (${t("average")})`], ["low", s.avgTempMinC === undefined ? undefined : `${temp(s.avgTempMinC)} (${t("average")})`], ["rainAmount", mm(s.totalPrecipitationMm)], ["wind", speed(s.maxWindSpeedKmh)])}.`);
      break;
    }

    case "marine": {
      const m = ok("getMarineForecast");
      if (!m) { unavailable(run("getMarineForecast")); break; }
      lines.push(`${place}, ${t("now")}: ${pairs(["waves", m.waveHeightM === undefined ? undefined : `**${m.waveHeightM} m**`])}${m.wavePeriodSeconds !== undefined ? `, **${m.wavePeriodSeconds} s**` : ""}${lang === "en" ? ` (${m.seaConditionText.toLowerCase()} sea)` : ""}.`);
      disclaimer = m.disclaimer;
      break;
    }

    case "travel": {
      const trip = ok("analyzeTravelRoute");
      if (!trip) { if (run("analyzeTravelRoute")) unavailable(run("analyzeTravelRoute")); else lines.push(t("needTwoPlaces")); break; }
      lines.push(t("route", { from: trip.from.name, to: trip.to.name, km: trip.route.distanceKm, hours: Math.round(trip.route.durationSeconds / 360) / 10 }) + ".");
      const risky = trip.waypoints.filter((p: any) => p.hazards.length > 0);
      if (risky.length === 0) lines.push(trip.summary.level === "unknown" ? trip.summary.message : t("noHazardOnRoute"));
      for (const p of risky.slice(0, 5)) lines.push(`- ${p.place} (${p.distanceKm} km): ${p.hazards.map((h: any) => h.detail).join("; ")}`);
      usedForecast = true;
      disclaimer = trip.summary.disclaimer;
      break;
    }

    case "comparison": {
      const cmp = ok("compareLocations");
      if (!cmp) { if (run("compareLocations")) unavailable(run("compareLocations")); else lines.push(t("needTwoPlaces")); break; }
      for (const p of cmp.places) {
        lines.push(`- **${p.location.name}**: ${p.current || p.today ? [temp(p.current?.temperatureC), sky(p.current?.weatherCode, p.current?.weatherText), pairs(["high", temp(p.today?.tempMaxC)], ["low", temp(p.today?.tempMinC)], ["humidity", pct(p.current?.humidityPercent)], ["wind", speed(p.current?.windSpeedKmh)])].filter(Boolean).join(", ") : t("noWeather", { place: p.location.name })}${p.aqi !== null ? `, US AQI **${p.aqi}**` : ""}`);
      }
      break;
    }

    case "outdoor": {
      const o = ok("analyzeOutdoorRisk")?.assessment;
      if (!o || o.rating === null) { lines.push(t("noWeather", { place })); break; }
      lines.push(`${t("outdoor")}, ${place}: **${t(`rating_${o.rating}` as Phrase)}**${o.limiters.length && lang === "en" ? ` (${o.limiters.join(", ")})` : ""}.`);
      if (o.bestWindow) lines.push(`${t("bestTime")}: **${o.bestWindow.start.slice(11, 16)} – ${String((Number(o.bestWindow.end.slice(11, 13)) + 1) % 24).padStart(2, "0")}:00**.`);
      if (w) rain(w, t(FAST_CHECKS[bucket] ?? (bucket as Phrase)));
      disclaimer = o.note;
      break;
    }

    case "confidence": {
      const m = ok("getForecastConfidence");
      if (!m) { unavailable(run("getForecastConfidence")); break; }
      lines.push(`${t("modelsAgree")}, ${place}:`);
      for (const d of m.agreement.slice(0, 4)) if (d.agreement !== "unknown") lines.push(`- ${d.date}: ${d.tempMaxSpreadC !== undefined ? `**${d.tempMaxSpreadC}°C**, ` : ""}${d.precipSpreadMm !== undefined ? `**${d.precipSpreadMm} mm**, ` : ""}${t(`agreement_${d.agreement}` as Phrase)}`);
      if (lang === "en") disclaimer = m.message;
      break;
    }

    case "agriculture": {
      const adv = ok("analyzeAgricultureRisk")?.advisory;
      if (!adv) { outlook(); break; }
      if (lang === "en") lines.push(`${cap(adv.crop)} in ${place}: ${adv.actionReason}`, ...(adv.furtherAdvice ?? []));
      else lines.push(`${t("crop")}: ${adv.crop}, ${place}`);
      for (const f of adv.fieldTasks ?? []) lines.push(`- ${t(f.task as Phrase)}: **${t(f.suitable === null ? "unknown" : f.suitable ? "yes" : "no")}**${lang === "en" ? `. ${f.reason}` : ""}`);
      if (w) rain(forecastWindow(data!, "next_hours"), t("next_hours"));
      disclaimer = adv.disclaimer;
      break;
    }

    case "explanation": {
      const hits = ok("searchKnowledge");
      if (!hits?.length) { lines.push(t("noKnowledge")); break; }
      lines.push(`${hits[0].text}${lang !== "en" ? ` (${t("englishSource")})` : ""}`);
      break;
    }

    default: nowLine();
      if (bucket !== "now") outlook();
  }

  if (data?.dataStatus === "STALE") lines.push(t("staleNote"));
  const source = data?.forecast?.provenance.sourceLabel;
  if (usedForecast && source && !["travel", "agriculture"].includes(u.intent)) lines.push(`_${t("forecastNote")}: ${source}._`);

  const usAqi = data?.aqi?.usAqi;
  return {
    answer: lines.filter(Boolean).join("\n"),
    language: lang,
    severity: alert ? alert.severity : u.intent === "greeting" || u.intent === "explanation" ? "info" : "green",
    recommendation: [...new Set(advice)].join(" "),
    disclaimer,
    followUpSuggestions: place ? (["askTomorrow", "askAir", "askWarnings", "askWeek"] as Phrase[])
      .filter((k) => !(k === "askTomorrow" && u.intent === "precipitation") && !(k === "askAir" && u.intent === "aqi") && !(k === "askWarnings" && u.intent === "warning") && !(k === "askWeek" && u.intent === "forecast"))
      .slice(0, 3).map((k) => t(k, { place })) : [],
    statistics: {
      rainChance: w?.pop, rainAmountMm: w?.mm, tempMax: w?.high ?? data?.forecast?.daily[0]?.tempMaxC, tempMin: w?.low ?? data?.forecast?.daily[0]?.tempMinC,
      temperature: c?.temperatureC, wind: c?.windSpeedKmh, humidity: c?.humidityPercent, cloudCover: c?.cloudCoverPercent, pressure: c?.pressureHpa, uvIndex: c?.uvIndex, usAqi,
    },
  };
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
