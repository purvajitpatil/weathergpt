/**
 * WeatherGPT — the specialists. Each is a node's worth of instructions, a short list of tools, and the tools that
 * are always needed for its questions. Running those first saves a model request.
 */
import type { QueryUnderstanding } from "../core/models";
import { ACTIVITIES } from "../services/activity";
import type { AgentToolName } from "./tools";

export type SpecialistId = "weather" | "forecast_comparison" | "risk" | "travel" | "agriculture" | "air_quality" | "disaster" | "personal";
type Planned = { name: AgentToolName; arguments: Record<string, unknown> };
export interface Specialist { label: string; instructions: string; tools: AgentToolName[]; plan: (u: QueryUnderstanding, q: string) => Planned[] }

const p = (name: AgentToolName, args: Record<string, unknown> = {}): Planned => ({ name, arguments: args });
const hoursFor = (u: QueryUnderstanding) => (["tomorrow", "tomorrow_evening"].includes(u.timeRange?.bucket ?? "") ? 48 : 24);
const asksRain = (u: QueryUnderstanding) => u.variables.includes("precipitation");
const activityIn = (q: string) => ACTIVITIES.find((a) => q.toLowerCase().includes(a)) ?? (/\brun|\bjog/i.test(q) ? "running" : /\bcycl|\bbike/i.test(q) ? "cycling" : /\bhik|\btrek/i.test(q) ? "hiking" : "general");
const rangeIn = (q: string) => (/yesterday|काल |कल |நேற்று|నిన్న|গতকাল|ગઈકાલ|ನಿನ್ನೆ/i.test(q) ? "yesterday" : /year|वर्ष|साल|ஆண்டு|సంవత్సర|বছর|વર્ષ|ವರ್ಷ/i.test(q) ? "1y" : /month|30|महिन|महीन|மாத|నెల|মাস|મહિન|ತಿಂಗಳ/i.test(q) ? "30d" : "7d");

export const SPECIALISTS: Record<SpecialistId, Specialist> = {
  weather: {
    label: "Weather Intelligence", instructions: "Answer the weather question directly. Say whether a value is a model estimate for now, a forecast, or past reanalysis.",
    tools: ["get_current_weather", "get_hourly_forecast", "get_daily_forecast", "get_weather_history", "get_weather_warnings", "predict_rain_risk", "evaluate_outdoor_conditions", "compare_locations", "search_knowledge", "search_location"],
    plan: (u, q) => {
      if (u.intent === "explanation") return [p("search_knowledge", { query: q.slice(0, 300) })];
      if (u.intent === "comparison") return u.placePhrases.length >= 2 ? [p("compare_locations", { locations: u.placePhrases.slice(0, 4) })] : [];
      if (u.intent === "historical") return [p("get_weather_history", { range: rangeIn(q) })];
      if (u.intent === "outdoor") return [p("evaluate_outdoor_conditions", { activity: activityIn(q) }), p("get_weather_warnings")];
      const b = u.timeRange?.bucket;
      if (b === "week" || b === "weekend") return [p("get_daily_forecast", { days: 7 }), p("get_weather_warnings")];
      if (!b || b === "now") return [p("get_current_weather"), p("get_hourly_forecast", { hours: 12 }), p("get_weather_warnings")];
      return [p("get_hourly_forecast", { hours: hoursFor(u) }), p("get_weather_warnings"), ...(asksRain(u) ? [p("predict_rain_risk")] : [])];
    },
  },
  forecast_comparison: {
    label: "Forecast Comparison", instructions: "Say which sources agree and by how much they differ. If they disagree, explain what that means for the decision. Agreement is not a probability.",
    tools: ["compare_forecast_models", "predict_temperature_error", "predict_rain_risk", "get_daily_forecast", "get_hourly_forecast", "get_weather_warnings", "search_location"],
    plan: (u) => [p("compare_forecast_models"), p(asksRain(u) ? "predict_rain_risk" : "predict_temperature_error")],
  },
  risk: {
    label: "Weather Risk", instructions: "Keep three things apart: an official warning, the rule-based risk level, and the trained model's probability. Name the usual chance and the model's test result when you quote a probability.",
    tools: ["calculate_weather_risk", "predict_rain_risk", "predict_wind_risk", "detect_weather_anomaly", "get_weather_warnings", "get_hourly_forecast", "get_marine_forecast", "get_flood_forecast", "search_knowledge"],
    plan: (_u, q) => [p("calculate_weather_risk"), p("get_weather_warnings"), ...(/wind|gust|storm|gale|वार|हवा/i.test(q) ? [p("predict_wind_risk")] : []), ...(/wind|gust/i.test(q) ? [] : [p("predict_rain_risk")]), ...(/unusual|normal|anomal|record/i.test(q) ? [p("detect_weather_anomaly")] : [])],
  },
  travel: {
    label: "Travel", instructions: "Give a short itinerary: for each stop or day the weather, what to avoid and the better hours. Say that roads, trains and flights were not checked. Never call the trip safe.",
    tools: ["evaluate_travel_weather", "get_daily_forecast", "get_hourly_forecast", "get_weather_warnings", "evaluate_outdoor_conditions", "search_location"],
    plan: (u, q) => {
      const [a, b] = u.placePhrases;
      if (!a) return [];
      const days = Math.min(7, Number(q.match(/(\d+)[- ]?days?/i)?.[1] ?? 1)) || 1;
      const mode = /flight|\bfly|plane|विमान/i.test(q) ? "flight" : /train|railway|रेल|ट्रेन/i.test(q) ? "train" : "driving";
      const departure = u.timeRange?.bucket === "tomorrow" ? "tomorrow" : undefined;
      return [p("evaluate_travel_weather", { ...(b ? { from: a, to: b } : { to: a }), mode, days_there: days, ...(departure ? { departure } : {}) }), p("get_weather_warnings", { location: b ?? a })];
    },
  },
  agriculture: {
    label: "Agriculture", instructions: "Give weather-based field advice only. Never name a product, a dose or a disease diagnosis. Point to the local agriculture office for those.",
    tools: ["evaluate_agricultural_conditions", "get_daily_forecast", "get_hourly_forecast", "predict_rain_risk", "get_weather_warnings", "get_weather_history"],
    plan: (u) => [...(u.cropHint ? [p("evaluate_agricultural_conditions", { crop: u.cropHint })] : []), p("get_daily_forecast", { days: 5 }), p("get_weather_warnings")],
  },
  air_quality: {
    label: "Air Quality", instructions: "Say whether the value is modelled or measured, and which index it belongs to. Give general precautions, not medical advice.",
    tools: ["get_air_quality", "get_hourly_forecast", "evaluate_outdoor_conditions", "get_weather_warnings", "search_knowledge", "search_location"],
    plan: () => [p("get_air_quality"), p("get_weather_warnings")],
  },
  disaster: {
    label: "Disaster Monitoring", instructions: "Official warnings come first and are quoted with their authority. A reported disaster nearby is not a local warning. If the check was not complete, say that this is not an all-clear, and point to the national authority.",
    tools: ["get_weather_warnings", "get_flood_forecast", "get_marine_forecast", "get_weather_radar", "get_weather_satellite", "calculate_weather_risk", "predict_wind_risk", "predict_rain_risk", "search_knowledge"],
    plan: (u, q) => [p("get_weather_warnings"), ...(u.intent === "marine" ? [p("get_marine_forecast")] : []), ...(/flood|river|बाढ|पूर|बाढ़|வெள்ள|వరద|বন্যা|ಪ್ರವಾಹ/i.test(q) ? [p("get_flood_forecast")] : [])],
  },
  personal: {
    label: "Personal", instructions: "Help with the person's own watches. A new or changed watch is only a proposal until the person approves it. Ask for what is missing instead of guessing it.",
    tools: ["create_monitoring_task", "update_monitoring_task", "pause_monitoring_task", "get_monitoring_task", "list_monitoring_tasks", "search_location"],
    plan: () => [p("list_monitoring_tasks")],
  },
};

const OWN_TASKS = /\bmy (?:agents?|monitor\w*|watch\w*|tasks?|alerts?|notifications?)\b|\b(?:pause|resume|stop|change|update|delete)\b.*\b(?:monitor\w*|watch\w*|task|agent)\b/i;
const RISK = /\brisk|\bdanger|\bheavy rain|\bstorm|\bunusual|\banomal|\bgale|\bstrong wind|जोखिम|धोका|ஆபத்து|ప్రమాద|ঝুঁকি|જોખમ|ಅಪಾಯ/i;

export function specialistFor(u: QueryUnderstanding, q: string, monitoring: boolean): SpecialistId {
  if (monitoring || OWN_TASKS.test(q)) return "personal";
  switch (u.intent) {
    case "travel": return u.placePhrases.length > 0 ? "travel" : "weather";
    case "agriculture": return "agriculture";
    case "aqi": return "air_quality";
    case "warning": case "disaster": case "marine": return "disaster";
    case "confidence": return "forecast_comparison";
    case "explanation": case "comparison": case "historical": return "weather";
    default: return RISK.test(q) ? "risk" : "weather";
  }
}
