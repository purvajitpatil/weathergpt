/**
 * WeatherGPT — Open-Meteo Historical Archive Provider.
 *
 * Provides real observed weather history from ERA5 / ERA5-Land reanalysis.
 * Ranges: yesterday, 7-day, 30-day, 90-day, 1-year.
 *
 * API: https://archive-api.open-meteo.com/v1/archive
 * Attribution: ECMWF / Open-Meteo (CC-BY 4.0).
 */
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
    this.fetchImpl = opts.fetchImpl ?? fetch.bind(globalThis);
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
      validUntil: endDate,
      dataVersion: "era5-reanalysis-v1",
      isDemo: false,
    };

    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        throw providerError(this.id, `Archive API returned HTTP ${res.status}`);
      }

      const data = (await res.json()) as ArchiveApiResponse;
      const times = data.daily?.time ?? [];
      const points: HistoricalDailyPoint[] = times.map((t, idx) => ({
        date: t,
        tempMaxC: data.daily?.temperature_2m_max?.[idx],
        tempMinC: data.daily?.temperature_2m_min?.[idx],
        precipitationMm: data.daily?.precipitation_sum?.[idx],
        windSpeedMaxKmh: data.daily?.wind_speed_10m_max?.[idx],
      }));

      let sumMax = 0, sumMin = 0, totalRain = 0, peakWind = 0;
      let validMaxCount = 0, validMinCount = 0;

      for (const p of points) {
        if (p.tempMaxC !== undefined) { sumMax += p.tempMaxC; validMaxCount++; }
        if (p.tempMinC !== undefined) { sumMin += p.tempMinC; validMinCount++; }
        if (p.precipitationMm !== undefined) totalRain += p.precipitationMm;
        if (p.windSpeedMaxKmh !== undefined && p.windSpeedMaxKmh > peakWind) peakWind = p.windSpeedMaxKmh;
      }

      return {
        location,
        range,
        startDate,
        endDate,
        points,
        summary: {
          avgTempMaxC: validMaxCount > 0 ? Math.round((sumMax / validMaxCount) * 10) / 10 : undefined,
          avgTempMinC: validMinCount > 0 ? Math.round((sumMin / validMinCount) * 10) / 10 : undefined,
          totalPrecipitationMm: points.some((p) => p.precipitationMm !== undefined) ? Math.round(totalRain * 10) / 10 : undefined,
          maxWindSpeedKmh: points.some((p) => p.windSpeedMaxKmh !== undefined) ? Math.round(peakWind * 10) / 10 : undefined,
        },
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
