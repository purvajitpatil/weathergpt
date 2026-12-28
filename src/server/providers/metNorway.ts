/**
 * WeatherGPT — MET Norway (yr.no) provider: the independent fallback forecast.
 *
 * API: https://api.met.no/weatherapi/locationforecast/2.0/documentation
 * Licence: CC BY 4.0, "Data from MET Norway". Terms ask for an identifying
 * User-Agent with contact details (OUTBOUND_USER_AGENT), at most four decimals
 * in coordinates, and caching until `Expires` — all respected here.
 *
 * Differences from Open-Meteo that stay visible to callers:
 *   - no global precipitation probability, visibility or air quality → undefined;
 *   - hourly steps for about 2.5 days, then six-hourly (`stepHours: 6`);
 *   - daily values are aggregated here from those steps.
 */
import type {
  AirQualityObservation, DailyForecastPoint, HourlyForecastPoint, Provenance, ResolvedLocation, WeatherForecast, WeatherObservation,
} from "../core/models";
import { resilientFetch, getResponse } from "../utils/http";
import { toLocalIso, utcOffsetSeconds } from "../utils/localTime";
import { timezoneForCoordinates } from "./geocoding";
import { finite } from "./openMeteo";
import { FetchLike, WeatherProvider, providerError } from "./types";

interface Details {
  air_temperature?: number;
  air_pressure_at_sea_level?: number;
  cloud_area_fraction?: number;
  dew_point_temperature?: number;
  relative_humidity?: number;
  ultraviolet_index_clear_sky?: number;
  wind_from_direction?: number;
  wind_speed?: number;
  wind_speed_of_gust?: number;
}
interface Period {
  summary?: { symbol_code?: string };
  details?: { precipitation_amount?: number; probability_of_precipitation?: number; air_temperature_max?: number; air_temperature_min?: number };
}
interface Step {
  time: string;
  data: { instant: { details: Details }; next_1_hours?: Period; next_6_hours?: Period; next_12_hours?: Period };
}
interface MetResponse {
  geometry?: { coordinates?: number[] };
  properties?: { meta?: { updated_at?: string }; timeseries?: Step[] };
}

/** MET symbol → [WMO-style code used by our icons, description]. */
const SYMBOLS: Record<string, [number, string]> = {
  clearsky: [0, "Clear sky"], fair: [1, "Mainly clear"], partlycloudy: [2, "Partly cloudy"], cloudy: [3, "Overcast"], fog: [45, "Fog"],
  lightrain: [61, "Slight rain"], rain: [63, "Moderate rain"], heavyrain: [65, "Heavy rain"],
  lightrainshowers: [80, "Slight rain showers"], rainshowers: [81, "Moderate rain showers"], heavyrainshowers: [82, "Violent rain showers"],
  lightsleet: [68, "Light sleet"], sleet: [69, "Sleet"], heavysleet: [69, "Heavy sleet"],
  lightsleetshowers: [68, "Light sleet showers"], sleetshowers: [69, "Sleet showers"], heavysleetshowers: [69, "Heavy sleet showers"],
  lightsnow: [71, "Slight snow"], snow: [73, "Moderate snow"], heavysnow: [75, "Heavy snow"],
  lightsnowshowers: [85, "Slight snow showers"], snowshowers: [85, "Snow showers"], heavysnowshowers: [86, "Heavy snow showers"],
};

export function metSymbol(symbol?: string): { code?: number; text?: string } {
  if (!symbol) return {};
  const base = symbol.replace(/_(day|night|polartwilight)$/, "");
  if (base.endsWith("andthunder")) return { code: 95, text: "Thunderstorm" };
  const hit = SYMBOLS[base];
  return hit ? { code: hit[0], text: hit[1] } : {};
}

const kmh = (ms?: number) => (ms === undefined ? undefined : Math.round(ms * 36) / 10);
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Sunrise and sunset (NOAA approximation, about a minute's accuracy) as epoch ms; undefined on polar days. */
export function sunTimes(date: string, lat: number, lon: number): { sunrise?: number; sunset?: number } {
  const noonUtc = Date.parse(`${date}T12:00:00Z`) - (lon / 15) * 3_600_000;
  const day = (noonUtc - Date.UTC(new Date(noonUtc).getUTCFullYear(), 0, 1)) / 86_400_000;
  const g = (2 * Math.PI * day) / 365;
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
    - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const phi = (lat * Math.PI) / 180;
  const cosH = Math.cos((90.833 * Math.PI) / 180) / (Math.cos(phi) * Math.cos(dec)) - Math.tan(phi) * Math.tan(dec);
  if (cosH < -1 || cosH > 1) return {};
  const half = (Math.acos(cosH) * 180) / Math.PI * 4 * 60_000;
  const noon = noonUtc - eq * 60_000;
  return { sunrise: noon - half, sunset: noon + half };
}

export class MetNorwayProvider implements WeatherProvider {
  readonly id = "met-norway";
  readonly label = "MET Norway (locationforecast)";
  readonly isDemo = false;
  readonly capabilities = { current: true, forecast: true, hourly: true, historical: false, airQuality: false, alerts: false } as const;

  private cache = new Map<string, { expires: number; fetchedAt: string; data: MetResponse }>();
  private fetchImpl: FetchLike;
  private baseUrl: string;

  constructor(opts: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.baseUrl = opts.baseUrl ?? "https://api.met.no/weatherapi/locationforecast/2.0/complete";
  }

  private async load(loc: ResolvedLocation, timeoutMs: number) {
    const key = `${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit;
    const res = await getResponse(this.id, `${this.baseUrl}?lat=${loc.latitude.toFixed(3)}&lon=${loc.longitude.toFixed(3)}`, {
      timeoutMs, fetchImpl: this.fetchImpl,
    });
    const data = (await res.json()) as MetResponse;
    if (!data.properties?.timeseries?.length) throw providerError(this.id, "MET Norway response has no time series", { retryable: false });
    const expires = Date.parse(res.headers.get("expires") ?? "");
    const entry = { expires: Number.isFinite(expires) ? expires : Date.now() + 30 * 60_000, fetchedAt: new Date().toISOString(), data };
    if (this.cache.size >= 300) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, entry);
    return entry;
  }

  private provenance(entry: { fetchedAt: string; data: MetResponse }, minutes: number): Provenance {
    return {
      provider: this.id,
      sourceLabel: this.label,
      sourceUrl: "https://api.met.no/weatherapi/locationforecast/2.0/documentation",
      retrievedAt: entry.fetchedAt,
      validFrom: entry.data.properties?.meta?.updated_at ?? entry.fetchedAt,
      validUntil: new Date(Date.parse(entry.fetchedAt) + minutes * 60_000).toISOString(),
      dataVersion: entry.data.properties?.meta?.updated_at,
      license: "CC BY 4.0",
      isDemo: false,
    };
  }

  private place(loc: ResolvedLocation, data: MetResponse): ResolvedLocation {
    return {
      ...loc,
      timezone: loc.timezone ?? timezoneForCoordinates(loc.latitude, loc.longitude) ?? "UTC",
      elevationM: loc.elevationM ?? finite(data.geometry?.coordinates?.[2]),
    };
  }

  private point(step: Step, tz: string): HourlyForecastPoint {
    const d = step.data.instant.details;
    const period = step.data.next_1_hours ?? step.data.next_6_hours;
    const symbol = metSymbol(period?.summary?.symbol_code ?? step.data.next_12_hours?.summary?.symbol_code);
    return {
      time: toLocalIso(Date.parse(step.time), tz),
      stepHours: step.data.next_1_hours ? 1 : 6,
      temperatureC: finite(d.air_temperature),
      dewPointC: finite(d.dew_point_temperature),
      humidityPercent: finite(d.relative_humidity),
      pressureHpa: finite(d.air_pressure_at_sea_level),
      precipitationMm: finite(period?.details?.precipitation_amount),
      precipitationProbability: finite(period?.details?.probability_of_precipitation),
      weatherCode: symbol.code,
      weatherText: symbol.text,
      cloudCoverPercent: finite(d.cloud_area_fraction),
      windSpeedKmh: kmh(finite(d.wind_speed)),
      windGustKmh: kmh(finite(d.wind_speed_of_gust)),
      windDirectionDeg: finite(d.wind_from_direction),
      uvIndex: finite(d.ultraviolet_index_clear_sky),
    };
  }

  async getCurrent(location: ResolvedLocation, opts?: { timeoutMs?: number }): Promise<WeatherObservation> {
    const entry = await this.load(location, opts?.timeoutMs ?? 10_000);
    const loc = this.place(location, entry.data);
    const steps = entry.data.properties!.timeseries!;
    const now = Date.now();
    const step = [...steps].reverse().find((s) => Date.parse(s.time) <= now) ?? steps[0];
    const at = Date.parse(step.time);
    if (Math.abs(now - at) > 3 * 3_600_000) throw providerError(this.id, "MET Norway has no step for the current hour", { retryable: true });
    const { time, stepHours, precipitationMm, ...rest } = this.point(step, loc.timezone!);
    const sun = sunTimes(time.slice(0, 10), loc.latitude, loc.longitude);
    return {
      ...rest,
      // A six-hour total is not the current hour's rain.
      precipitationMm: stepHours === 1 ? precipitationMm : undefined,
      location: loc,
      timestamp: time,
      utcOffsetSeconds: utcOffsetSeconds(now, loc.timezone),
      observationType: "model_grid",
      isDay: sun.sunrise !== undefined ? now >= sun.sunrise && now < sun.sunset! : undefined,
      provenance: this.provenance(entry, 90),
    };
  }

  async getForecast(location: ResolvedLocation, opts?: { days?: number; timeoutMs?: number; model?: string }): Promise<WeatherForecast> {
    if (opts?.model) throw providerError(this.id, "MET Norway does not offer model selection", { retryable: false });
    const entry = await this.load(location, opts?.timeoutMs ?? 12_000);
    const loc = this.place(location, entry.data);
    const tz = loc.timezone!;
    const steps = entry.data.properties!.timeseries!;
    const points = steps
      .filter((s) => s.data.next_1_hours || s.data.next_6_hours)
      .map((s) => ({ p: this.point(s, tz), six: s.data.next_1_hours ? undefined : s.data.next_6_hours?.details }));

    const byDay = new Map<string, typeof points>();
    for (const x of points) {
      const day = x.p.time.slice(0, 10);
      byDay.set(day, [...(byDay.get(day) ?? []), x]);
    }
    const daily: DailyForecastPoint[] = [];
    for (const [date, list] of byDay) {
      const hours = list.reduce((n, x) => n + (x.p.stepHours ?? 1), 0);
      const isToday = daily.length === 0;
      if (!isToday && hours < 18) continue; // too little of the day to summarise
      const temps = list.flatMap((x) => [x.p.temperatureC, x.six?.air_temperature_max, x.six?.air_temperature_min]).filter((v): v is number => v !== undefined);
      const rain = list.map((x) => x.p.precipitationMm).filter((v): v is number => v !== undefined);
      const wind = list.map((x) => x.p.windSpeedKmh).filter((v): v is number => v !== undefined);
      const gust = list.map((x) => x.p.windGustKmh).filter((v): v is number => v !== undefined);
      const uv = list.map((x) => x.p.uvIndex).filter((v): v is number => v !== undefined);
      const worst = list.reduce<HourlyForecastPoint | undefined>((a, x) => ((x.p.weatherCode ?? -1) > (a?.weatherCode ?? -1) ? x.p : a), undefined);
      const sun = sunTimes(date, loc.latitude, loc.longitude);
      daily.push({
        date,
        partialDay: hours < 23 || undefined,
        weatherCode: worst?.weatherCode,
        weatherText: worst?.weatherText,
        tempMaxC: temps.length ? Math.max(...temps) : undefined,
        tempMinC: temps.length ? Math.min(...temps) : undefined,
        sunrise: sun.sunrise ? toLocalIso(sun.sunrise, tz) : undefined,
        sunset: sun.sunset ? toLocalIso(sun.sunset, tz) : undefined,
        daylightSeconds: sun.sunrise ? Math.round((sun.sunset! - sun.sunrise) / 1000) : undefined,
        precipitationSumMm: rain.length ? round1(rain.reduce((a, b) => a + b, 0)) : undefined,
        windSpeedMaxKmh: wind.length ? Math.max(...wind) : undefined,
        windGustsMaxKmh: gust.length ? Math.max(...gust) : undefined,
        uvIndexMax: uv.length ? Math.max(...uv) : undefined,
      });
    }
    const keep = daily.slice(0, Math.max(1, opts?.days ?? 7));
    const last = keep[keep.length - 1]?.date ?? "";
    return {
      location: loc,
      generatedAt: entry.data.properties?.meta?.updated_at ?? entry.fetchedAt,
      utcOffsetSeconds: utcOffsetSeconds(Date.now(), tz),
      hourly: points.map((x) => x.p).filter((p) => p.time.slice(0, 10) <= last),
      daily: keep,
      provenance: this.provenance(entry, 6 * 60),
    };
  }

  getAirQuality(): Promise<AirQualityObservation> {
    return Promise.reject(providerError(this.id, "MET Norway does not provide global air quality", { retryable: false }));
  }

  getWarnings(): Promise<unknown> {
    return Promise.reject(providerError(this.id, "MET Norway warnings cover Norway only and are not wired", { retryable: false }));
  }

  async health(): Promise<boolean> {
    try {
      await this.getCurrent({ name: "London", latitude: 51.5, longitude: -0.13, fullLabel: "London", source: "health", isDemo: false }, { timeoutMs: 6_000 });
      return true;
    } catch {
      return false;
    }
  }
}
