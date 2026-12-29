/**
 * WeatherGPT — Outdoor suitability and place comparison.
 * Missing values are named, never replaced by a typical day.
 */
import type { AirQualityObservation, ResolvedLocation, WeatherForecast, WeatherObservation } from "../core/models";
import { addMinutes } from "../utils/localTime";
import { next24h } from "./riskEngine";

export const ACTIVITIES = ["running", "cycling", "cricket", "football", "hiking", "beach", "general"] as const;
export type Activity = (typeof ACTIVITIES)[number];

export interface OutdoorAssessment {
  activity: Activity;
  /** null when too little is known */
  rating: "good" | "fair" | "poor" | "avoid" | null;
  limiters: string[];
  missingInputs: string[];
  /** local start time of the best three-hour daylight-agnostic window in the next 24 h */
  bestWindow?: { start: string; end: string; reason: string };
  note: string;
}

const WIND_LIMIT: Record<Activity, number> = { running: 45, cycling: 30, cricket: 35, football: 45, hiking: 45, beach: 35, general: 45 };

export function assessOutdoor(activity: Activity, obs?: WeatherObservation, fc?: WeatherForecast, aqi?: AirQualityObservation): OutdoorAssessment {
  const hours = next24h(fc);
  const feels = obs?.feelsLikeC ?? obs?.temperatureC;
  const inputs = { temperature: feels, rain: hours[0]?.precipitationProbability ?? hours[0]?.precipitationMm, wind: obs?.windSpeedKmh, air_quality: aqi?.usAqi, uv: obs?.uvIndex };
  const missingInputs = Object.entries(inputs).filter(([, v]) => v === undefined).map(([k]) => k);

  const penalty = (t?: number, pop?: number, mm?: number, wind?: number, code?: number): [number, string][] => {
    const out: [number, string][] = [];
    if (code !== undefined && code >= 95) out.push([100, "thunderstorm"]);
    if (pop !== undefined && pop >= 30) out.push([pop >= 60 ? 45 : 20, `${Math.round(pop)}% chance of rain`]);
    else if (mm !== undefined && mm >= 0.5) out.push([mm >= 2 ? 45 : 20, `${mm} mm of rain`]);
    if (t !== undefined && t >= 32) out.push([t >= 40 ? 80 : t >= 36 ? 40 : 15, `${Math.round(t)} °C heat`]);
    if (t !== undefined && t <= 0) out.push([t <= -15 ? 60 : 20, `${Math.round(t)} °C cold`]);
    if (wind !== undefined && wind >= WIND_LIMIT[activity]) out.push([wind >= WIND_LIMIT[activity] * 1.5 ? 60 : 30, `${Math.round(wind)} km/h wind`]);
    return out;
  };
  const found = penalty(feels, hours[0]?.precipitationProbability, hours[0]?.precipitationMm, obs?.windSpeedKmh, obs?.weatherCode);
  if (aqi?.usAqi !== undefined && aqi.usAqi > 100) found.push([aqi.usAqi > 200 ? 80 : aqi.usAqi > 150 ? 45 : 20, `air quality index ${aqi.usAqi}`]);
  if (obs?.uvIndex !== undefined && obs.uvIndex >= 8) found.push([15, `UV index ${Math.round(obs.uvIndex)}`]);
  const sum = found.reduce((a, [p]) => a + p, 0);

  const scored = hours.map((h) => ({ h, p: penalty(h.feelsLikeC ?? h.temperatureC, h.precipitationProbability, h.precipitationMm, h.windSpeedKmh, h.weatherCode).reduce((a, [p]) => a + p, 0) }));
  let best: { i: number; p: number } | undefined;
  for (let i = 0; i + 2 < scored.length; i++) {
    const hour = Number(scored[i].h.time.slice(11, 13));
    if (hour < 5 || hour > 20 || scored.slice(i, i + 3).some(({ h }) => (h.stepHours ?? 1) > 1)) continue;
    // Hours without a forecast are not good hours.
    if (scored.slice(i, i + 3).some(({ h }) => (h.feelsLikeC ?? h.temperatureC) === undefined && (h.precipitationProbability ?? h.precipitationMm) === undefined)) continue;
    const p = scored[i].p + scored[i + 1].p + scored[i + 2].p;
    if (!best || p < best.p) best = { i, p };
  }
  return {
    activity,
    rating: missingInputs.includes("temperature") && missingInputs.includes("rain") ? null : sum >= 80 ? "avoid" : sum >= 45 ? "poor" : sum >= 20 ? "fair" : "good",
    limiters: found.sort((a, b) => b[0] - a[0]).map(([, text]) => text),
    missingInputs,
    bestWindow: best && { start: scored[best.i].h.time, end: addMinutes(scored[best.i].h.time, 180), reason: best.p === 0 ? "no limiting weather forecast" : "least limiting weather in the next 24 h" },
    note: "A rule-based comfort rating, not medical or safety advice.",
  };
}

export interface PlaceSnapshot {
  location: ResolvedLocation;
  current?: WeatherObservation;
  forecast?: WeatherForecast;
  aqi?: AirQualityObservation;
}

export interface PlaceComparison {
  rows: { metric: "temperature" | "feelsLike" | "humidity" | "wind" | "rainAmount" | "usAqi" | "high" | "low"; unit: string; values: (number | null)[] }[];
}

export function comparePlaces(places: PlaceSnapshot[]): PlaceComparison {
  const row = (metric: PlaceComparison["rows"][number]["metric"], unit: string, get: (p: PlaceSnapshot) => number | undefined) =>
    ({ metric, unit, values: places.map((p) => get(p) ?? null) });
  return {
    rows: [
      row("temperature", "°C", (p) => p.current?.temperatureC),
      row("feelsLike", "°C", (p) => p.current?.feelsLikeC),
      row("high", "°C", (p) => p.forecast?.daily[0]?.tempMaxC),
      row("low", "°C", (p) => p.forecast?.daily[0]?.tempMinC),
      row("humidity", "%", (p) => p.current?.humidityPercent),
      row("wind", "km/h", (p) => p.current?.windSpeedKmh),
      row("rainAmount", "mm", (p) => p.forecast?.daily[0]?.precipitationSumMm),
      row("usAqi", "US AQI", (p) => p.aqi?.usAqi),
    ],
  };
}
