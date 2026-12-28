/**
 * WeatherGPT — Open-Meteo Flood API provider.
 *
 * Provides flood-related data from GloFAS (Global Flood Awareness System)
 * and other global hydrological datasets.
 *
 * API: https://open-meteo.com/en/docs/flood-api
 *
 * Use cases:
 * - River discharge forecasts
 * - Flood risk assessment
 * - Combined with rainfall + elevation for disaster intelligence
 *
 * Architecture:
 *   Rainfall (Open-Meteo Forecast)
 *   + River discharge (Flood API)
 *   + Elevation (Elevation API)
 *   + Location
 *   → Flood Risk
 *
 * License: CC-BY 4.0 (attribution to Open-Meteo required)
 */
import { resilientFetch } from "../utils/http";
import type { ResolvedLocation, Provenance } from "../core/models";
import { providerError, type FetchLike } from "./types";

interface FloodDailyResponse {
  time: string[];
  river_discharge?: number[];
  river_discharge_mean?: number[];
  river_discharge_max?: number[];
  river_discharge_min?: number[];
}

interface FloodResponse {
  latitude: number;
  longitude: number;
  generationtime_ms: number;
  utc_offset_seconds: number;
  timezone: string;
  daily?: FloodDailyResponse;
}

export interface FloodData {
  location: ResolvedLocation;
  generatedAt: string;
  daily: Array<{
    date: string;
    riverDischarge?: number;       // m³/s
    riverDischargeMean?: number;
    riverDischargeMax?: number;
    riverDischargeMin?: number;
  }>;
  floodRisk: {
    level: "low" | "moderate" | "high" | "extreme" | "unknown";
    /** 0-100, derived from the ratio; absent when unknown */
    score?: number;
    /** m³/s */
    baselineDischarge?: number;
    peakDischarge?: number;
    ratio?: number;
    reasoning: string[];
  };
  provenance: Provenance;
}

export interface FloodApiOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

export class FloodApiProvider {
  readonly id = "open-meteo-flood";
  readonly label = "Open-Meteo Flood API (GloFAS)";
  readonly isDemo = false;

  private fetchImpl: FetchLike;
  private baseUrl: string;

  constructor(opts: FloodApiOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.baseUrl = opts.baseUrl ?? "https://flood-api.open-meteo.com/v1/flood";
  }

  private async getJson<T>(url: string, timeoutMs: number): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        signal: controller.signal,

      });
      if (!res.ok) {
        throw providerError(this.id, `Flood API returned HTTP ${res.status}`, {
          status: res.status,
          retryable: res.status >= 500,
        });
      }
      return (await res.json()) as T;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `Flood API timed out`, { retryable: true, cause: err });
      }
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `Flood API failed: ${(err as Error).message}`, {
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Get flood/river discharge data for a location.
   * Returns daily river discharge forecasts and flood risk assessment.
   */
  async getFloodData(
    location: ResolvedLocation,
    opts?: { days?: number; timeoutMs?: number }
  ): Promise<FloodData | null> {
    const days = Math.min(16, Math.max(1, opts?.days ?? 7));
    const timeout = opts?.timeoutMs ?? 10_000;

    const url =
      `${this.baseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&daily=river_discharge,river_discharge_mean,river_discharge_max,river_discharge_min` +
      `&past_days=30&forecast_days=${days}`;

    try {
      const data = await this.getJson<FloodResponse>(url, timeout);
      if (!data.daily) return null;

      const daily = (data.daily.time ?? []).map((t, i) => ({
        date: t,
        riverDischarge: data.daily!.river_discharge?.[i] ?? undefined,
        riverDischargeMean: data.daily!.river_discharge_mean?.[i] ?? undefined,
        riverDischargeMax: data.daily!.river_discharge_max?.[i] ?? undefined,
        riverDischargeMin: data.daily!.river_discharge_min?.[i] ?? undefined,
      }));

      // Assess flood risk based on discharge patterns
      const floodRisk = this.assessFloodRisk(daily);

      const now = new Date();
      const provenance: Provenance = {
        provider: this.id,
        sourceLabel: this.label,
        sourceUrl: "https://open-meteo.com/en/docs/flood-api",
        retrievedAt: now.toISOString(),
        validFrom: now.toISOString(),
        validUntil: new Date(now.getTime() + 6 * 3600_000).toISOString(), // 6h
        dataVersion: "glofas-v3",
        isDemo: false,
      };

      return {
        location,
        generatedAt: now.toISOString(),
        daily,
        floodRisk,
        provenance,
      };
    } catch (err) {
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `Flood data could not be read: ${(err as Error).message}`, { retryable: true, cause: err });
    }
  }

  /**
   * Compares the forecast peak with the mean of the past 30 modelled days.
   * GloFAS cells are about 5 km wide, so this describes the modelled river cell,
   * not a street, and it is not a flood warning.
   */
  private assessFloodRisk(daily: FloodData["daily"]): FloodData["floodRisk"] {
    const today = new Date().toISOString().slice(0, 10);
    const known = (list: FloodData["daily"]) => list.map((d) => d.riverDischarge ?? d.riverDischargeMean).filter((v): v is number => typeof v === "number");
    const past = known(daily.filter((d) => d.date < today));
    const ahead = known(daily.filter((d) => d.date >= today));
    if (past.length < 7 || ahead.length === 0) {
      return { level: "unknown", reasoning: ["Not enough river data for this point."] };
    }
    const baseline = past.reduce((a, b) => a + b, 0) / past.length;
    const peak = Math.max(...ahead);
    if (baseline < 1 && peak < 5) {
      return { level: "low", baselineDischarge: baseline, peakDischarge: peak, reasoning: ["No significant river in this model cell."] };
    }
    const ratio = peak / Math.max(baseline, 0.5);
    const level = ratio > 6 ? "extreme" : ratio > 4 ? "high" : ratio > 2 ? "moderate" : "low";
    const score = Math.min(100, Math.round(ratio * 15));
    return {
      level, score, baselineDischarge: baseline, peakDischarge: peak, ratio: Math.round(ratio * 10) / 10,
      reasoning: [`Forecast peak ${Math.round(peak)} m³/s is ${ratio.toFixed(1)} times the past-30-day mean of ${Math.round(baseline)} m³/s.`],
    };
  }

  async health(): Promise<boolean> {
    try {
      // Test with Pune coordinates
      const url =
        `${this.baseUrl}?latitude=18.5204&longitude=73.8567` +
        `&daily=river_discharge&past_days=1&forecast_days=1`;
      const data = await this.getJson<FloodResponse>(url, 6_000);
      return !!data.daily;
    } catch {
      return false;
    }
  }
}
