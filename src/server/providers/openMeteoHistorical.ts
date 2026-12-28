/**
 * WeatherGPT — Open-Meteo Historical Archive Provider.
 *
 * Provides past weather from ERA5 / ERA5-Land reanalysis (a model fitted to observations,
 * not station records).
 * Ranges: yesterday, 7-day, 30-day, 90-day, 1-year.
 *
 * API: https://archive-api.open-meteo.com/v1/archive
 * Attribution: ECMWF / Open-Meteo (CC-BY 4.0).
 */
import { resilientFetch } from "../utils/http";
import type { ResolvedLocation, Provenance } from "../core/models";
import { FetchLike, providerError } from "./types";

export interface HistoricalDailyPoint {
  date: string;
  tempMaxC?: number;
  tempMinC?: number;
  precipitationMm?: number;
  windSpeedMaxKmh?: number;
}

export interface HistoricalWeatherResult {
  location: ResolvedLocation;
  range: "yesterday" | "7d" | "30d" | "90d" | "1y";
  startDate: string;
  endDate: string;
  points: HistoricalDailyPoint[];
  summary: {
    avgTempMaxC?: number;
    avgTempMinC?: number;
    totalPrecipitationMm?: number;
    maxWindSpeedKmh?: number;
  };
  provenance: Provenance;
}

export function summarizeHistory(points: HistoricalDailyPoint[]): HistoricalWeatherResult["summary"] {
  const known = (key: "tempMaxC" | "tempMinC" | "precipitationMm" | "windSpeedMaxKmh") =>
    points.map((p) => p[key]).filter((v): v is number => typeof v === "number");
  const r = (v: number) => Math.round(v * 10) / 10;
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const [max, min, rain, wind] = [known("tempMaxC"), known("tempMinC"), known("precipitationMm"), known("windSpeedMaxKmh")];
  return {
    avgTempMaxC: max.length ? r(sum(max) / max.length) : undefined,
    avgTempMinC: min.length ? r(sum(min) / min.length) : undefined,
    totalPrecipitationMm: rain.length ? r(sum(rain)) : undefined,
    maxWindSpeedKmh: wind.length ? r(Math.max(...wind)) : undefined,
  };
}

interface ArchiveApiResponse {
  daily?: {
    time?: string[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_sum?: number[];
    wind_speed_10m_max?: number[];
  };
}

export class OpenMeteoHistoricalProvider {
  readonly id = "open-meteo-historical";
  readonly label = "Open-Meteo Climate Archive (ERA5 Reanalysis)";
  readonly isDemo = false;

  private fetchImpl: FetchLike;
  private baseUrl = "https://archive-api.open-meteo.com/v1/archive";

  constructor(opts: { fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
  }

  async getHistory(
    location: ResolvedLocation,
    range: "yesterday" | "7d" | "30d" | "90d" | "1y" = "7d",
    opts?: { timeoutMs?: number }
  ): Promise<HistoricalWeatherResult> {
    const timeout = opts?.timeoutMs ?? 12_000;
    const now = new Date();

    // Archive data has a ~2 day latency for full reanalysis; adjust end date
    const endDateObj = new Date(now.getTime() - 2 * 86400000);
    let daysBack = 7;
    if (range === "yesterday") daysBack = 1;
    else if (range === "7d") daysBack = 7;
    else if (range === "30d") daysBack = 30;
    else if (range === "90d") daysBack = 90;
    else if (range === "1y") daysBack = 365;

    const startDateObj = new Date(endDateObj.getTime() - (daysBack - 1) * 86400000);

    const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
    const formatDate = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

    const startDate = formatDate(startDateObj);
    const endDate = formatDate(endDateObj);

    const url =
      `${this.baseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&start_date=${startDate}&end_date=${endDate}` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max` +
      `&timezone=${encodeURIComponent(location.timezone ?? "auto")}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const provenance: Provenance = {
      provider: this.id,
      sourceLabel: this.label,
      sourceUrl: "https://open-meteo.com/en/docs/historical-weather-api",
      retrievedAt: now.toISOString(),
      validFrom: startDate,
      license: "CC BY 4.0",
      dataVersion: "era5-reanalysis-v1",
      isDemo: false,
    };

    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        throw providerError(this.id, `Archive API returned HTTP ${res.status}`, { status: res.status });
      }

      const data = (await res.json()) as ArchiveApiResponse;
      const times = data.daily?.time ?? [];
      const points: HistoricalDailyPoint[] = times.map((t, idx) => ({
        date: t,
        tempMaxC: data.daily?.temperature_2m_max?.[idx] ?? undefined,
        tempMinC: data.daily?.temperature_2m_min?.[idx] ?? undefined,
        precipitationMm: data.daily?.precipitation_sum?.[idx] ?? undefined,
        windSpeedMaxKmh: data.daily?.wind_speed_10m_max?.[idx] ?? undefined,
      }));

      return {
        location,
        range,
        startDate,
        endDate,
        points,
        summary: summarizeHistory(points),
        provenance,
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `Archive API request timed out after ${timeout}ms`, { retryable: true, cause: err });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
