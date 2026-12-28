/**
 * WeatherGPT — Agriculture Advisory Engine.
 *
 * Deterministic rule engine over (crop, stage, weather, forecast, soil/context).
 * The crop list & rules are loaded from backend config (crops.json).
 * The LLM never invents agronomic decisions; it only explains engine output.
 */
import cropsFile from "../config/crops.json";
import { localIsoToEpoch, toLocalIso } from "../utils/localTime";
import type {
  AgricultureAdvisory,
  CropContext,
  RiskLevel,
  WeatherForecast,
  WeatherObservation,
} from "../core/models";

interface CropStage {
  id: string;
  label: string;
}

interface CropRule {
  reasonCode: string;
  condition: string;
  /** crop stages the rule applies to; all when omitted */
  stages?: string[];
  riskLevel: RiskLevel;
  action: string;
  window?: string;
  message: string;
}

interface CropConfig {
  id: string;
  name: string;
  aliases: string[];
  season: string;
  stages: CropStage[];
  rules: CropRule[];
}

interface CropsFile {
  crops: CropConfig[];
}

export interface AgriWeatherContext {
  observation?: WeatherObservation;
  forecast?: WeatherForecast;
}

const loadCrops = (): CropConfig[] => (cropsFile as unknown as CropsFile).crops;

/** Every value is optional: a rule whose input is missing is reported, not assumed. */
export interface ConditionEnv {
  rainSum?: number;
  tempMax?: number;
  tempMin?: number;
  humidity?: number;
  popToday?: number;
  popTomorrow?: number;
  wind?: number;
}

const known = (values: (number | undefined)[]): number[] => values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
const max = (values: (number | undefined)[]): number | undefined => {
  const v = known(values);
  return v.length > 0 ? Math.max(...v) : undefined;
};

function buildEnv(obs?: WeatherObservation, fc?: WeatherForecast): ConditionEnv {
  const zone = fc?.location.timezone ?? obs?.location.timezone;
  const now = Date.now();
  const today = toLocalIso(now, zone).slice(0, 10);
  const next24 = (fc?.hourly ?? []).filter((h) => {
    const t = localIsoToEpoch(h.time, zone);
    return t > now - 3_600_000 && t <= now + 24 * 3_600_000;
  });
  const day = fc?.daily.find((d) => d.date === today) ?? fc?.daily[0];
  const hourlyRain = known(next24.map((h) => h.precipitationMm));
  return {
    rainSum: hourlyRain.length > 0 ? Math.round(hourlyRain.reduce((a, b) => a + b, 0) * 10) / 10 : day?.precipitationSumMm,
    tempMax: day?.tempMaxC,
    tempMin: day?.tempMinC,
    humidity: obs?.humidityPercent ?? next24[0]?.humidityPercent,
    popToday: day?.precipitationProbabilityMax,
    popTomorrow: max(next24.map((h) => h.precipitationProbability)),
    wind: max([obs?.windSpeedKmh, ...next24.map((h) => h.windSpeedKmh)]),
  };
}

const and = (...tests: (boolean | undefined)[]) => (tests.includes(false) ? false : tests.includes(undefined) ? undefined : true);
const gt = (v: number | undefined, n: number) => (v === undefined ? undefined : v > n);
const lt = (v: number | undefined, n: number) => (v === undefined ? undefined : v < n);

const NUMERIC_CONDITIONS: Record<string, (env: ConditionEnv, limit: number) => boolean | undefined> = {
  rain_sum_today_gt: (e, n) => gt(e.rainSum, n),
  temp_max_gt: (e, n) => gt(e.tempMax, n),
  temp_min_lt: (e, n) => lt(e.tempMin, n),
  pop_tomorrow_gt: (e, n) => gt(e.popTomorrow, n),
  wind_gt: (e, n) => gt(e.wind, n),
  humidity_gt_and_pop_tomorrow_gt: (e, n) => and(gt(e.humidity, n), gt(e.popTomorrow, 60)),
};

/** true / false, or undefined when the weather inputs it needs are missing. */
export function evalCondition(condition: string, env: ConditionEnv): boolean | undefined {
  const c = condition.trim();
  if (c === "dry_and_mild") {
    // Probability is optional here: some providers only give amounts.
    return and(lt(env.rainSum, 1), env.popTomorrow === undefined ? true : env.popTomorrow < 40, lt(env.tempMax, 35.1), gt(env.tempMax, 14.9));
  }
  const both = c.match(/^humidity_gt_(\d+)_and_pop_tomorrow_gt_(\d+)$/);
  if (both) return and(gt(env.humidity, Number(both[1])), gt(env.popTomorrow, Number(both[2])));
  const m = c.match(/^(.*)_(\d+(?:\.\d+)?)$/);
  const fn = m && NUMERIC_CONDITIONS[m[1]];
  return fn ? fn(env, Number(m[2])) : false;
}

export interface FieldTask {
  task: "spraying" | "irrigation" | "harvest";
  /** null = not enough data to say */
  suitable: boolean | null;
  reason: string;
}

function fieldTasks(env: ConditionEnv): FieldTask[] {
  const rainSoon = env.popTomorrow !== undefined ? env.popTomorrow >= 40 : env.rainSum !== undefined ? env.rainSum >= 1 : undefined;
  const rainText = env.popTomorrow !== undefined ? `rain chance up to ${Math.round(env.popTomorrow)}%` : `${env.rainSum} mm of rain`;
  const spray: FieldTask = env.wind === undefined || rainSoon === undefined
    ? { task: "spraying", suitable: null, reason: "Wind or rain data is missing." }
    : env.wind > 15 ? { task: "spraying", suitable: false, reason: `Wind up to ${Math.round(env.wind)} km/h in the next 24 h would cause drift.` }
    : rainSoon ? { task: "spraying", suitable: false, reason: `Expected ${rainText} in the next 24 h could wash it off.` }
    : { task: "spraying", suitable: true, reason: "Light wind and little rain in the next 24 h." };
  const water: FieldTask = env.rainSum === undefined
    ? { task: "irrigation", suitable: null, reason: "Rain amount is missing." }
    : env.rainSum >= 10 ? { task: "irrigation", suitable: false, reason: `${env.rainSum} mm of rain is forecast in the next 24 h.` }
    : { task: "irrigation", suitable: true, reason: `Only ${env.rainSum} mm of rain is forecast in the next 24 h. Check soil moisture first.` };
  const cut: FieldTask = rainSoon === undefined
    ? { task: "harvest", suitable: null, reason: "Rain data is missing." }
    : rainSoon ? { task: "harvest", suitable: false, reason: `Expected ${rainText} in the next 24 h.` }
    : { task: "harvest", suitable: true, reason: "Little rain is forecast in the next 24 h." };
  return [spray, water, cut];
}

function soilNote(soil: string | undefined, env: ConditionEnv): string | undefined {
  if ((soil === "clay" || soil === "black") && (env.rainSum ?? 0) >= 20) return "Clay and black soils drain slowly. Check for standing water after this rain.";
  if (soil === "sandy" && env.rainSum !== undefined && env.rainSum < 2 && (env.tempMax ?? 0) >= 32) return "Sandy soil dries quickly in this heat. Check soil moisture more often.";
  return undefined;
}

export class AgricultureEngine {
  private crops: CropConfig[];

  constructor(crops?: CropConfig[]) {
    this.crops = crops ?? loadCrops();
  }

  listCrops(): { id: string; name: string; season: string; stages: CropStage[] }[] {
    return this.crops.map((c) => ({ id: c.id, name: c.name, season: c.season, stages: c.stages }));
  }

  findCrop(hint?: string): CropConfig | undefined {
    if (!hint) return undefined;
    const q = hint.toLowerCase().trim();
    return this.crops.find(
      (c) =>
        c.id === q ||
        c.name.toLowerCase() === q ||
        c.aliases.some((a) => a.toLowerCase() === q)
    );
  }

  /** core advisory computation — deterministic, prior to any LLM explanation */
  compute(ctx: CropContext, weather: AgriWeatherContext): AgricultureAdvisory | null {
    const crop = this.findCrop(ctx.crop);
    if (!crop) return null;

    const stage = crop.stages.find((s) => s.id === ctx.stage) ?? crop.stages[0];
    const env = buildEnv(weather.observation, weather.forecast);

    const rules = crop.rules.filter((r) => !r.stages || r.stages.includes(stage.id));
    const results = rules.map((rule) => ({ rule, hit: evalCondition(rule.condition, env) }));
    const matched = results.filter((r) => r.hit === true).map((r) => r.rule);
    const undecided = results.filter((r) => r.hit === undefined).map((r) => r.rule.reasonCode);
    const missingInputs = Object.entries({ rain_amount: env.rainSum, max_temperature: env.tempMax, min_temperature: env.tempMin, humidity: env.humidity, rain_probability: env.popTomorrow, wind: env.wind })
      .filter(([, v]) => v === undefined).map(([k]) => k);

    const noData = matched.length === 0 && undecided.length === results.length;
    const rule: CropRule = matched[0] ?? {
      reasonCode: noData ? "insufficient_weather_data" : "no_weather_trigger",
      condition: "n/a",
      riskLevel: noData ? "unknown" : "low",
      action: noData ? "wait_for_data" : "monitor_conditions",
      message: noData
        ? "There is not enough weather data to assess this crop right now."
        : `No weather trigger was found for ${crop.name} at the ${stage.label} stage. Continue routine monitoring.`,
    };
    return {
      crop: crop.id,
      stage: stage.id,
      action: rule.action,
      actionReason: rule.message,
      reasonCodes: [...matched.map((r) => r.reasonCode), ...(matched.length === 0 ? [rule.reasonCode] : [])],
      furtherAdvice: matched.slice(1).map((r) => r.message),
      fieldTasks: fieldTasks(env),
      missingInputs,
      inputs: env as Record<string, number | undefined>,
      soil: ctx.soil,
      soilNote: soilNote(ctx.soil, env),
      irrigationNote: ctx.irrigationAvailable ? undefined : "No irrigation is available, so advice about watering applies only to rain-fed measures such as mulching.",
      riskLevel: rule.riskLevel,
      window: rule.window ?? "next_48h",
      advisoryType: "weather_derived",
      evidenceRefs: [],
      disclaimer:
        "Decision support derived from forecast weather only. It does not see your field, soil test or pest pressure, and it never recommends a product or dose. " +
        "Ask your local agricultural extension service before significant decisions.",
    };
  }
}

export const agricultureEngine = new AgricultureEngine();