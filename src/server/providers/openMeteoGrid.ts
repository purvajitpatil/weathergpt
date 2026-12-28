/**
 * WeatherGPT — many points in one request, for the map and the world overview.
 *
 * Values are model output for "now", never station reports. Points that could not be
 * read are left out rather than filled in.
 */
import { getJson } from "../utils/http";
import type { FetchLike } from "./types";
import { finite, wmoText } from "./openMeteo";

export interface PointConditions {
  latitude: number;
  longitude: number;
  temperatureC?: number;
  humidityPercent?: number;
  precipitationMm?: number;
  cloudCoverPercent?: number;
  windSpeedKmh?: number;
  windDirectionDeg?: number;
  windGustKmh?: number;
  pressureHpa?: number;
  weatherCode?: number;
  weatherText?: string;
  isDay?: boolean;
  usAqi?: number;
  pm25?: number;
  /** ISO UTC */
  validTime?: string;
  source: string;
}

type Current = Record<string, number | string | null | undefined>;
interface Row { current?: Current }

const key = (url: string, apiKey?: string) => (apiKey ? `${url.replace("https://", "https://customer-")}&apikey=${encodeURIComponent(apiKey)}` : url);
const coords = (points: { latitude: number; longitude: number }[]) =>
  `latitude=${points.map((p) => p.latitude).join(",")}&longitude=${points.map((p) => p.longitude).join(",")}&timezone=GMT`;
const utc = (t: unknown) => (typeof t === "string" ? `${t}:00Z` : undefined);

export async function openMeteoPoints(points: { latitude: number; longitude: number }[], opts: { apiKey?: string; fetchImpl?: FetchLike; timeoutMs?: number } = {}): Promise<PointConditions[]> {
  const url = `https://api.open-meteo.com/v1/forecast?${coords(points)}&current=temperature_2m,relative_humidity_2m,precipitation,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,weather_code,is_day`;
  const data = await getJson<Row | Row[]>("open-meteo", key(url, opts.apiKey), { timeoutMs: opts.timeoutMs, fetchImpl: opts.fetchImpl });
  return (Array.isArray(data) ? data : [data]).flatMap((row, i): PointConditions[] => {
    const c = row.current;
    if (!c || !points[i]) return [];
    const code = finite(c.weather_code);
    return [{
      ...points[i],
      temperatureC: finite(c.temperature_2m), humidityPercent: finite(c.relative_humidity_2m), precipitationMm: finite(c.precipitation),
      cloudCoverPercent: finite(c.cloud_cover), windSpeedKmh: finite(c.wind_speed_10m), windDirectionDeg: finite(c.wind_direction_10m),
      windGustKmh: finite(c.wind_gusts_10m), pressureHpa: finite(c.pressure_msl), weatherCode: code, weatherText: code === undefined ? undefined : wmoText(code),
      isDay: c.is_day === undefined || c.is_day === null ? undefined : c.is_day === 1, validTime: utc(c.time), source: "Open-Meteo",
    }];
  });
}

export async function openMeteoAirPoints(points: { latitude: number; longitude: number }[], opts: { apiKey?: string; fetchImpl?: FetchLike; timeoutMs?: number } = {}): Promise<PointConditions[]> {
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?${coords(points)}&current=us_aqi,pm2_5`;
  const data = await getJson<Row | Row[]>("open-meteo-air-quality", key(url, opts.apiKey), { timeoutMs: opts.timeoutMs, fetchImpl: opts.fetchImpl });
  return (Array.isArray(data) ? data : [data]).flatMap((row, i): PointConditions[] =>
    row.current && points[i]
      ? [{ ...points[i], usAqi: finite(row.current.us_aqi), pm25: finite(row.current.pm2_5), validTime: utc(row.current.time), source: "Open-Meteo (CAMS)" }]
      : []);
}

/** Model run times published by Open-Meteo. */
export interface ModelRun { initializedAt?: string; availableAt?: string; updateIntervalHours?: number; stepHours?: number }

export async function openMeteoModelRun(model: string, opts: { fetchImpl?: FetchLike } = {}): Promise<ModelRun> {
  const m = await getJson<Record<string, number>>("open-meteo", `https://api.open-meteo.com/data/${model}/static/meta.json`, { timeoutMs: 5_000, fetchImpl: opts.fetchImpl });
  const iso = (s?: number) => (finite(s) ? new Date(s! * 1000).toISOString() : undefined);
  return {
    initializedAt: iso(m.last_run_initialisation_time), availableAt: iso(m.last_run_availability_time),
    updateIntervalHours: finite(m.update_interval_seconds) && m.update_interval_seconds / 3600,
    stepHours: finite(m.temporal_resolution_seconds) && m.temporal_resolution_seconds / 3600,
  };
}
