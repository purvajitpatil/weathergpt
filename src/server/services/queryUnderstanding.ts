/**
 * WeatherGPT — Query understanding (deterministic).
 *
 * Converts natural-language / code-mixed queries into a structured intent
 * WITHOUT calling an LLM. The LLM is only used later, for explanation.
 */
import type { Intent, TimeBucket, QueryUnderstanding, ResolvedLocation, TimeRange } from "../core/models";
import { findInAliasIndex, CITY_ALIASES, normalizeText } from "./locationService";

const AGRI_TERMS = [
  "crop", "crops", "farmer", "sowing", "harvest", "irrigate", "irrigation",
  "pesticide", "spraying", "fertilizer", "soybean", "cotton", "wheat", "rice",
  "sugarcane", "onion", "फसल", "पिक", "शेती", "पेरणी", "सिंचन", "कीटकनाशक",
  "खते", "बीज", "किसान", "सोयाबीन", "कापूस", "गहू", "तांदूळ", "ऊस", "कांदा",
];

const DISASTER_TERMS = [
  "cyclone", "flood", "flooding", "landslide", "अतिवृष्टी", "पूर", "बाढ", "चक्रीवादळ",
  "वादळ", "भुस्कंपन", "त्सुनामी",
];

const WARNING_TERMS = [
  "warning", "alert", "alerts", "danger", "advisory", "evacuate", "इशारा", "चेतावणी",
  "सूचना", "सतर्क", "अलर्ट", "आपत्ती", "red alert", "orange alert",
];

const RAIN_TERMS = ["rain", "rainfall", "paus", "baarish", "precipitation", "पाऊस", "बारिश", "वर्षा", "भिजणार", "padel"];
const TEMP_TERMS = ["temperature", "temperatures", "hot", "cold", "heat", "गरम", "थंड", "तापमान", "उष्णता", "गार"];
const WIND_TERMS = ["wind", "winds", "windy", "वारा", "वाऱ्याचा", "हवा"];
const HUMIDITY_TERMS = ["humidity", "humid", "आर्द्रता", "दमट"];
const AQI_TERMS = ["aqi", "air quality", "pollution", "poor air", "pm2.5", "pm10", "हवेची गुणवत्ता", "प्रदूषण", "वायू प्रदूषण"];
const FORECAST_TERMS = ["forecast", "weather for", "outlook", "बदल", "अंदाज", "हवामान", "pradarshan"];
const CURRENT_TERMS = ["current", "right now", "now", "आत्ता", "आज", "सध्या", "अभी"];
const GREETING_TERMS = ["hi", "hello", "hey", "namaste", "नमस्ते", "नमस्कार", "काय", "cha"];
const HISTORICAL_TERMS = ["yesterday", "last week", "last month", "काल", "मागील"];
const COMPARISON_TERMS = [" vs ", "vs ", "compare", "comparison", "better", "difference", "तुलना"];

const TOMORROW_RE = /\b(?:tomorrow|tmrw|उद्या|उदयाकडे)\b/i;
const TONIGHT_RE = /\b(?:tonight|रात्री|आज रात्री)\b/i;
const THIS_WEEKEND_RE = /\b(?:this weekend|weekend|शनिवार|रविवार)\b/i;
const NEXT_WEEK_RE = /\b(?:next week|coming week|पुढील आठवडा|आठवडा)\b/i;
const EVENING_RE = /\b(?:evening|संध्याकाळी|सायंकाळी|शाम)\b/i;
const TOMORROW_EVENING_RE = /\b(?:tomorrow evening|काल शाम|उद्या संध्याकाळी|उद्या सायंकाळी)\b/i;
const NEXT_HOURS_RE = /\b(?:next \d+ hours?|coming hours|next few hours)\b/i;

export type QueryLanguage = "en" | "hi" | "mr" | "code-mixed" | "unknown";

export function detectLanguage(raw: string): QueryLanguage {
  const s = raw.trim();
  if (!s) return "unknown";
  const devanagari = /[\u0900-\u097F]/.test(s);
  if (!devanagari) {
    // latin script — english, possibly with transliterated Hindi/Marathi tokens
    const codeMixTokens = ["paus", "baarish", "padel", "pradarshan", "udya", "kal", "barish", "mausam"];
    const lower = s.toLowerCase();
    const codeMixCount = codeMixTokens.filter((t) => new RegExp(`\\b${t}\\b`, "i").test(lower)).length;
    return codeMixCount > 0 ? "code-mixed" : "en";
  }
  // Devanagari scripts: Marathi vs Hindi heuristics
  const mrMarkers = ["पाऊस", "उद्या", "एकटे", "असल्यास", "संध्याकाळी", "सायंकाळी", "आहे का", "पुण्यात"];
  const hiMarkers = ["बारिश", "कल", "होगी", "होगा", "बारिश", "क्या", "में", "रखना"];
  const mrHits = mrMarkers.filter((m) => s.includes(m)).length;
  const hiHits = hiMarkers.filter((m) => s.includes(m)).length;
  if (mrHits > hiHits) return "mr";
  if (hiHits > mrHits) return "hi";
  return "hi"; // neutral Devanagari defaults to Hindi
}

export function detectLanguageCode(raw: string): string {
  const lang = detectLanguage(raw);
  if (lang === "mr") return "mr";
  if (lang === "hi") return "hi";
  if (lang === "en") return "en";
  return "en";
}

export function detectIntent(q: string): Intent {
  const s = q.toLowerCase();

  const hasAny = (terms: string[]) => terms.some((t) => s.includes(t.toLowerCase()));

  if (hasAny(AGRI_TERMS)) return "agriculture";
  if (hasAny(DISASTER_TERMS)) return "disaster";
  if (hasAny(WARNING_TERMS)) return "warning";
  if (hasAny(AQI_TERMS)) return "aqi";
  if (hasAny(COMPARISON_TERMS)) return "comparison";
  if (hasAny(HISTORICAL_TERMS)) return "historical";
  if (hasAny(RAIN_TERMS)) return "precipitation";
  if (hasAny(TEMP_TERMS)) return "temperature";
  if (hasAny(WIND_TERMS)) return "wind";
  if (hasAny(HUMIDITY_TERMS)) return "current_weather";
  if (hasAny(FORECAST_TERMS)) return "forecast";
  if (TOMORROW_RE.test(s)) return "forecast";
  if (hasAny(CURRENT_TERMS)) return "current_weather";
  if (hasAny(GREETING_TERMS)) return "greeting";

  return "current_weather";
}

export interface DetectedTime {
  bucket: TimeBucket;
  label: string;
  startISO?: string;
  endISO?: string;
}

export function detectTime(q: string): DetectedTime {
  const s = q.toLowerCase();
  const now = new Date();
  // Use Asia/Kolkata timezone for all date calculations
  const kolkataOffset = 5.5 * 60 * 60 * 1000; // UTC+5:30 in ms

  // Helper to get start of day in IST
  const startOfDayIST = (date: Date) => {
    const utc = date.getTime() + kolkataOffset;
    const d = new Date(utc);
    d.setUTCHours(0, 0, 0, 0);
    return new Date(d.getTime() - kolkataOffset);
  };

  // Helper to get end of day in IST
  const endOfDayIST = (date: Date) => {
    const utc = date.getTime() + kolkataOffset;
    const d = new Date(utc);
    d.setUTCHours(23, 59, 59, 999);
    return new Date(d.getTime() - kolkataOffset);
  };

  const todayStart = startOfDayIST(now);
  const todayEnd = endOfDayIST(now);
  const tomorrowStart = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowEnd = new Date(todayEnd.getTime() + 24 * 60 * 60 * 1000);

  if (TOMORROW_EVENING_RE.test(s)) {
    return { bucket: "tomorrow_evening", label: "tomorrow evening", startISO: new Date(tomorrowStart.getTime() + 15 * 60 * 60 * 1000).toISOString(), endISO: new Date(tomorrowStart.getTime() + 23 * 60 * 60 * 1000).toISOString() };
  }
  if (THIS_WEEKEND_RE.test(s) && TOMORROW_RE.test(s)) {
    const saturday = new Date(todayStart);
    saturday.setDate(saturday.getDate() + ((6 - saturday.getDay()) % 7));
    const sunday = new Date(saturday);
    sunday.setDate(sunday.getDate() + 1);
    return { bucket: "weekend", label: "this weekend", startISO: saturday.toISOString(), endISO: endOfDayIST(sunday).toISOString() };
  }
  if (NEXT_WEEK_RE.test(s)) {
    const nextMonday = new Date(todayStart);
    nextMonday.setDate(nextMonday.getDate() + ((8 - nextMonday.getDay()) % 7) || 7);
    const nextSunday = new Date(nextMonday);
    nextSunday.setDate(nextSunday.getDate() + 6);
    return { bucket: "week", label: "next week", startISO: nextMonday.toISOString(), endISO: endOfDayIST(nextSunday).toISOString() };
  }
  if (TOMORROW_RE.test(s)) {
    return { bucket: "tomorrow", label: "tomorrow", startISO: tomorrowStart.toISOString(), endISO: tomorrowEnd.toISOString() };
  }
  if (NEXT_HOURS_RE.test(s)) {
    return { bucket: "next_hours", label: "next hours", startISO: now.toISOString(), endISO: new Date(now.getTime() + 12 * 60 * 60 * 1000).toISOString() };
  }
  if (TONIGHT_RE.test(s)) {
    return { bucket: "tonight", label: "tonight", startISO: new Date(todayStart.getTime() + 18 * 60 * 60 * 1000).toISOString(), endISO: tomorrowStart.toISOString() };
  }
  if (EVENING_RE.test(s)) {
    return { bucket: "tomorrow_evening", label: "evening", startISO: new Date(todayStart.getTime() + 15 * 60 * 60 * 1000).toISOString(), endISO: new Date(todayStart.getTime() + 23 * 60 * 60 * 1000).toISOString() };
  }
  if (THIS_WEEKEND_RE.test(s)) {
    const saturday = new Date(todayStart);
    saturday.setDate(saturday.getDate() + ((6 - saturday.getDay()) % 7));
    const sunday = new Date(saturday);
    sunday.setDate(sunday.getDate() + 1);
    return { bucket: "weekend", label: "this weekend", startISO: saturday.toISOString(), endISO: endOfDayIST(sunday).toISOString() };
  }
  if (HISTORICAL_TERMS.some((t) => s.includes(t.toLowerCase()))) {
    return { bucket: "now", label: "now", startISO: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(), endISO: now.toISOString() };
  }
  return { bucket: "now", label: "now", startISO: now.toISOString(), endISO: todayEnd.toISOString() };
}

export function detectVariables(q: string): string[] {
  const s = q.toLowerCase();
  const vars: string[] = [];
  if (RAIN_TERMS.some((t) => s.includes(t.toLowerCase()))) vars.push("precipitation");
  if (TEMP_TERMS.some((t) => s.includes(t.toLowerCase()))) vars.push("temperature");
  if (WIND_TERMS.some((t) => s.includes(t.toLowerCase()))) vars.push("wind");
  if (HUMIDITY_TERMS.some((t) => s.includes(t.toLowerCase()))) vars.push("humidity");
  if (AQI_TERMS.some((t) => s.includes(t.toLowerCase()))) vars.push("aqi");
  if (/(uv|ultraviolet)/.test(s)) vars.push("uv");
  if (vars.length === 0) vars.push("overall");
  return vars;
}

export function detectCrop(q: string): string | undefined {
  const cropMap: [string, string][] = [
    ["soybean", "soybean"], ["सोयाबीन", "soybean"],
    ["cotton", "cotton"], ["कापूस", "cotton"],
    ["wheat", "wheat"], ["गहू", "wheat"],
    ["rice", "rice"], ["तांदूळ", "rice"], ["paddy", "rice"],
    ["sugarcane", "sugarcane"], ["ऊस", "sugarcane"],
    ["onion", "onion"], ["कांदा", "onion"],
  ];
  const s = q.toLowerCase();
  const found = cropMap.find(([token]) => s.includes(token.toLowerCase()));
  return found?.[1];
}

/** Normalize the query for downstream use (keeps Devanagari intact). */
export function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * Extract a place mention from the query text.
 * Uses: 1) coordinate pairs, 2) built-in alias map (multilingual), 3) containment matching.
 * Returns ResolvedLocation or null if no place detected.
 */
export function extractPlace(query: string): ResolvedLocation | null {
  const normalized = normalizeText(query);

  // 1. Check for coordinate pairs like "13.08,80.27" or "13.0827, 80.2707"
  const coordMatch = normalized.match(/^([+-]?\d{1,2}\.\d{3,}),\s*([+-]?\d{1,3}\.\d{3,})$/);
  if (coordMatch) {
    const lat = parseFloat(coordMatch[1]);
    const lon = parseFloat(coordMatch[2]);
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return {
        name: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        latitude: lat,
        longitude: lon,
        fullLabel: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        source: "user-coordinates",
        isDemo: false,
      };
    }
  }

  // 2. Exact alias match from the built-in multilingual map
  const aliasHit = findInAliasIndex(normalized);
  if (aliasHit) return aliasHit;

  // 3. Containment match - find city name mentioned within the query text
  // e.g., "will it rain in पुणे tomorrow" -> "पुणे"
  let best: { alias: string; entry: typeof CITY_ALIASES[0] } | null = null;
  for (const item of ALIAS_INDEX) {
    if (normalized.includes(item.alias) && item.alias.length >= 2) {
      if (!best || item.alias.length > best.alias.length) best = item;
    }
  }
  if (best) {
    const entry = best.entry;
    return {
      name: entry.name,
      state: entry.state,
      country: entry.country,
      countryCode: entry.countryCode,
      latitude: entry.latitude,
      longitude: entry.longitude,
      timezone: entry.timezone,
      fullLabel: [entry.name, entry.state, entry.country].filter(Boolean).join(", "),
      source: "alias-map",
      isDemo: false,
    };
  }

  return null;
}

// Re-export ALIAS_INDEX for internal use
const ALIAS_INDEX = CITY_ALIASES.flatMap(entry =>
  entry.aliases.map(alias => ({ alias: normalizeText(alias), entry }))
).concat(CITY_ALIASES.map(entry => ({ alias: normalizeText(entry.name), entry })));

export function understand(raw: string): QueryUnderstanding {
  const normalizedQuery = normalizeQuery(raw);
  const intent = detectIntent(normalizedQuery);
  const detected = detectTime(normalizedQuery);

  // Extract place from query text
  const extractedPlace = extractPlace(normalizedQuery);

  // Resolution confidence: resolved if we have both intent != unknown AND place extracted
  let resolution: "resolved" | "partial" | "unresolved" = "unresolved";
  if (intent !== "unknown" && extractedPlace) {
    resolution = "resolved";
  } else if (intent !== "unknown" || extractedPlace) {
    resolution = "partial";
  }

  const timeRange: TimeRange = {
    bucket: detected.bucket,
    label: detected.label,
    startISO: detected.startISO,
    endISO: detected.endISO,
  };

  return {
    rawQuery: raw,
    intent,
    locationHint: normalizedQuery,
    extractedPlace,
    variables: detectVariables(normalizedQuery),
    timeRange,
    language: detectLanguageCode(normalizedQuery),
    cropHint: detectCrop(normalizedQuery),
    resolution,
    normalizedQuery,
  };
}