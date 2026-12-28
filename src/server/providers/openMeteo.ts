/**
 * WeatherGPT — Open-Meteo provider (real global weather data).
 *
 * Data source: https://open-meteo.com/ — model output derived from
 * GFS/HRRR, ICON (DWD), ECMWF IFS (HRES/ENS), Météo-France, JMA, UKMO, etc.
 * No API key is required for the non-commercial hosted endpoint. Data is
 * licensed CC-BY 4.0 — attribution is shown in provenance.sourceLabel/Url.
 *
 * IMPORTANT: Open-Meteo returns NUMERICAL WEATHER MODEL output, not station
 * observations. Every observation is tagged `observationType: "model_grid"`.
 * Missing fields are left `undefined` (serialized as null), never zero-filled.
 *
 * Docs: https://open-meteo.com/en/docs
 */
import { resilientFetch } from "../utils/http";
import type {
  ResolvedLocation,
  WeatherObservation,
  WeatherForecast,
  HourlyForecastPoint,
  DailyForecastPoint,
  AirQualityObservation,
  Provenance,
} from "../core/models";
import { WeatherProvider, FetchLike, providerError } from "./types";
import { toLocalIso } from "../utils/localTime";
import { euCategory, particulateAqi, type AqiIndex } from "../services/aqiStandards";

const WMO_CODES = new Map<number, string>([
  [0, "Clear sky"],
  [1, "Mainly clear"],
  [2, "Partly cloudy"],
  [3, "Overcast"],
  [45, "Fog"],
  [48, "Depositing rime fog"],
  [51, "Light drizzle"],
  [53, "Moderate drizzle"],
  [55, "Dense drizzle"],
  [56, "Light freezing drizzle"],
  [57, "Dense freezing drizzle"],
  [61, "Slight rain"],
  [63, "Moderate rain"],
  [65, "Heavy rain"],
  [66, "Light freezing rain"],
  [67, "Heavy freezing rain"],
  [71, "Slight snow"],
  [73, "Moderate snow"],
  [75, "Heavy snow"],
  [77, "Snow grains"],
  [80, "Slight rain showers"],
  [81, "Moderate rain showers"],
  [82, "Violent rain showers"],
  [85, "Slight snow showers"],
  [86, "Heavy snow showers"],
  [95, "Thunderstorm"],
  [96, "Thunderstorm with slight hail"],
  [99, "Thunderstorm with heavy hail"],
]);

export function wmoText(code: number | undefined | null): string {
  if (code === undefined || code === null) return "";
  return WMO_CODES.get(Math.round(code)) ?? `Weather code ${code}`;
}

/** Guard: a finite number or undefined (never NaN, never zero-filled). */
export function finite(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

const CURRENT_FIELDS = [
  "temperature_2m", "relative_humidity_2m", "apparent_temperature", "is_day",
  "precipitation", "rain", "showers", "snowfall", "weather_code",
  "cloud_cover", "pressure_msl", "surface_pressure", "wind_speed_10m",
  "wind_direction_10m", "wind_gusts_10m",
].join(",");

// Additional fields that Open-Meteo only exposes on the hourly timeline.
const CURRENT_SUPPLEMENT_FIELDS = ["precipitation_probability", "uv_index", "visibility", "dew_point_2m"].join(",");

const HOURLY_FIELDS = [
  "temperature_2m", "apparent_temperature", "relative_humidity_2m", "dew_point_2m",
  "precipitation_probability", "precipitation", "rain", "snowfall",
  "weather_code", "cloud_cover", "wind_speed_10m", "wind_gusts_10m",
  "wind_direction_10m", "pressure_msl", "visibility", "uv_index",
].join(",");

const DAILY_FIELDS = [
  "weather_code", "temperature_2m_max", "temperature_2m_min", "sunrise",
  "sunset", "daylight_duration", "precipitation_probability_max", "precipitation_sum",
  "precipitation_hours", "wind_speed_10m_max", "wind_gusts_10m_max", "uv_index_max",
].join(",");

const AQI_CURRENT_FIELDS = "us_aqi,european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone,carbon_monoxide,sulphur_dioxide";

interface HourlyResponse {
  time?: string[];
  temperature_2m?: Array<number | null>;
  apparent_temperature?: Array<number | null>;
  relative_humidity_2m?: Array<number | null>;
  dew_point_2m?: Array<number | null>;
  precipitation_probability?: Array<number | null>;
  precipitation?: Array<number | null>;
  rain?: Array<number | null>;
  snowfall?: Array<number | null>;
  weather_code?: Array<number | null>;
  cloud_cover?: Array<number | null>;
  wind_speed_10m?: Array<number | null>;
  wind_gusts_10m?: Array<number | null>;
  wind_direction_10m?: Array<number | null>;
  pressure_msl?: Array<number | null>;
  visibility?: Array<number | null>;
  uv_index?: Array<number | null>;
}

interface DailyResponse {
  time?: string[];
  weather_code?: Array<number | null>;
  temperature_2m_max?: Array<number | null>;
  temperature_2m_min?: Array<number | null>;
  sunrise?: Array<string | null>;
  sunset?: Array<string | null>;
  daylight_duration?: Array<number | null>;
  precipitation_probability_max?: Array<number | null>;
  precipitation_sum?: Array<number | null>;
  precipitation_hours?: Array<number | null>;
  wind_speed_10m_max?: Array<number | null>;
  wind_gusts_10m_max?: Array<number | null>;
  uv_index_max?: Array<number | null>;
}

interface CurrentResponse {
  time?: string;
  interval?: number;
  temperature_2m?: number | null;
  relative_humidity_2m?: number | null;
  apparent_temperature?: number | null;
  is_day?: number | null;
  precipitation?: number | null;
  rain?: number | null;
  showers?: number | null;
  snowfall?: number | null;
  weather_code?: number | null;
  cloud_cover?: number | null;
  pressure_msl?: number | null;
  surface_pressure?: number | null;
  wind_speed_10m?: number | null;
  wind_direction_10m?: number | null;
  wind_gusts_10m?: number | null;
}

interface ForecastResponse {
  latitude?: number;
  longitude?: number;
  elevation?: number;
  generationtime_ms?: number;
  utc_offset_seconds?: number;
  timezone?: string;
  timezone_abbreviation?: string;
  current?: CurrentResponse;
  hourly?: HourlyResponse;
  daily?: DailyResponse;
  error?: boolean;
  reason?: string;
}

interface AQICurrentResponse {
  time?: string;
  us_aqi?: number | null;
  european_aqi?: number | null;
  pm2_5?: number | null;
  pm10?: number | null;
  nitrogen_dioxide?: number | null;
  ozone?: number | null;
  carbon_monoxide?: number | null;
  sulphur_dioxide?: number | null;
}

interface AQIResponse {
  latitude?: number;
  longitude?: number;
  current?: AQICurrentResponse;
  hourly?: { time?: string[]; us_aqi?: (number | null)[]; pm2_5?: (number | null)[]; pm10?: (number | null)[] };
  error?: boolean;
  reason?: string;
}

export interface OpenMeteoOptions {
  forecastBaseUrl?: string;
  airQualityBaseUrl?: string;
  defaultDays?: number;
  /** ECMWF/GFS/ICON selection — defaults to Open-Meteo "best_match". */
  defaultModel?: string;
  fetchImpl?: FetchLike;
  /** Commercial plan key; switches to the customer host. Server-side only. */
  apiKey?: string;
}

/** Convert API "YYYY-MM-DDTHH:mm" (local wall time in requested timezone) to comparable hour key. */
function hourKey(isoLocal: string | undefined): string | undefined {
  if (!isoLocal) return undefined;
  return isoLocal.slice(0, 13);
}

export class OpenMeteoProvider implements WeatherProvider {
  readonly id = "open-meteo";
  readonly label = "Open-Meteo (ECMWF/GFS/ICON model data)";
  readonly isDemo = false;
  readonly capabilities = {
    current: true,
    forecast: true,
    hourly: true,
    historical: true,
    airQuality: true,
    alerts: false,
  } as const;

  private fetchImpl: FetchLike;
  private forecastBaseUrl: string;
  private airQualityBaseUrl: string;
  private defaultDays: number;
  private apiKey?: string;

  constructor(opts: OpenMeteoOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.apiKey = opts.apiKey;
    const prefix = opts.apiKey ? "customer-" : "";
    this.forecastBaseUrl = opts.forecastBaseUrl ?? `https://${prefix}api.open-meteo.com/v1/forecast`;
    this.airQualityBaseUrl = opts.airQualityBaseUrl ?? `https://${prefix}air-quality-api.open-meteo.com/v1/air-quality`;
    this.defaultDays = opts.defaultDays ?? 7;
  }

  private async getJson<T>(url: string, timeoutMs: number): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(this.apiKey ? `${url}&apikey=${encodeURIComponent(this.apiKey)}` : url, {
        signal: controller.signal,
      });
      if (!res.ok) {
        throw providerError(this.id, `Open-Meteo returned HTTP ${res.status}`, {
          status: res.status,
          retryable: res.status >= 500 || res.status === 429,
        });
      }
      const json = (await res.json()) as T & { error?: boolean; reason?: string };
      if (json && json.error) {
        throw providerError(this.id, `Open-Meteo error: ${json.reason ?? "unknown"}`, { retryable: false });
      }
      return json;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `Open-Meteo request timed out after ${timeoutMs}ms`, {
          retryable: true,
          cause: err,
        });
      }
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `Open-Meteo request failed: ${(err as Error).message}`, {
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private provenance(validForMinutes: number, dataVersion = "open-meteo-v1"): Provenance {
    const now = new Date();
    return {
      provider: this.id,
      sourceLabel: this.label,
      sourceUrl: "https://open-meteo.com/",
      retrievedAt: now.toISOString(),
      validFrom: now.toISOString(),
      validUntil: new Date(now.getTime() + validForMinutes * 60_000).toISOString(),
      dataVersion,
      license: "CC BY 4.0",
      isDemo: false,
    };
  }

  private withTimezone(location: ResolvedLocation, timezone: string | undefined): ResolvedLocation {
    if (!location.timezone && timezone) return { ...location, timezone };
    return location;
  }

  async getCurrent(location: ResolvedLocation, opts?: { timeoutMs?: number }): Promise<WeatherObservation> {
    const timeout = opts?.timeoutMs ?? 10_000;
    const url =
      `${this.forecastBaseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&current=${CURRENT_FIELDS}` +
      `&hourly=${CURRENT_SUPPLEMENT_FIELDS}` +
      `&timezone=${encodeURIComponent(location.timezone ?? "auto")}` +
      `&forecast_days=1`;
    const data = await this.getJson<ForecastResponse>(url, timeout);
    if (!data.current) {
      throw providerError(this.id, "Open-Meteo response missing 'current' block", { retryable: false });
    }
    const c = data.current;
    const loc = this.withTimezone(location, data.timezone);

    // Supplement current conditions with the hourly value for the same hour.
    const idx = (data.hourly?.time ?? []).findIndex((t) => hourKey(t) === hourKey(c.time));
    const h = data.hourly;
    const pick = (arr?: Array<number | null>): number | undefined =>
      idx >= 0 ? finite(arr?.[idx]) : undefined;

    const visibilityM = pick(h?.visibility);
    const now = new Date();
    return {
      location: loc,
      timestamp: c.time ?? toLocalIso(now, loc.timezone),
      utcOffsetSeconds: data.utc_offset_seconds,
      observationType: "model_grid",
      temperatureC: finite(c.temperature_2m),
      feelsLikeC: finite(c.apparent_temperature),
      dewPointC: pick(h?.dew_point_2m),
      humidityPercent: finite(c.relative_humidity_2m),
      pressureHpa: finite(c.pressure_msl) ?? finite(c.surface_pressure),
      surfacePressureHpa: finite(c.surface_pressure),
      windSpeedKmh: finite(c.wind_speed_10m),
      windDirectionDeg: finite(c.wind_direction_10m),
      windGustKmh: finite(c.wind_gusts_10m),
      precipitationMm: finite(c.precipitation),
      rainMm: finite(c.rain),
      showersMm: finite(c.showers),
      snowfallCm: finite(c.snowfall),
      precipitationProbability: pick(h?.precipitation_probability),
      visibilityKm: visibilityM !== undefined ? Math.round((visibilityM / 1000) * 10) / 10 : undefined,
      cloudCoverPercent: finite(c.cloud_cover),
      uvIndex: pick(h?.uv_index),
      weatherCode: finite(c.weather_code),
      weatherText: wmoText(finite(c.weather_code)),
      isDay: c.is_day === undefined || c.is_day === null ? undefined : c.is_day === 1,
      provenance: this.provenance(60),
    };
  }

  async getForecast(location: ResolvedLocation, opts?: { days?: number; timeoutMs?: number; model?: string }): Promise<WeatherForecast> {
    const days = Math.min(16, Math.max(1, opts?.days ?? this.defaultDays));
    const timeout = opts?.timeoutMs ?? 12_000;
    const modelParam = opts?.model ? `&models=${encodeURIComponent(opts.model)}` : "";
    const url =
      `${this.forecastBaseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&current=${CURRENT_FIELDS}` +
      `&hourly=${HOURLY_FIELDS}&daily=${DAILY_FIELDS}` +
      `&timezone=${encodeURIComponent(location.timezone ?? "auto")}&forecast_days=${days}${modelParam}`;
    const data = await this.getJson<ForecastResponse>(url, timeout);
    if (!data.hourly?.time || !data.daily?.time) {
      throw providerError(this.id, "Open-Meteo forecast response missing hourly/daily blocks", { retryable: false });
    }
    const loc = this.withTimezone(location, data.timezone);

    const h = data.hourly;
    const hourly: HourlyForecastPoint[] = h.time!.map((t, i) => {
      const windMs = finite(h.wind_speed_10m?.[i]);
      return {
        time: t,
        temperatureC: finite(h.temperature_2m?.[i]),
        feelsLikeC: finite(h.apparent_temperature?.[i]),
        dewPointC: finite(h.dew_point_2m?.[i]),
        humidityPercent: finite(h.relative_humidity_2m?.[i]),
        pressureHpa: finite(h.pressure_msl?.[i]),
        precipitationProbability: finite(h.precipitation_probability?.[i]),
        precipitationMm: finite(h.precipitation?.[i]),
        rainMm: finite(h.rain?.[i]),
        snowfallCm: finite(h.snowfall?.[i]),
        weatherCode: finite(h.weather_code?.[i]),
        weatherText: wmoText(finite(h.weather_code?.[i])),
        cloudCoverPercent: finite(h.cloud_cover?.[i]),
        windSpeedKmh: windMs,
        windGustKmh: finite(h.wind_gusts_10m?.[i]),
        windDirectionDeg: finite(h.wind_direction_10m?.[i]),
        visibilityKm: finite(h.visibility?.[i]) !== undefined ? Math.round((finite(h.visibility?.[i])! / 1000) * 10) / 10 : undefined,
        uvIndex: finite(h.uv_index?.[i]),
      };
    });

    const d = data.daily;
    const daily: DailyForecastPoint[] = d.time!.map((t, i) => ({
      date: t,
      weatherCode: finite(d.weather_code?.[i]),
      weatherText: wmoText(finite(d.weather_code?.[i])),
      tempMaxC: finite(d.temperature_2m_max?.[i]),
      tempMinC: finite(d.temperature_2m_min?.[i]),
      sunrise: d.sunrise?.[i] ?? undefined,
      sunset: d.sunset?.[i] ?? undefined,
      daylightSeconds: finite(d.daylight_duration?.[i]),
      precipitationProbabilityMax: finite(d.precipitation_probability_max?.[i]),
      precipitationSumMm: finite(d.precipitation_sum?.[i]),
      precipitationHours: finite(d.precipitation_hours?.[i]),
      windSpeedMaxKmh: finite(d.wind_speed_10m_max?.[i]),
      windGustsMaxKmh: finite(d.wind_gusts_10m_max?.[i]),
      uvIndexMax: finite(d.uv_index_max?.[i]),
    }));

    return {
      location: loc,
      generatedAt: new Date().toISOString(),
      utcOffsetSeconds: data.utc_offset_seconds,
      hourly,
      daily,
      provenance: {
        ...this.provenance(60, `open-meteo-forecast-${days}d${opts?.model ? `-${opts.model}` : ""}`),
        sourceUrl: "https://open-meteo.com/en/docs",
      },
    };
  }

  async getAirQuality(location: ResolvedLocation, opts?: { timeoutMs?: number }): Promise<AirQualityObservation> {
    const timeout = opts?.timeoutMs ?? 10_000;
    const url =
      `${this.airQualityBaseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&current=${AQI_CURRENT_FIELDS}&hourly=us_aqi,pm2_5,pm10&past_days=1&forecast_days=3` +
      `&timezone=${encodeURIComponent(location.timezone ?? "auto")}`;
    const data = await this.getJson<AQIResponse>(url, timeout);
    if (!data.current) {
      throw providerError(this.id, "Open-Meteo AQI response missing 'current' block", { retryable: false });
    }
    const c = data.current;
    const provenance: Provenance = {
      ...this.provenance(120, "cams-global-forecast-v1"),
      sourceLabel: "Open-Meteo Air Quality (CAMS global atmospheric model)",
      sourceUrl: "https://open-meteo.com/en/docs/air-quality-api",
    };
    const hourly = (data.hourly?.time ?? []).map((time, i) => ({
      time, usAqi: finite(data.hourly?.us_aqi?.[i]), pm25: finite(data.hourly?.pm2_5?.[i]), pm10: finite(data.hourly?.pm10?.[i]),
    }));
    // The 24 hours up to now; at least 18 are needed for a daily mean to mean anything.
    const past = hourly.filter((h) => h.time <= (c.time ?? "")).slice(-24);
    const mean = (key: "pm25" | "pm10") => {
      const v = past.map((h) => h[key]).filter((x): x is number => x !== undefined);
      return v.length >= 18 ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : undefined;
    };
    const mean24h = { pm25: mean("pm25"), pm10: mean("pm10") };
    const eu = finite(c.european_aqi);
    const indices: AqiIndex[] = [particulateAqi("us_epa", mean24h), particulateAqi("in_cpcb", mean24h)].filter((x): x is AqiIndex => !!x);
    if (eu !== undefined) {
      indices.push({ standard: "eu_eea", standardLabel: "European AQI (EEA)", value: eu, category: euCategory(eu), basis: "as calculated by Open-Meteo from CAMS" });
    }
    return {
      location,
      timestamp: c.time ?? toLocalIso(Date.now(), location.timezone),
      observationType: "model_grid",
      mean24h,
      indices,
      hourly,
      usAqi: finite(c.us_aqi),
      pm25: finite(c.pm2_5),
      pm10: finite(c.pm10),
      no2: finite(c.nitrogen_dioxide),
      o3: finite(c.ozone),
      co: finite(c.carbon_monoxide),
      so2: finite(c.sulphur_dioxide),
      aqiStandard: "US EPA AQI (as reported by Open-Meteo/CAMS)",
      provenance,
    };
  }

  getWarnings(): Promise<unknown> {
    // Open-Meteo does not provide official weather warnings.
    return Promise.reject(providerError(this.id, "Open-Meteo does not provide official weather warnings.", {
      retryable: false,
    }));
  }

  async health(): Promise<boolean> {
    try {
      const url = `${this.forecastBaseUrl}?latitude=51.5074&longitude=-0.1278&current=temperature_2m&forecast_days=1`;
      const data = await this.getJson<ForecastResponse>(url, 6_000);
      return typeof data?.current?.temperature_2m === "number";
    } catch {
      return false;
    }
  }
}
